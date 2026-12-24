import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getDocsClient } from '../../clients.js';
import { DocumentIdParameter, MarkdownConversionError } from '../../types.js';
import * as GDocsHelpers from '../../googleDocsApiHelpers.js';
import { suggestModeNote } from '../../suggestions.js';
import {
  buildStyleResetRequests,
  insertMarkdown,
  formatInsertResult,
} from '../../markdown-transformer/index.js';
import { PARAGRAPH_RANGE_BODY_FIELDS, buildTabReadFields } from '../docs/tabFieldMasks.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'replaceDocumentWithMarkdown',
    description:
      "Replaces the entire document body with content parsed from markdown. Supports headings, bold, italic, strikethrough, links, and bullet/numbered lists. Use readDocument with format='markdown' first to get the current content, edit it, then call this tool to apply changes.",
    parameters: DocumentIdParameter.extend({
      markdown: z
        .string()
        .min(1)
        .max(500000)
        .describe('The markdown content to apply to the document.'),
      preserveTitle: z
        .boolean()
        .optional()
        .default(false)
        .describe('If true, keeps the first paragraph (the title) and replaces what follows it.'),
      tabId: z
        .string()
        .optional()
        .describe(
          'The ID of the specific tab to replace content in. If not specified, replaces content in the first tab.'
        ),
      firstHeadingAsTitle: z
        .boolean()
        .optional()
        .default(true)
        .describe(
          'If true (default), the first H1 heading (# ...) in the markdown is styled as a Google Docs TITLE instead of Heading 1. Useful when the markdown represents a full document whose first line is the document title. Set to false if the first H1 should remain a Heading 1.'
        ),
      suggestMode: z
        .boolean()
        .optional()
        .default(false)
        .describe('When true, apply as pending suggestions for review instead of direct edits.'),
    }),
    execute: async (args, { log }) => {
      const docs = await getDocsClient();
      log.info(
        `Replacing doc ${args.documentId} with markdown (${args.markdown.length} chars)${args.tabId ? ` in tab ${args.tabId}` : ''}`
      );

      try {
        // 1. Get document structure (suggest mode needs INLINE indices per API docs)
        const doc = await docs.documents.get({
          documentId: args.documentId,
          includeTabsContent: true,
          suggestionsViewMode: args.suggestMode
            ? 'SUGGESTIONS_INLINE'
            : 'PREVIEW_WITHOUT_SUGGESTIONS',
          fields: buildTabReadFields(`documentTab(${PARAGRAPH_RANGE_BODY_FIELDS})`, args.tabId),
        });

        // 2. Calculate replacement range
        let startIndex = 1;
        const bodyContent = GDocsHelpers.getBodyContent(doc.data, args.tabId);
        if (bodyContent.length === 0) {
          throw new UserError('No content found in document/tab');
        }
        const note = GDocsHelpers.firstTabNote(doc.data, args.tabId);

        let endIndex = bodyContent[bodyContent.length - 1].endIndex! - 1;

        if (args.preserveTitle) {
          const title = bodyContent.find((element: any) => element.paragraph);
          if (title) startIndex = title.endIndex!;
        }

        // 3. Delete existing content
        const hasOldContent = endIndex > startIndex;
        if (hasOldContent) {
          const deleteRange: any = { startIndex, endIndex };
          if (args.tabId) {
            deleteRange.tabId = args.tabId;
          }
          log.info(`Deleting content from index ${startIndex} to ${endIndex}`);
          await GDocsHelpers.executeBatchUpdate(
            docs,
            args.documentId,
            [
              {
                deleteContentRange: { range: deleteRange },
              },
              // The last paragraph cannot be deleted. Once the suggestions are accepted it
              // follows the new content, so its reset is suggested too.
              ...(args.suggestMode
                ? buildStyleResetRequests(endIndex, endIndex + 1, args.tabId)
                : []),
            ],
            { suggestMode: args.suggestMode }
          );
          log.info(`Delete complete.`);
        }

        // A title that is also the last paragraph needs one after it to insert into
        if (startIndex > endIndex) {
          await GDocsHelpers.executeBatchUpdate(
            docs,
            args.documentId,
            [
              {
                insertText: {
                  location: { index: endIndex, ...(args.tabId ? { tabId: args.tabId } : {}) },
                  text: '\n',
                },
              },
            ],
            { suggestMode: args.suggestMode }
          );
        }

        // 4. Convert markdown and insert, resetting the last paragraph, which now follows the
        //    content. In suggest mode the old content still stands between them.
        log.info(`Inserting markdown starting at index ${startIndex}`);
        const result = await insertMarkdown(docs, args.documentId, args.markdown, {
          startIndex,
          tabId: args.tabId,
          firstHeadingAsTitle: args.firstHeadingAsTitle,
          insertionPoint: { resetFollowingParagraph: !(args.suggestMode && hasOldContent) },
          suggestMode: args.suggestMode,
        });

        const debugSummary = formatInsertResult(result);
        log.info(debugSummary);
        const base = `Successfully replaced document content with ${args.markdown.length} characters of markdown.${note && ` ${note}`}\n\n${debugSummary}`;
        if (args.suggestMode) {
          return (
            base +
            suggestModeNote(
              (result.batchUpdate as any)?.commentUpdateState,
              (result.batchUpdate as any)?.suggestionResponses
            )
          );
        }
        return base;
      } catch (error: any) {
        log.error(`Error replacing document with markdown: ${error.message}`);
        if (error instanceof UserError || error instanceof MarkdownConversionError) {
          throw error;
        }
        throw new UserError(`Failed to apply markdown: ${error.message || 'Unknown error'}`);
      }
    },
  });
}
