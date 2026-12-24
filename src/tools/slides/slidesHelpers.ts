import { UserError } from 'fastmcp';
import type { slides_v1 } from 'googleapis';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export type Request = slides_v1.Schema$Request;
export type Page = slides_v1.Schema$Page;
export type PageElement = slides_v1.Schema$PageElement;
export type Presentation = slides_v1.Schema$Presentation;

type Log = { info: (message: string) => void; error: (message: string) => void };

export const presentationId = z
  .string()
  .describe('The ID between /d/ and /edit in a Google Slides URL.');

const ENABLE_URL = 'https://console.cloud.google.com/apis/library/slides.googleapis.com';

/** What the user reads when Google refuses a request. */
export function toSlidesError(error: any, doing: string): UserError {
  if (error instanceof UserError) return error;
  const answer = error?.response?.data?.error;
  const message: string = answer?.message || error?.message || 'Unknown error';
  const disabled =
    answer?.details?.some((detail: any) => detail.reason === 'SERVICE_DISABLED') ||
    /has not been used in project|SERVICE_DISABLED/.test(message);
  if (disabled) {
    const link = message.match(/https:\/\/console\.\S+?(?=[\s.,]*(?:\s|$))/)?.[0] ?? ENABLE_URL;
    return new UserError(
      `Failed to ${doing}: the Google Slides API is not enabled in the Google Cloud project of ` +
        `this server's OAuth client. The owner of that project has to enable it at ${link} ` +
        'Then wait a few minutes and try again. Logging in again is not needed.'
    );
  }
  return new UserError(`Failed to ${doing}: ${message}`);
}

/** Runs a tool's work and reports what goes wrong in it. */
export async function reporting<T>(log: Log, doing: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: any) {
    log.error(`Failed to ${doing}: ${error?.message || error}`);
    throw toSlidesError(error, doing);
  }
}

/**
 * Sends the requests as one batch, which Google applies whole or not at all.
 *
 * It names no required revision: a revision ID is valid only for the account that read it, and
 * with an editor account another one writes.
 */
export async function update(
  slides: slides_v1.Slides,
  id: string,
  requests: Request[]
): Promise<slides_v1.Schema$Response[]> {
  if (requests.length === 0) return [];
  const { data } = await slides.presentations.batchUpdate({
    presentationId: id,
    requestBody: { requests },
  });
  // Google answers 200 also when it did not save a comment.
  if (data.commentUpdateState === 'ALL_FAILED_UNKNOWN_REASON') {
    throw new Error('Google did not save the comments and gave no reason.');
  }
  return data.replies ?? [];
}

/** An ID for an object that a batch creates and goes on to use; short, since the model reads it. */
export function newId(): string {
  return `o_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
}

export const presentationUrl = (id: string) => `https://docs.google.com/presentation/d/${id}/edit`;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const TEXT = 'text(textElements(startIndex,endIndex,textRun(content),autoText(content)))';
const ELEMENT =
  'objectId,size,transform,title,description,' +
  `shape(shapeType,placeholder(type,index),${TEXT}),` +
  `table(rows,columns,tableRows(rowHeight,tableCells(location,${TEXT})),tableColumns),` +
  'image(sourceUrl,contentUrl),video(url),line(lineType),wordArt(renderedText),sheetsChart(spreadsheetId,chartId)';

/** Everything the tools need of a presentation, without styles, masters and borders. */
export const DECK_FIELDS =
  'presentationId,title,pageSize,' +
  'layouts(objectId,layoutProperties,pageElements(objectId,shape(placeholder(type,index)))),' +
  'slides(objectId,' +
  'slideProperties(layoutObjectId,masterObjectId,isSkipped,' +
  `notesPage(notesProperties,pageElements(objectId,shape(${TEXT})))),` +
  `pageElements(${ELEMENT},elementGroup))`;

export async function getDeck(
  slides: slides_v1.Slides,
  id: string,
  fields: string = DECK_FIELDS
): Promise<Presentation> {
  const { data } = await slides.presentations.get({ presentationId: id, fields });
  return data;
}

export const slideRef = z.string().describe('Slide ID, or its number (1 is the first).');

/** Finds slides by ID, number ("3") or range of numbers ("3-5"). */
export function findSlides(deck: Presentation, refs: string[]): Page[] {
  const all = deck.slides ?? [];
  return refs.flatMap((ref) => {
    const byId = all.find((slide) => slide.objectId === ref);
    if (byId) return [byId];
    const range = ref.match(/^(\d+)(?:-(\d+))?$/);
    const from = Number(range?.[1]);
    const to = Number(range?.[2] ?? range?.[1]);
    if (!range || from < 1 || to < from || to > all.length) {
      throw new UserError(
        `There is no slide "${ref}". The presentation has ${all.length} slide(s).`
      );
    }
    return all.slice(from - 1, to);
  });
}

/**
 * The text of a shape or cell without the newline that always ends it. Positions in it are the
 * API's indices: both count UTF-16 code units.
 */
export function textOf(content: slides_v1.Schema$TextContent | undefined | null): string {
  let text = '';
  for (const element of content?.textElements ?? []) {
    const part = element.textRun?.content ?? element.autoText?.content;
    if (part == null && !element.autoText) continue;
    // An automatic text (the slide number) counts by its place, not by what it shows.
    const start = element.startIndex ?? 0;
    const length = (element.endIndex ?? start) - start;
    text = text.padEnd(start) + (part ?? '').slice(0, length).padEnd(length);
  }
  return text.replace(/\n$/, '');
}

function notesOf(slide: Page): { id: string; text: string } | null {
  const notes = slide.slideProperties?.notesPage;
  const id = notes?.notesProperties?.speakerNotesObjectId;
  if (!id) return null;
  // The shape may not exist yet. Inserting text under its ID makes it.
  const shape = notes?.pageElements?.find((element) => element.objectId === id)?.shape;
  return { id, text: textOf(shape?.text) };
}

// ---------------------------------------------------------------------------
// Geometry, in points
// ---------------------------------------------------------------------------

const EMU_PER_PT = 12700;

type Matrix = { a: number; b: number; c: number; d: number; x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number; rotation: number };

function toPt(dimension: slides_v1.Schema$Dimension | undefined | null): number {
  const magnitude = dimension?.magnitude ?? 0;
  return dimension?.unit === 'PT' ? magnitude : magnitude / EMU_PER_PT;
}

export function pageSize(deck: Presentation): { width: number; height: number } {
  return { width: toPt(deck.pageSize?.width), height: toPt(deck.pageSize?.height) };
}

/** x' = a x + c y + x0, y' = b x + d y + y0 */
function matrixOf(element: PageElement): Matrix {
  const t = element.transform ?? {};
  const unit = t.unit === 'PT' ? 1 : EMU_PER_PT;
  return {
    a: t.scaleX ?? 0,
    b: t.shearY ?? 0,
    c: t.shearX ?? 0,
    d: t.scaleY ?? 0,
    x: (t.translateX ?? 0) / unit,
    y: (t.translateY ?? 0) / unit,
  };
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    x: m.a * n.x + m.c * n.y + m.x,
    y: m.b * n.x + m.d * n.y + m.y,
  };
}

type Bounds = { left: number; top: number; right: number; bottom: number };

function boundsUnder(matrix: Matrix, { left, top, right, bottom }: Bounds): Bounds {
  const corners = [
    [left, top],
    [right, top],
    [left, bottom],
    [right, bottom],
  ];
  const xs = corners.map(([x, y]) => matrix.a * x + matrix.c * y + matrix.x);
  const ys = corners.map(([x, y]) => matrix.b * x + matrix.d * y + matrix.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}

/** What an element covers in its own coordinates, before its transform. */
function ownBounds(element: PageElement): Bounds {
  const children = element.elementGroup?.children;
  if (children?.length) {
    const all = children.map((child) => boundsUnder(matrixOf(child), ownBounds(child)));
    return {
      left: Math.min(...all.map((bounds) => bounds.left)),
      top: Math.min(...all.map((bounds) => bounds.top)),
      right: Math.max(...all.map((bounds) => bounds.right)),
      bottom: Math.max(...all.map((bounds) => bounds.bottom)),
    };
  }
  const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);
  const { table } = element;
  if (table?.tableColumns?.length) {
    return {
      left: 0,
      top: 0,
      right: total(table.tableColumns.map((column) => toPt(column.columnWidth))),
      bottom: total((table.tableRows ?? []).map((row) => toPt(row.rowHeight))),
    };
  }
  return { left: 0, top: 0, right: toPt(element.size?.width), bottom: toPt(element.size?.height) };
}

function boxUnder(matrix: Matrix, element: PageElement): Box {
  const own = ownBounds(element);
  const bounds = boundsUnder(matrix, own);
  return {
    x: bounds.left,
    y: bounds.top,
    width: Math.hypot(matrix.a, matrix.b) * (own.right - own.left),
    height: Math.hypot(matrix.c, matrix.d) * (own.bottom - own.top),
    rotation: Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI),
  };
}

/** Where an element that is in no group stands on its page. */
export const boxOf = (element: PageElement): Box => boxUnder(matrixOf(element), element);

export type Placement = { x?: number; y?: number; width?: number; height?: number };

/** The request that puts an element in no group where `to` says; what it leaves out stays. */
export function placeRequest(element: PageElement, to: Placement): Request {
  const box = boxOf(element);
  const factor = (wanted: number | undefined, now: number) => {
    if (wanted === undefined) return 1;
    if (!now)
      throw new UserError('An element without extent in a direction cannot be resized in it.');
    return wanted / now;
  };
  const matrix = multiply(matrixOf(element), {
    a: factor(to.width, box.width),
    b: 0,
    c: 0,
    d: factor(to.height, box.height),
    x: 0,
    y: 0,
  });
  const moved = boxUnder(matrix, element);
  return {
    updatePageElementTransform: {
      objectId: element.objectId,
      applyMode: 'ABSOLUTE',
      transform: {
        scaleX: matrix.a,
        shearY: matrix.b,
        shearX: matrix.c,
        scaleY: matrix.d,
        translateX: matrix.x + (to.x ?? box.x) - moved.x,
        translateY: matrix.y + (to.y ?? box.y) - moved.y,
        unit: 'PT',
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Describing
// ---------------------------------------------------------------------------

type Cell = { row: number; column: number; text: string };

export function cellsOf(table: slides_v1.Schema$Table): Cell[] {
  return (table.tableRows ?? []).flatMap((row, r) =>
    (row.tableCells ?? []).map((cell, c) => ({
      row: cell.location ? (cell.location.rowIndex ?? 0) : r,
      column: cell.location ? (cell.location.columnIndex ?? 0) : c,
      text: textOf(cell.text),
    }))
  );
}

function describeElement(element: PageElement, outer: Matrix | null, indent: string): string[] {
  const matrix = outer ? multiply(outer, matrixOf(element)) : matrixOf(element);
  const box = boxUnder(matrix, element);
  const [x, y, width, height] = [box.x, box.y, box.width, box.height].map(Math.round);
  const place = `${x},${y} ${width}x${height}${box.rotation ? ` rotated ${box.rotation}°` : ''}`;
  const alt = [element.title, element.description].filter(Boolean).join(': ');
  const line = (kind: string, content?: string) =>
    `${indent}[${element.objectId}] ${kind} ${place}` +
    `${alt ? ` alt ${JSON.stringify(alt)}` : ''}${content === undefined ? '' : `:${content && ` ${content}`}`}`;

  if (element.shape) {
    const { placeholder, shapeType } = element.shape;
    const text = textOf(element.shape.text);
    return [
      line(placeholder?.type ?? shapeType ?? 'shape', text ? JSON.stringify(text) : '(empty)'),
    ];
  }
  if (element.table) {
    const { rows = 0, columns = 0 } = element.table;
    const grid = Array.from({ length: rows ?? 0 }, () => Array<string>(columns ?? 0).fill(''));
    for (const { row, column, text } of cellsOf(element.table)) {
      if (grid[row]) grid[row][column] = text;
    }
    return [
      line(`table ${rows}x${columns}`, ''),
      ...grid.map((cells, row) => `${indent}  ${row}: ${JSON.stringify(cells)}`),
    ];
  }
  if (element.elementGroup) {
    const children = element.elementGroup.children ?? [];
    return [
      line('group', ''),
      ...children.flatMap((child) => describeElement(child, matrix, `${indent}  `)),
    ];
  }
  if (element.image) return [line('image', element.image.sourceUrl ?? undefined)];
  if (element.video) return [line('video', element.video.url ?? undefined)];
  if (element.line) return [line('line')];
  if (element.wordArt)
    return [line('word art', JSON.stringify(element.wordArt.renderedText ?? ''))];
  if (element.sheetsChart) {
    const { spreadsheetId, chartId } = element.sheetsChart;
    return [line('chart', `${chartId} of spreadsheet ${spreadsheetId}`)];
  }
  return [line('element')];
}

/** A layout's API name ("TITLE_AND_BODY"), or what the editor calls it if it is the theme's own. */
function layoutName(layout: Page | undefined): string {
  const { name, displayName } = layout?.layoutProperties ?? {};
  return (/^CUSTOM/.test(name ?? '') ? displayName : null) ?? name ?? displayName ?? 'no layout';
}

/** A presentation as text: its slides in short, with the IDs the other tools take. */
export function describeDeck(deck: Presentation, only?: Page[]): string {
  const all = deck.slides ?? [];
  const { width, height } = pageSize(deck);
  const layouts = [...new Set((deck.layouts ?? []).map(layoutName))];
  const lines = [
    `${JSON.stringify(deck.title ?? '')}, ${all.length} slide(s) of ${Math.round(width)}x${Math.round(height)} pt`,
    ...(only ? [] : [`Layouts: ${layouts.join(', ')}`]),
  ];
  for (const slide of only ?? all) {
    const { layoutObjectId, isSkipped } = slide.slideProperties ?? {};
    const layout = deck.layouts?.find((page) => page.objectId === layoutObjectId);
    lines.push(
      '',
      `Slide ${all.indexOf(slide) + 1} [${slide.objectId}] ${layoutName(layout)}${isSkipped ? ' (skipped)' : ''}`,
      ...(slide.pageElements ?? []).flatMap((element) => describeElement(element, null, '  '))
    );
    const notes = notesOf(slide);
    if (notes)
      lines.push(`  [${notes.id}] notes: ${notes.text ? JSON.stringify(notes.text) : '(empty)'}`);
  }
  return lines.join('\n');
}

/** The layout a new slide at `index` gets by name or ID, from the theme of the slide before it. */
export function findLayout(deck: Presentation, wanted: string, index: number): Page {
  const before = deck.slides?.[Math.max(0, index - 1)];
  const master = before?.slideProperties?.masterObjectId;
  const layouts = deck.layouts ?? [];
  const same = (name: string | null | undefined) => name?.toLowerCase() === wanted.toLowerCase();
  const matches = layouts.filter(
    ({ objectId, layoutProperties }) =>
      objectId === wanted || same(layoutProperties?.name) || same(layoutProperties?.displayName)
  );
  const found =
    matches.find(({ layoutProperties }) => layoutProperties?.masterObjectId === master) ??
    matches[0];
  if (!found) {
    const names = [...new Set(layouts.map(layoutName))].join(', ');
    throw new UserError(`There is no layout "${wanted}". This presentation has: ${names}.`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Text to change or style
// ---------------------------------------------------------------------------

export const textTarget = {
  objectId: z
    .string()
    .optional()
    .describe('Shape, table, notes, group or slide ID. Omit for the whole presentation.'),
  row: z.number().int().min(0).optional().describe('Table row, from 0.'),
  column: z.number().int().min(0).optional().describe('Table column, from 0.'),
  find: z
    .string()
    .min(1)
    .optional()
    .describe('Take only this text (case-sensitive), wherever it occurs there.'),
};

export type TextTarget = { objectId?: string; row?: number; column?: number; find?: string };

/** One run of text in Google's sense: a shape's, a table cell's or a slide's notes. */
export type TextPlace = {
  objectId: string;
  cellLocation?: { rowIndex: number; columnIndex: number };
  text: string;
};

function placesIn(element: PageElement): TextPlace[] {
  const objectId = element.objectId!;
  if (element.shape) return [{ objectId, text: textOf(element.shape.text) }];
  if (element.table) {
    return cellsOf(element.table).map(({ row, column, text }) => ({
      objectId,
      cellLocation: { rowIndex: row, columnIndex: column },
      text,
    }));
  }
  return (element.elementGroup?.children ?? []).flatMap(placesIn);
}

function placesOfSlide(slide: Page): TextPlace[] {
  const notes = notesOf(slide);
  return [
    ...(slide.pageElements ?? []).flatMap(placesIn),
    ...(notes ? [{ objectId: notes.id, text: notes.text }] : []),
  ];
}

export function findElement(
  elements: PageElement[] | undefined,
  id: string
): { element: PageElement; grouped: boolean } | null {
  for (const element of elements ?? []) {
    if (element.objectId === id) return { element, grouped: false };
    const inside = findElement(element.elementGroup?.children, id);
    if (inside) return { ...inside, grouped: true };
  }
  return null;
}

/** All the places a target names. Their text is what `deck` had when it was read. */
export function findPlaces(deck: Presentation, target: TextTarget): TextPlace[] {
  const { objectId, row, column } = target;
  const slides = deck.slides ?? [];
  let places: TextPlace[];
  const slide = slides.find((page) => page.objectId === objectId);
  if (objectId === undefined) {
    places = slides.flatMap(placesOfSlide);
  } else if (slide) {
    places = placesOfSlide(slide);
  } else {
    const element = slides.map((page) => findElement(page.pageElements, objectId)).find(Boolean);
    const notes = slides.map(notesOf).find((entry) => entry?.id === objectId);
    if (element) places = placesIn(element.element);
    else if (notes) places = [{ objectId, text: notes.text }];
    else
      throw new UserError(
        `No slide has an object "${objectId}". See readPresentation for the IDs.`
      );
  }
  if (row !== undefined || column !== undefined) {
    places = places.filter(
      ({ cellLocation: cell }) =>
        cell &&
        (row === undefined || cell.rowIndex === row) &&
        (column === undefined || cell.columnIndex === column)
    );
    if (!places.length) {
      throw new UserError(
        `"${objectId ?? 'The presentation'}" has no table cell at row ${row ?? 'any'}, column ${column ?? 'any'}. A merged cell is addressed by its first row and column.`
      );
    }
  }
  return places;
}

/** Where `find` starts in `text`, in UTF-16 code units; matches do not overlap. */
export function occurrences(text: string, find: string): number[] {
  const starts: number[] = [];
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) {
    starts.push(at);
  }
  return starts;
}

/** Leaves out what is not set, so that it does not go into a request or its field mask. */
export function defined<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

export const pt = (magnitude: number) => ({ magnitude, unit: 'PT' });

export const BULLETS = {
  DISC: 'BULLET_DISC_CIRCLE_SQUARE',
  NUMBERED: 'NUMBERED_DIGIT_ALPHA_ROMAN',
  CHECKBOX: 'BULLET_CHECKBOX',
};
