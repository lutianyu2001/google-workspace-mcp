import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getDocsClient, getDriveClient, getScriptClient } from '../../clients.js';
import { DocumentIdParameter } from '../../types.js';
import * as GDocsHelpers from '../../googleDocsApiHelpers.js';
import { withTemporaryImage } from '../../temporaryImage.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'insertImage',
    description:
      'Inserts an inline image into a Google Document. Provide either a publicly accessible URL or a local file path. A local file is in Google Drive, open by link, only while it is being inserted.',
    parameters: DocumentIdParameter.extend({
      imageUrl: z
        .string()
        .url()
        .optional()
        .describe('Publicly accessible URL to the image (http:// or https://).'),
      localImagePath: z
        .string()
        .optional()
        .describe(
          'Absolute path to a local image file (supports .jpg, .jpeg, .png, .gif, .bmp, .webp, .svg).'
        ),
      index: z
        .number()
        .int()
        .min(1)
        .describe(
          "1-based character index in the document body where the image should be inserted. Use readDocument with format='json' to inspect indices."
        ),
      width: z.number().min(1).optional().describe('Width of the image in points.'),
      height: z.number().min(1).optional().describe('Height of the image in points.'),
      tabId: z
        .string()
        .optional()
        .describe(
          'The ID of the specific tab to insert into. Use listTabs to get tab IDs. If not specified, inserts into the first tab.'
        ),
    })
      .refine((data) => data.imageUrl || data.localImagePath, {
        message: 'Either imageUrl or localImagePath must be provided.',
      })
      .refine((data) => !(data.imageUrl && data.localImagePath), {
        message: 'Provide only one of imageUrl or localImagePath, not both.',
      }),
    execute: async (args, { log }) => {
      const docs = await getDocsClient();
      const appsScriptDeploymentId = process.env.APPS_SCRIPT_DEPLOYMENT_ID;

      try {
        if (args.tabId) {
          const targetTab = await GDocsHelpers.getDocumentTab(docs, args.documentId, args.tabId);
        }

        const where = `at index ${args.index}${args.tabId ? ` in tab ${args.tabId}` : ''}`;
        const insertFrom = async (url: string) => {
          await GDocsHelpers.insertInlineImage(
            docs,
            args.documentId,
            url,
            args.index,
            args.width,
            args.height,
            args.tabId
          );
        };
        log.info(
          `Inserting image ${args.localImagePath ?? args.imageUrl} ${where} of doc ${args.documentId}`
        );

        let left = '';
        if (args.localImagePath && appsScriptDeploymentId) {
          // The script reads the upload as the user, so it stays private.
          const scriptClient = await getScriptClient();
          left = await withTemporaryImage(
            await getDriveClient(),
            args.localImagePath,
            { openByLink: false },
            ({ fileId }) =>
              GDocsHelpers.insertImageViaAppsScript(
                docs,
                scriptClient,
                appsScriptDeploymentId,
                args.documentId,
                fileId,
                args.index,
                args.tabId
              )
          );
          return `Successfully inserted local image ${where} via Apps Script.${left}`;
        }
        if (args.localImagePath) {
          left = await withTemporaryImage(
            await getDriveClient(),
            args.localImagePath,
            { openByLink: true },
            ({ url }) => insertFrom(url)
          );
        } else {
          await insertFrom(args.imageUrl!);
        }

        let sizeInfo = '';
        if (args.width && args.height) {
          sizeInfo = ` with size ${args.width}x${args.height}pt`;
        }

        return `Successfully inserted image ${where}${sizeInfo}.${left}`;
      } catch (error: any) {
        log.error(`Error inserting image in doc ${args.documentId}: ${error.message || error}`);
        if (error instanceof UserError) throw error;
        throw new UserError(`Failed to insert image: ${error.message || 'Unknown error'}`);
      }
    },
  });
}
