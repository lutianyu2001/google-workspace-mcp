import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getDocsClient } from '../../../clients.js';
import { DocumentIdParameter } from '../../../types.js';

/** What Google takes for one comment, in bytes of UTF-8. */
const MAX_COMMENT_BYTES = 2048;

export function register(server: FastMCP) {
  server.addTool({
    name: 'addComment',
    description:
      'Adds a comment anchored to a text range of the document, highlighted there as one made in the Docs editor. Returns the comment ID.',
    parameters: DocumentIdParameter.extend({
      startIndex: z
        .number()
        .int()
        .min(1)
        .describe('The starting index of the text range (inclusive, starts from 1).'),
      endIndex: z.number().int().min(1).describe('The ending index of the text range (exclusive).'),
      content: z
        .string()
        .min(1)
        .describe(
          `The text content of the comment, at most ${MAX_COMMENT_BYTES} bytes of UTF-8 (about 680 Chinese characters).`
        ),
      tabId: z
        .string()
        .optional()
        .describe('The ID of the tab the range is in. If not specified, the first tab.'),
    }).refine((data) => data.endIndex > data.startIndex, {
      message: 'endIndex must be greater than startIndex',
      path: ['endIndex'],
    }),
    execute: async (args, { log }) => {
      log.info(
        `Adding comment to range ${args.startIndex}-${args.endIndex} in doc ${args.documentId}`
      );

      const bytes = Buffer.byteLength(args.content, 'utf8');
      if (bytes > MAX_COMMENT_BYTES) {
        throw new UserError(
          `The comment is ${bytes} bytes long and Google takes at most ${MAX_COMMENT_BYTES}. ` +
            'Shorten it, or put the rest into a reply with replyToComment.'
        );
      }

      try {
        // Not the Drive API's comments.create: Docs does not read the anchor given there and
        // shows such a comment as one whose text was deleted.
        const docs = await getDocsClient();
        const response = await docs.documents.batchUpdate({
          documentId: args.documentId,
          requestBody: {
            requests: [
              {
                insertComment: {
                  content: args.content,
                  range: {
                    startIndex: args.startIndex,
                    endIndex: args.endIndex,
                    ...(args.tabId ? { tabId: args.tabId } : {}),
                  },
                },
              },
            ],
          },
        });

        // Google can answer 200 without having saved the comment.
        const commentId = response.data.replies?.[0]?.insertComment?.commentThread?.commentId;
        if (!commentId || response.data.commentUpdateState === 'ALL_FAILED_UNKNOWN_REASON') {
          throw new Error('Google did not save the comment and gave no reason.');
        }
        return `Comment added successfully. Comment ID: ${commentId}`;
      } catch (error: any) {
        log.error(`Error adding comment: ${error.message || error}`);
        throw new UserError(`Failed to add comment: ${error.message || 'Unknown error'}`);
      }
    },
  });
}
