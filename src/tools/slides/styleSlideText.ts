import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import { hexToRgbColor, validateHexColor } from '../../types.js';
import {
  BULLETS,
  defined,
  findPlaces,
  getDeck,
  occurrences,
  presentationId,
  pt,
  reporting,
  textTarget,
  update,
  type Presentation,
  type Request,
  type TextTarget,
} from './slidesHelpers.js';

const color = () =>
  z.string().refine(validateHexColor, { message: 'Use a hex color such as #1A73E8.' }).optional();

const StyleSchema = z.strictObject({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  fontFamily: z.string().optional(),
  fontSize: z.number().positive().optional().describe('In points.'),
  color: color().describe('Hex, e.g. #1A73E8.'),
  backgroundColor: color(),
  linkUrl: z.string().optional().describe('Empty removes the link.'),
  alignment: z.enum(['START', 'CENTER', 'END', 'JUSTIFIED']).optional(),
  lineSpacing: z.number().positive().optional().describe('In percent: 100 is single.'),
  spaceAbove: z.number().min(0).optional().describe('In points.'),
  spaceBelow: z.number().min(0).optional().describe('In points.'),
  bullets: z
    .enum(['DISC', 'NUMBERED', 'CHECKBOX', 'NONE'])
    .optional()
    .describe('Leading tabs set the level and are removed.'),
});

type Style = z.infer<typeof StyleSchema>;

const rgb = (hex: string | undefined) =>
  hex === undefined ? undefined : { opaqueColor: { rgbColor: hexToRgbColor(hex) ?? undefined } };

type Range = { startIndex?: number; endIndex?: number };

/**
 * The whole paragraphs that hold the ranges, neighbors as one: Google sets levels and numbers
 * within what one request covers.
 */
function paragraphsAround(text: string, ranges: Range[]): Range[] {
  const found: { startIndex: number; endIndex: number }[] = [];
  for (const range of ranges) {
    const startIndex = text.slice(0, range.startIndex).lastIndexOf('\n') + 1;
    const lineEnd = text.indexOf('\n', range.endIndex! - 1);
    const endIndex = lineEnd < 0 ? text.length : lineEnd;
    const last = found[found.length - 1];
    if (last && startIndex <= last.endIndex + 1) last.endIndex = Math.max(last.endIndex, endIndex);
    else found.push({ startIndex, endIndex });
  }
  return found;
}

export function styleRequests(deck: Presentation, targets: TextTarget[], style: Style) {
  const textStyle = defined({
    bold: style.bold,
    italic: style.italic,
    underline: style.underline,
    strikethrough: style.strikethrough,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize === undefined ? undefined : pt(style.fontSize),
    foregroundColor: rgb(style.color),
    backgroundColor: rgb(style.backgroundColor),
    link: style.linkUrl ? { url: style.linkUrl } : undefined,
  });
  const textFields = Object.keys(textStyle);
  // A field that is named and not set goes back to its default.
  if (style.linkUrl === '') textFields.push('link');
  const paragraphStyle = defined({
    alignment: style.alignment,
    lineSpacing: style.lineSpacing,
    spaceAbove: style.spaceAbove === undefined ? undefined : pt(style.spaceAbove),
    spaceBelow: style.spaceBelow === undefined ? undefined : pt(style.spaceBelow),
  });
  const paragraphFields = Object.keys(paragraphStyle);
  if (!textFields.length && !paragraphFields.length && !style.bullets) {
    throw new UserError('Give at least one style to set.');
  }

  const requests: Request[] = [];
  const bullets: Request[] = [];
  let count = 0;
  targets.forEach((target, i) => {
    const before = count;
    for (const { objectId, cellLocation, text } of findPlaces(deck, target)) {
      if (!text) continue;
      const place = { objectId, cellLocation };
      const ranges = target.find
        ? occurrences(text, target.find).map((start) => ({
            type: 'FIXED_RANGE',
            startIndex: start,
            endIndex: start + target.find!.length,
          }))
        : [{ type: 'ALL', startIndex: undefined, endIndex: undefined }];
      for (const textRange of ranges) {
        count++;
        if (textFields.length) {
          requests.push({
            updateTextStyle: {
              ...place,
              textRange,
              style: textStyle,
              fields: textFields.join(','),
            },
          });
        }
        if (paragraphFields.length) {
          requests.push({
            updateParagraphStyle: {
              ...place,
              textRange,
              style: paragraphStyle,
              fields: paragraphFields.join(','),
            },
          });
        }
      }
      if (!style.bullets) continue;
      const lines = target.find
        ? paragraphsAround(text, ranges).map((range) => ({ type: 'FIXED_RANGE', ...range }))
        : [{ type: 'ALL' }];
      for (const textRange of lines) {
        bullets.push(
          style.bullets === 'NONE'
            ? { deleteParagraphBullets: { ...place, textRange } }
            : {
                createParagraphBullets: {
                  ...place,
                  textRange,
                  bulletPreset: BULLETS[style.bullets],
                },
              }
        );
      }
    }
    if (count === before) {
      throw new UserError(
        `Target ${i + 1} has no text${target.find ? ` ${JSON.stringify(target.find)}` : ''} to style. Nothing was changed.`
      );
    }
  });
  // Bullets last and from the end, since the tabs they take away move what follows.
  const startOf = ({ createParagraphBullets, deleteParagraphBullets }: Request) =>
    (createParagraphBullets ?? deleteParagraphBullets)?.textRange?.startIndex ?? 0;
  bullets.sort((a, b) => startOf(b) - startOf(a));
  return { requests: [...requests, ...bullets], count };
}

export function register(server: FastMCP) {
  server.addTool({
    name: 'styleSlideText',
    description:
      'Styles text in a presentation: font, color, links, paragraph alignment and spacing, bullets. A target without `find` takes all the text there; a table takes `row` or `column` alone for a whole one.',
    parameters: z.strictObject({
      presentationId,
      targets: z.array(z.strictObject(textTarget)).min(1),
      style: StyleSchema,
    }),
    execute: async (args, { log }) => {
      log.info(`Styling text in presentation ${args.presentationId}`);
      return reporting(log, 'style the text', async () => {
        const slides = await getSlidesClient();
        const deck = await getDeck(slides, args.presentationId);
        const { requests, count } = styleRequests(deck, args.targets, args.style);
        await update(slides, args.presentationId, requests);
        return `Styled ${count} text(s).`;
      });
    },
  });
}
