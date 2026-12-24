import type { FastMCP } from 'fastmcp';
import { z } from 'zod';
import { getDriveClient, getSlidesClient } from '../../clients.js';
import {
  describeDeck,
  getDeck,
  presentationUrl,
  reporting,
  toSlidesError,
} from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'createPresentation',
    description:
      'Creates a Google Slides presentation with one empty title slide. Returns its ID and content. To start from a template, use copyFile.',
    parameters: z.strictObject({
      title: z.string().min(1).describe('Title of the presentation.'),
      parentFolderId: z.string().optional().describe('Folder to create it in. Default: My Drive.'),
    }),
    execute: async (args, { log }) => {
      log.info(`Creating presentation "${args.title}"`);
      return reporting(log, 'create the presentation', async () => {
        const slides = await getSlidesClient();
        let id: string | null | undefined;
        if (args.parentFolderId) {
          // The Slides API creates in My Drive only.
          const drive = await getDriveClient();
          const file = await drive.files.create({
            requestBody: {
              name: args.title,
              mimeType: 'application/vnd.google-apps.presentation',
              parents: [args.parentFolderId],
            },
            fields: 'id',
            supportsAllDrives: true,
          });
          id = file.data.id;
        } else {
          const created = await slides.presentations.create({
            requestBody: { title: args.title },
            fields: 'presentationId',
          });
          id = created.data.presentationId;
        }
        if (!id) throw new Error('Google returned no ID for it.');

        const head = `Created presentation ${id}\n${presentationUrl(id)}`;
        try {
          return `${head}\n${describeDeck(await getDeck(slides, id))}`;
        } catch (error: any) {
          log.warn(`Created, but not read: ${error?.message || error}`);
          return `${head}\n${toSlidesError(error, 'read it').message}\nDo not create it again.`;
        }
      });
    },
  });
}
