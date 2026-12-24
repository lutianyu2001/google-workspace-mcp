import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import {
  boxOf,
  findElement,
  getDeck,
  placeRequest,
  presentationId,
  reporting,
  update,
} from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'placeSlideElement',
    description:
      'Moves or resizes an element of a slide, in points from the top left corner of the slide. What is left out stays, except that an image given one of width and height keeps its proportions.',
    parameters: z.strictObject({
      presentationId,
      objectId: z.string().describe('Element ID.'),
      x: z.number().optional(),
      y: z.number().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
    }),
    execute: async (args, { log }) => {
      log.info(`Placing ${args.objectId} in presentation ${args.presentationId}`);
      return reporting(log, 'place the element', async () => {
        const slides = await getSlidesClient();
        const deck = await getDeck(slides, args.presentationId);
        const found = (deck.slides ?? [])
          .map((slide) => findElement(slide.pageElements, args.objectId))
          .find(Boolean);
        if (!found) {
          throw new UserError(
            `No slide has an element "${args.objectId}". See readPresentation for the IDs.`
          );
        }
        const { element, grouped } = found;
        if (grouped) {
          throw new UserError('This element is in a group. Place the group instead.');
        }
        const { x, y } = args;
        let { width, height } = args;
        if (element.table && (width !== undefined || height !== undefined)) {
          throw new UserError(
            'A table is resized by its columns and rows: use batchUpdatePresentation with updateTableColumnProperties or updateTableRowProperties.'
          );
        }
        if (element.image) {
          const box = boxOf(element);
          if (width === undefined && height !== undefined)
            width = (box.width * height) / box.height;
          else if (height === undefined && width !== undefined) {
            height = (box.height * width) / box.width;
          }
        }
        await update(slides, args.presentationId, [placeRequest(element, { x, y, width, height })]);
        return `Placed ${args.objectId}.`;
      });
    },
  });
}
