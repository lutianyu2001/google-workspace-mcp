import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import type { slides_v1 } from 'googleapis';
import { getDriveClient, getSlidesClient } from '../../clients.js';
import { withTemporaryImage } from '../../temporaryImage.js';
import {
  boxOf,
  findSlides,
  getDeck,
  newId,
  pageSize,
  placeRequest,
  presentationId,
  pt,
  reporting,
  slideRef,
  update,
  type Placement,
  type Request,
} from './slidesHelpers.js';

type Client = slides_v1.Slides;

const TEXT_BOX_HEIGHT = 50;
const TABLE_ROW_HEIGHT = 30;

/** Puts a new image where it was asked to be; Google gives it its own size at first. */
async function placeImage(
  client: Client,
  deckId: string,
  page: string,
  objectId: string,
  { x, y, width, height }: Placement,
  slide: { width: number; height: number }
): Promise<void> {
  const { data } = await client.presentations.pages.get({
    presentationId: deckId,
    pageObjectId: page,
    fields: 'pageElements(objectId,size,transform)',
  });
  const element = data.pageElements?.find((candidate) => candidate.objectId === objectId);
  if (!element) throw new Error('the image is not on the slide');
  const own = boxOf(element);
  // Into the room asked for, or else at its own size if the slide has room for that.
  const asked = width !== undefined || height !== undefined;
  const scale = Math.min(
    (width ?? (asked ? Infinity : slide.width)) / own.width,
    (height ?? (asked ? Infinity : slide.height)) / own.height,
    asked ? Infinity : 1
  );
  const size = { width: own.width * scale, height: own.height * scale };
  await update(client, deckId, [
    placeRequest(element, {
      ...size,
      x: x ?? (slide.width - size.width) / 2,
      y: y ?? (slide.height - size.height) / 2,
    }),
  ]);
}

export function register(server: FastMCP) {
  server.addTool({
    name: 'addSlideElement',
    description:
      'Adds a text box (or another shape), an image or a table to a slide. Give one of text, imageUrl, localImagePath and table. Returns its ID.',
    parameters: z
      .strictObject({
        presentationId,
        slide: slideRef,
        text: z.string().optional().describe('Text of a new text box or shape; may be empty.'),
        shape: z
          .string()
          .optional()
          .describe('Shape for the text, e.g. RECTANGLE, ELLIPSE, RIGHT_ARROW. Default: TEXT_BOX.'),
        imageUrl: z.string().url().optional().describe('Public address of a PNG, JPEG or GIF.'),
        localImagePath: z
          .string()
          .optional()
          .describe(
            "Image file in the server's working directory. It is in Drive, open by link, only while it is being inserted."
          ),
        table: z
          .array(z.array(z.string()).min(1))
          .min(1)
          .optional()
          .describe('Rows of cell texts.'),
        x: z.number().optional().describe('Points from the left. Default: centered.'),
        y: z.number().optional().describe('Points from the top. Default: centered.'),
        width: z.number().positive().optional().describe('In points.'),
        height: z
          .number()
          .positive()
          .optional()
          .describe('In points. An image keeps its proportions within width and height.'),
      })
      .refine(
        ({ text, imageUrl, localImagePath, table }) =>
          [text, imageUrl, localImagePath, table].filter((given) => given !== undefined).length ===
          1,
        { message: 'Give exactly one of text, imageUrl, localImagePath and table.' }
      )
      .refine(({ shape, text }) => shape === undefined || text !== undefined, {
        message: 'shape goes with text.',
      }),
    execute: async (args, { log }) => {
      log.info(`Adding an element to slide ${args.slide} of ${args.presentationId}`);
      return reporting(log, 'add the element', async () => {
        const client = await getSlidesClient();
        const deck = await getDeck(client, args.presentationId, 'pageSize,slides(objectId)');
        const slide = pageSize(deck);
        const pageObjectId = findSlides(deck, [args.slide])[0].objectId!;
        const objectId = newId();

        if (args.imageUrl !== undefined || args.localImagePath !== undefined) {
          const insert = async (url: string) => {
            await update(client, args.presentationId, [
              { createImage: { objectId, url, elementProperties: { pageObjectId } } },
            ]);
          };
          let left = '';
          if (args.imageUrl !== undefined) await insert(args.imageUrl);
          else {
            const file = args.localImagePath!;
            if (!/\.(png|jpe?g|gif)$/i.test(file)) {
              throw new UserError('Slides takes PNG, JPEG and GIF images only.');
            }
            const drive = await getDriveClient();
            left = await withTemporaryImage(drive, file, { openByLink: true }, ({ url }) =>
              insert(url)
            );
          }
          try {
            await placeImage(client, args.presentationId, pageObjectId, objectId, args, slide);
          } catch (error: any) {
            log.error(`Image added, not placed: ${error?.message || error}`);
            return `Added image [${objectId}], but it could not be placed (${error?.message || error}). Do not add it again: use placeSlideElement.${left}`;
          }
          return `Added image [${objectId}].${left}`;
        }

        const rows = args.table?.length ?? 0;
        const columns = Math.max(0, ...(args.table ?? []).map((row) => row.length));
        const width = args.width ?? slide.width * 0.8;
        const height = args.height ?? (args.table ? rows * TABLE_ROW_HEIGHT : TEXT_BOX_HEIGHT);
        const elementProperties = {
          pageObjectId,
          size: { width: pt(width), height: pt(height) },
          transform: {
            scaleX: 1,
            scaleY: 1,
            translateX: args.x ?? (slide.width - width) / 2,
            translateY: args.y ?? (slide.height - height) / 2,
            unit: 'PT',
          },
        };
        const requests: Request[] = [];
        if (args.table) {
          requests.push({ createTable: { objectId, elementProperties, rows, columns } });
          args.table.forEach((row, rowIndex) =>
            row.forEach((text, columnIndex) => {
              if (!text) return;
              requests.push({
                insertText: { objectId, cellLocation: { rowIndex, columnIndex }, text },
              });
            })
          );
        } else {
          const shapeType = args.shape?.toUpperCase() ?? 'TEXT_BOX';
          requests.push({ createShape: { objectId, elementProperties, shapeType } });
          if (args.text) requests.push({ insertText: { objectId, text: args.text } });
        }
        await update(client, args.presentationId, requests);
        return `Added ${args.table ? `${rows}x${columns} table` : (args.shape ?? 'text box')} [${objectId}].`;
      });
    },
  });
}
