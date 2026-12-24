import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import { describeDeck, findSlides, getDeck, presentationId, reporting } from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'readPresentation',
    description:
      'Reads a Google Slides presentation: per slide its elements with [ID], type, position and size in points (x,y WxH; a table grows beyond its height with its text), text, tables, and speaker notes. The other presentation tools take these IDs.',
    parameters: z.strictObject({
      presentationId,
      slides: z
        .array(z.string())
        .min(1)
        .optional()
        .describe('Only these slides: IDs, numbers ("3") or ranges ("3-5").'),
      format: z
        .enum(['text', 'json'])
        .optional()
        .default('text')
        .describe("json: the API's own data of the slides given, styles included. Very long."),
    }),
    execute: async (args, { log }) => {
      log.info(`Reading presentation ${args.presentationId}`);
      return reporting(log, 'read the presentation', async () => {
        if (args.format === 'json' && !args.slides) {
          throw new UserError(
            'format "json" needs `slides`: it is too long for a whole presentation.'
          );
        }
        const slides = await getSlidesClient();
        const deck = await getDeck(slides, args.presentationId);
        const only = args.slides && findSlides(deck, args.slides);
        if (args.format !== 'json') return describeDeck(deck, only);
        const pages = await Promise.all(
          only!.map((slide) =>
            slides.presentations.pages.get({
              presentationId: args.presentationId,
              pageObjectId: slide.objectId!,
            })
          )
        );
        return JSON.stringify(pages.map((page) => page.data));
      });
    },
  });
}
