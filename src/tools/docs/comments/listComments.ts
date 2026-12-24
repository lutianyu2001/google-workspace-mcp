import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { google, type drive_v3 } from 'googleapis';
import { getAuthClient } from '../../../clients.js';
import { DocumentIdParameter } from '../../../types.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'listComments',
    description:
      'Lists all comments in a document with their IDs, authors, status, and quoted text. Returns data needed to call getComment, replyToComment, resolveComment, or deleteComment.',
    parameters: DocumentIdParameter,
    execute: async (args, { log }) => {
      log.info(`Listing comments for document ${args.documentId}`);

      try {
        const authClient = await getAuthClient();
        const drive = google.drive({ version: 'v3', auth: authClient });
        const found: drive_v3.Schema$Comment[] = [];
        let pageToken: string | undefined;
        do {
          const { data }: { data: drive_v3.Schema$CommentList } = await drive.comments.list({
            fileId: args.documentId,
            fields:
              'nextPageToken,comments(id,content,quotedFileContent,author,createdTime,modifiedTime,resolved,replies(id))',
            pageSize: 100,
            pageToken,
          });
          found.push(...(data.comments ?? []));
          pageToken = data.nextPageToken ?? undefined;
        } while (pageToken);

        const comments = found.map((comment) => ({
          id: comment.id,
          author: comment.author?.displayName || null,
          content: comment.content,
          quotedText: comment.quotedFileContent?.value || null,
          resolved: comment.resolved || false,
          createdTime: comment.createdTime,
          modifiedTime: comment.modifiedTime,
          replyCount: comment.replies?.length || 0,
        }));
        return JSON.stringify({ comments }, null, 2);
      } catch (error: any) {
        log.error(`Error listing comments: ${error.message || error}`);
        throw new UserError(`Failed to list comments: ${error.message || 'Unknown error'}`);
      }
    },
  });
}
