import type { FastMCP } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import { presentationId, reporting, update } from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'deleteSlideObjects',
    description:
      'Deletes slides, or elements on them (shapes, images, tables, groups), from a presentation.',
    parameters: z.strictObject({
      presentationId,
      objectIds: z.array(z.string()).min(1).describe('Slide or element IDs.'),
    }),
    execute: async (args, { log }) => {
      log.info(`Deleting ${args.objectIds.join(', ')} from presentation ${args.presentationId}`);
      return reporting(log, 'delete the objects', async () => {
        const slides = await getSlidesClient();
        const ids = [...new Set(args.objectIds)];
        await update(
          slides,
          args.presentationId,
          ids.map((objectId) => ({ deleteObject: { objectId } }))
        );
        return `Deleted ${ids.length} object(s).`;
      });
    },
  });
}
