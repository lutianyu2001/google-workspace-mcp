import type { FastMCP } from 'fastmcp';
import { UserError } from 'fastmcp';
import { z } from 'zod';
import { getSlidesClient } from '../../clients.js';
import {
  BULLETS,
  findLayout,
  getDeck,
  newId,
  presentationId,
  reporting,
  update,
  type Page,
  type Request,
} from './slidesHelpers.js';

const SlideSchema = z.strictObject({
  layout: z
    .string()
    .optional()
    .describe(
      'Name or ID, e.g. TITLE, SECTION_HEADER, TITLE_AND_BODY, TITLE_AND_TWO_COLUMNS, TITLE_ONLY, BLANK. Default: what fits the texts given.'
    ),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  body: z
    .array(z.string())
    .optional()
    .describe('One text per body placeholder: two for two columns.'),
  bullets: z
    .boolean()
    .optional()
    .describe('Make each body line a bullet; leading tabs set its level.'),
  notes: z.string().optional().describe('Speaker notes.'),
});

function defaultLayout({ title, subtitle, body = [] }: z.infer<typeof SlideSchema>): string {
  if (body.length > 1) return 'TITLE_AND_TWO_COLUMNS';
  if (body.length === 1) return 'TITLE_AND_BODY';
  if (subtitle !== undefined) return 'TITLE';
  return title === undefined ? 'BLANK' : 'TITLE_ONLY';
}

/** A layout's placeholders for text, by what goes into them. */
function textPlaceholders(layout: Page) {
  const ids = (types: string[]) =>
    (layout.pageElements ?? [])
      .filter((element) => types.includes(element.shape?.placeholder?.type ?? ''))
      .sort((a, b) => (a.shape!.placeholder!.index ?? 0) - (b.shape!.placeholder!.index ?? 0))
      .map((element) => element.objectId!);
  return {
    title: ids(['TITLE', 'CENTERED_TITLE']),
    subtitle: ids(['SUBTITLE']),
    body: ids(['BODY']),
  };
}

export function register(server: FastMCP) {
  server.addTool({
    name: 'addSlides',
    description:
      "Adds slides to a presentation and fills their layouts' placeholders. Returns the new IDs.",
    parameters: z.strictObject({
      presentationId,
      slides: z.array(SlideSchema).min(1),
      position: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('Number the first new slide gets. Default: after the last.'),
    }),
    execute: async (args, { log }) => {
      log.info(`Adding ${args.slides.length} slide(s) to ${args.presentationId}`);
      return reporting(log, 'add slides', async () => {
        const client = await getSlidesClient();
        const deck = await getDeck(client, args.presentationId);
        const count = deck.slides?.length ?? 0;
        const first = args.position === undefined ? count : args.position - 1;
        if (first > count) {
          throw new UserError(`position can be at most ${count + 1}: there are ${count} slide(s).`);
        }

        const requests: Request[] = [];
        const added = args.slides.map((slide, i) => {
          const wanted = slide.layout ?? defaultLayout(slide);
          const layout = findLayout(deck, wanted, first);
          const placeholders = textPlaceholders(layout);
          const texts = {
            title: slide.title === undefined ? [] : [slide.title],
            subtitle: slide.subtitle === undefined ? [] : [slide.subtitle],
            body: slide.body ?? [],
          };
          const mappings: { layoutPlaceholderObjectId: string; objectId: string }[] = [];
          const fills: Request[] = [];
          const ids: string[] = [];
          for (const kind of ['title', 'subtitle', 'body'] as const) {
            if (texts[kind].length > placeholders[kind].length) {
              throw new UserError(
                `Slide ${i + 1} of this call has ${texts[kind].length} ${kind} text(s), but layout "${wanted}" has ` +
                  `${placeholders[kind].length} place(s) for it. Nothing was added. Choose another layout.`
              );
            }
            placeholders[kind].forEach((layoutPlaceholderObjectId, n) => {
              const objectId = newId();
              mappings.push({ layoutPlaceholderObjectId, objectId });
              ids.push(`${kind}${placeholders[kind].length > 1 ? n + 1 : ''} [${objectId}]`);
              const text = texts[kind][n];
              if (!text) return;
              fills.push({ insertText: { objectId, text } });
              if (kind === 'body' && slide.bullets) {
                fills.push({
                  createParagraphBullets: {
                    objectId,
                    textRange: { type: 'ALL' },
                    bulletPreset: BULLETS.DISC,
                  },
                });
              }
            });
          }
          const objectId = newId();
          requests.push(
            {
              createSlide: {
                objectId,
                insertionIndex: first + i,
                slideLayoutReference: { layoutId: layout.objectId },
                placeholderIdMappings: mappings,
              },
            },
            ...fills
          );
          return {
            objectId,
            notes: slide.notes,
            line: `Slide ${first + i + 1} [${objectId}] ${wanted}${ids.length ? `: ${ids.join(', ')}` : ''}`,
          };
        });

        await update(client, args.presentationId, requests);
        const answer = [`Added ${added.length} slide(s).`, ...added.map(({ line }) => line)];

        // Google names a slide's notes only once the slide exists.
        if (added.some(({ notes }) => notes)) {
          try {
            const { slides: pages } = await getDeck(
              client,
              args.presentationId,
              'slides(objectId,slideProperties(notesPage(notesProperties)))'
            );
            await update(
              client,
              args.presentationId,
              added.flatMap(({ objectId, notes }) => {
                if (!notes) return [];
                const page = pages?.find((slide) => slide.objectId === objectId);
                const notesId =
                  page?.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;
                if (!notesId) throw new Error(`slide ${objectId} has no place for notes`);
                return [{ insertText: { objectId: notesId, text: notes } }];
              })
            );
          } catch (error: any) {
            log.error(`Slides added, notes not: ${error?.message || error}`);
            answer.push(
              `The speaker notes were NOT written (${error?.message || error}). Do not add the slides again: write the notes with editSlideText.`
            );
          }
        }
        return answer.join('\n');
      });
    },
  });
}
