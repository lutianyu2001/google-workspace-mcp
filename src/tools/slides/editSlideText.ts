import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import {
  findPlaces,
  getDeck,
  occurrences,
  presentationId,
  reporting,
  textTarget,
  update,
  type Presentation,
  type Request,
  type TextPlace,
  type TextTarget,
} from './slidesHelpers.js';

/** The characters Google takes out of inserted text, which would make every position after it wrong. */
const STRIPPED = /[\u0000-\u0008\u000C-\u001F\uE000-\uF8FF]/g;

/** The length of a text's first character, as readers count characters. */
function firstCharacter(text: string): number {
  const segments = new Intl.Segmenter().segment(text)[Symbol.iterator]();
  segments.next();
  return segments.next().value?.index ?? text.length;
}

/** The requests for edits made one after another, each on the text the one before left. */
export function editRequests(deck: Presentation, edits: (TextTarget & { text: string })[]) {
  const requests: Request[] = [];
  const counts: number[] = [];
  const texts = new Map<string, string>();
  const keyOf = ({ objectId, cellLocation: cell }: TextPlace) =>
    cell ? `${objectId} ${cell.rowIndex} ${cell.columnIndex}` : objectId;

  edits.forEach((edit, i) => {
    const places = findPlaces(deck, edit);
    if (edit.find === undefined && (places.length !== 1 || places[0].objectId !== edit.objectId)) {
      throw new UserError(
        `Edit ${i + 1} does not name one text to overwrite. Nothing was changed. ` +
          'Give the ID of one shape, a table with row and column, or `find`.'
      );
    }
    const inserted = edit.text.replace(/\r\n?/g, '\n').replace(STRIPPED, '');
    let count = 0;
    for (const place of places) {
      const { objectId, cellLocation } = place;
      const text = texts.get(keyOf(place)) ?? place.text;
      const length = edit.find?.length ?? text.length;
      const starts = edit.find === undefined ? [0] : occurrences(text, edit.find);
      count += starts.length;
      let after = text;
      // From the last to the first, so that the positions still to come stay right.
      for (const start of [...starts].reverse()) {
        const end = start + length;
        const remove = (startIndex: number, endIndex: number) => {
          if (startIndex === endIndex) return;
          const textRange = { type: 'FIXED_RANGE', startIndex, endIndex };
          requests.push({ deleteText: { objectId, cellLocation, textRange } });
        };
        if (inserted) {
          // Behind the old text's first character: inserted text takes the style of what stands
          // before it.
          const at = start + firstCharacter(text.slice(start, end));
          requests.push({
            insertText: { objectId, cellLocation, text: inserted, insertionIndex: at },
          });
          remove(at + inserted.length, end + inserted.length);
          remove(start, at);
        } else {
          remove(start, end);
        }
        after = after.slice(0, start) + inserted + after.slice(end);
      }
      texts.set(keyOf(place), after);
    }
    if (count === 0) {
      throw new UserError(
        `Edit ${i + 1}: ${JSON.stringify(edit.find)} was not found there. Nothing was changed.`
      );
    }
    counts.push(count);
  });
  return { requests, counts };
}

export function register(server: FastMCP) {
  server.addTool({
    name: 'editSlideText',
    description:
      "Replaces text in a presentation, keeping its style: all the text of a shape, a table cell or a slide's notes, or with `find` every occurrence of a text in an object, a slide or the whole presentation (template fields). Edits apply in order, all or none.",
    parameters: z.strictObject({
      presentationId,
      edits: z
        .array(
          z.strictObject({
            ...textTarget,
            text: z.string().describe('The new text; empty removes. A newline starts a paragraph.'),
          })
        )
        .min(1),
    }),
    execute: async (args, { log }) => {
      log.info(`Editing text in presentation ${args.presentationId}`);
      return reporting(log, 'edit the text', async () => {
        const slides = await getSlidesClient();
        const deck = await getDeck(slides, args.presentationId);
        const { requests, counts } = editRequests(deck, args.edits);
        await update(slides, args.presentationId, requests);
        return `Replaced ${counts.join(', ')} text(s)${counts.length > 1 ? ', in the order of the edits' : ''}.`;
      });
    },
  });
}
