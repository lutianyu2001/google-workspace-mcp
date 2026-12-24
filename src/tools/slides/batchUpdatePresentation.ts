import type { FastMCP } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import { presentationId, reporting, update } from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'batchUpdatePresentation',
    description:
      'Sends requests of the Slides API as they are, all or none applied, for what the other presentation tools do not do: shape fills and lines, table rows, columns and merges, backgrounds, charts from Sheets, videos, skipped slides. Lengths in the API are in EMU (12700 per point) or PT.',
    parameters: z.strictObject({
      presentationId,
      requests: z
        .array(z.record(z.any()))
        .min(1)
        .describe(
          'Requests as in presentations.batchUpdate, e.g. [{"updateSlideProperties": {"objectId": "p", "slideProperties": {"isSkipped": true}, "fields": "isSkipped"}}].'
        ),
    }),
    execute: async (args, { log }) => {
      log.info(`Sending ${args.requests.length} request(s) to presentation ${args.presentationId}`);
      return reporting(log, 'update the presentation', async () => {
        const slides = await getSlidesClient();
        const replies = await update(slides, args.presentationId, args.requests);
        const said = replies.filter((reply) => Object.keys(reply).length > 0);
        return `Applied ${args.requests.length} request(s).${said.length ? ` Replies: ${JSON.stringify(said)}` : ''}`;
      });
    },
  });
}
