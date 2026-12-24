import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import {
  findSlides,
  getDeck,
  newId,
  presentationId,
  reporting,
  update,
  type Request,
} from './slidesHelpers.js';

/**
 * Moves slides so that the first of `ids` becomes number `position` and the rest follow it in
 * the order given. `order` is the order before the move.
 */
export function moveRequests(order: string[], ids: string[], position: number): Request[] {
  const others = order.length - ids.length;
  if (position > others + 1) {
    throw new UserError(`position can be at most ${others + 1} for this move.`);
  }
  // One request keeps the slides it moves in the order they have, so they first go to the end
  // one by one, in the order wanted, and from there to their place together.
  const requests: Request[] = [];
  let now = order;
  for (const id of ids) {
    if (now[now.length - 1] === id) continue;
    requests.push({
      updateSlidesPosition: { slideObjectIds: [id], insertionIndex: now.length },
    });
    now = [...now.filter((other) => other !== id), id];
  }
  if (position <= others) {
    requests.push({
      updateSlidesPosition: { slideObjectIds: ids, insertionIndex: position - 1 },
    });
  }
  return requests;
}

export function register(server: FastMCP) {
  server.addTool({
    name: 'arrangeSlides',
    description:
      'Moves or duplicates slides of a presentation. To delete slides, use deleteSlideObjects.',
    parameters: z.strictObject({
      presentationId,
      action: z.enum(['move', 'duplicate']),
      slides: z
        .array(z.string())
        .min(1)
        .describe('Slide IDs, numbers or ranges ("3-5"), in the order they shall have.'),
      position: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Number the first of them gets, counted after the move. Default for duplicates: each right after its original.'
        ),
    }),
    execute: async (args, { log }) => {
      log.info(`${args.action} ${args.slides.join(', ')} in ${args.presentationId}`);
      return reporting(log, `${args.action} slides`, async () => {
        if (args.action === 'move' && args.position === undefined) {
          throw new UserError('Moving slides needs `position`.');
        }
        const client = await getSlidesClient();
        const deck = await getDeck(client, args.presentationId, 'slides(objectId)');
        const chosen = [...new Set(findSlides(deck, args.slides).map((slide) => slide.objectId!))];
        let order = (deck.slides ?? []).map((slide) => slide.objectId!);
        let moving = chosen;
        const requests: Request[] = [];
        if (args.action === 'duplicate') {
          const copies = new Map(chosen.map((id) => [id, newId()]));
          moving = [...copies.values()];
          order = order.flatMap((id) => (copies.has(id) ? [id, copies.get(id)!] : [id]));
          for (const [objectId, copy] of copies) {
            requests.push({ duplicateObject: { objectId, objectIds: { [objectId]: copy } } });
          }
        }
        if (args.position !== undefined) {
          requests.push(...moveRequests(order, moving, args.position));
        }
        await update(client, args.presentationId, requests);
        const after = await getDeck(client, args.presentationId, 'slides(objectId)');
        const numbers = moving.map((id) => {
          const at = (after.slides ?? []).findIndex((slide) => slide.objectId === id);
          return `${at + 1} [${id}]`;
        });
        return `${args.action === 'move' ? 'Moved' : 'Duplicated'}. Now slide ${numbers.join(', ')}.`;
      });
    },
  });
}
