import type { FastMCP } from 'fastmcp';
import { imageContent } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import { findSlides, getDeck, presentationId, reporting, slideRef } from './slidesHelpers.js';

export function register(server: FastMCP) {
  server.addTool({
    name: 'getSlideThumbnail',
    description:
      'Shows a slide as an image. Use it to check the look of a slide after changing it (overlaps, text that does not fit).',
    parameters: z.strictObject({
      presentationId,
      slide: slideRef,
      size: z
        .enum(['SMALL', 'MEDIUM', 'LARGE'])
        .optional()
        .default('MEDIUM')
        .describe('200, 800 or 1600 pixels wide.'),
    }),
    execute: async (args, { log }) => {
      log.info(`Getting a thumbnail of slide ${args.slide} of ${args.presentationId}`);
      return reporting(log, 'get the thumbnail', async () => {
        const slides = await getSlidesClient();
        const deck = await getDeck(slides, args.presentationId, 'slides(objectId)');
        const { data } = await slides.presentations.pages.getThumbnail({
          presentationId: args.presentationId,
          pageObjectId: findSlides(deck, [args.slide])[0].objectId!,
          'thumbnailProperties.mimeType': 'PNG',
          'thumbnailProperties.thumbnailSize': args.size,
        });
        if (!data.contentUrl) throw new Error('Google returned no image.');
        // Whoever has this address sees the slide as the user does, so it stays out of messages.
        const image = await fetch(data.contentUrl, { signal: AbortSignal.timeout(30_000) });
        if (!image.ok) throw new Error(`Google answered ${image.status} for the image.`);
        return imageContent({ buffer: Buffer.from(await image.arrayBuffer()) });
      });
    },
  });
}
