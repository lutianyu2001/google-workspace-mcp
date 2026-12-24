import type { FastMCP } from 'fastmcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../clients.js', () => ({ getSlidesClient: vi.fn(), getDriveClient: vi.fn() }));
vi.mock('../../temporaryImage.js', () => ({ withTemporaryImage: vi.fn() }));

import { getDriveClient, getSlidesClient } from '../../clients.js';
import { withTemporaryImage } from '../../temporaryImage.js';
import { moveRequests } from './arrangeSlides.js';
import { registerSlidesTools } from './index.js';
import { boxOf, placeRequest, toSlidesError } from './slidesHelpers.js';

const EMU = 12700;
const FAMILY = '👨‍👩‍👧';

// ---------------------------------------------------------------------------
// A presentation as the API gives it
// ---------------------------------------------------------------------------

const content = (text: string) => ({
  textElements: [
    { endIndex: text.length + 1, paragraphMarker: {} },
    { endIndex: text.length + 1, textRun: { content: `${text}\n` } },
  ],
});
const at = (x: number, y: number, width: number, height: number) => ({
  size: {
    width: { magnitude: width * EMU, unit: 'EMU' },
    height: { magnitude: height * EMU, unit: 'EMU' },
  },
  transform: { scaleX: 1, scaleY: 1, translateX: x * EMU, translateY: y * EMU, unit: 'EMU' },
});
const shape = (objectId: string, text: string, placeholder?: string) => ({
  objectId,
  ...at(10, 20, 300, 40),
  shape: {
    shapeType: 'TEXT_BOX',
    ...(placeholder ? { placeholder: { type: placeholder } } : {}),
    ...(text ? { text: content(text) } : {}),
  },
});
const layout = (objectId: string, name: string, placeholders: [string, number?][], more = {}) => ({
  objectId,
  layoutProperties: { name, masterObjectId: 'm', ...more },
  pageElements: placeholders.map(([type, index], i) => ({
    objectId: `${objectId}_${i}`,
    shape: { placeholder: { type, index } },
  })),
});
const slide = (objectId: string, pageElements: object[], notes?: string) => ({
  objectId,
  slideProperties: {
    layoutObjectId: 'l1',
    masterObjectId: 'm',
    notesPage: {
      notesProperties: { speakerNotesObjectId: `${objectId}_notes` },
      pageElements:
        notes === undefined
          ? []
          : [{ objectId: `${objectId}_notes`, shape: { text: content(notes) } }],
    },
  },
  pageElements,
});

const makeDeck = () => ({
  presentationId: 'deck',
  title: 'MCP test',
  pageSize: {
    width: { magnitude: 720 * EMU, unit: 'EMU' },
    height: { magnitude: 405 * EMU, unit: 'EMU' },
  },
  layouts: [
    layout('l1', 'TITLE_AND_BODY', [['TITLE'], ['BODY'], ['SLIDE_NUMBER']]),
    // The API gives the placeholders in no particular order.
    layout('l2', 'TITLE_AND_TWO_COLUMNS', [['BODY', 2], ['TITLE'], ['BODY', 1]]),
    layout('l3', 'CUSTOM_1', [['TITLE']], { displayName: 'Quote' }),
  ],
  slides: [
    slide(
      's1',
      [shape('title', '你好 {{name}}', 'TITLE'), shape('body', '', 'BODY')],
      'Say {{name}}'
    ),
    slide('s2', [
      {
        objectId: 'table',
        ...at(50, 60, 1, 1),
        table: {
          rows: 2,
          columns: 2,
          tableColumns: [1, 2].map(() => ({ columnWidth: { magnitude: 100 * EMU, unit: 'EMU' } })),
          tableRows: [
            {
              rowHeight: { magnitude: 30 * EMU, unit: 'EMU' },
              // One cell over both columns: the second is not in the data.
              tableCells: [{ location: {}, columnSpan: 2, text: content('Head') }],
            },
            {
              rowHeight: { magnitude: 30 * EMU, unit: 'EMU' },
              tableCells: [
                { location: { rowIndex: 1 } },
                { location: { rowIndex: 1, columnIndex: 1 }, text: content('{{name}}') },
              ],
            },
          ],
        },
      },
      {
        objectId: 'group',
        ...at(100, 100, 0, 0),
        elementGroup: { children: [shape('inner', 'In a group')] },
      },
    ]),
    slide('s3', []),
  ],
});

// ---------------------------------------------------------------------------
// Calling the tools
// ---------------------------------------------------------------------------

type Tool = { name: string; parameters: any; execute: (args: any, context: any) => Promise<any> };

const tools = new Map<string, Tool>();
registerSlidesTools({
  addTool: (tool: Tool) => tools.set(tool.name, tool),
} as unknown as FastMCP);

const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
let deck: ReturnType<typeof makeDeck>;
let batchUpdate: ReturnType<typeof vi.fn>;
let slides: any;

/** Calls a tool as the server does, its arguments checked first. */
const call = async (name: string, args: object) => {
  const tool = tools.get(name)!;
  const deckId = name === 'createPresentation' ? {} : { presentationId: 'deck' };
  return tool.execute(tool.parameters.parse({ ...deckId, ...args }), { log });
};
const sent = (n = 0): any[] => batchUpdate.mock.calls[n][0].requestBody.requests;

/** What texts become when Google carries out insertText and deleteText as it documents them. */
function applied(requests: any[], texts: Record<string, string>): Record<string, string> {
  const after = { ...texts };
  for (const request of requests) {
    const { objectId, cellLocation: cell, ...rest } = request.insertText ?? request.deleteText;
    const key = cell ? `${objectId}:${cell.rowIndex}:${cell.columnIndex}` : objectId;
    const text = after[key] ?? '';
    if (request.insertText) {
      expect(rest.insertionIndex ?? 0).toBeLessThanOrEqual(text.length);
      const index = rest.insertionIndex ?? 0;
      after[key] = text.slice(0, index) + rest.text + text.slice(index);
    } else {
      const { startIndex, endIndex } = rest.textRange;
      expect(startIndex).toBeLessThan(endIndex);
      expect(endIndex).toBeLessThanOrEqual(text.length);
      after[key] = text.slice(0, startIndex) + text.slice(endIndex);
    }
  }
  return after;
}

beforeEach(() => {
  deck = makeDeck();
  batchUpdate = vi.fn(async () => ({ data: { replies: [{}] } }));
  slides = {
    presentations: {
      get: vi.fn(async () => ({ data: deck })),
      create: vi.fn(async () => ({ data: { presentationId: 'deck' } })),
      batchUpdate,
      pages: { get: vi.fn(), getThumbnail: vi.fn() },
    },
  };
  vi.mocked(getSlidesClient).mockResolvedValue(slides);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------

describe('readPresentation', () => {
  it('gives texts, tables, groups and notes with their IDs', async () => {
    expect(await call('readPresentation', {})).toBe(
      [
        '"MCP test", 3 slide(s) of 720x405 pt',
        'Layouts: TITLE_AND_BODY, TITLE_AND_TWO_COLUMNS, Quote',
        '',
        'Slide 1 [s1] TITLE_AND_BODY',
        '  [title] TITLE 10,20 300x40: "你好 {{name}}"',
        '  [body] BODY 10,20 300x40: (empty)',
        '  [s1_notes] notes: "Say {{name}}"',
        '',
        'Slide 2 [s2] TITLE_AND_BODY',
        '  [table] table 2x2 50,60 200x60:',
        '    0: ["Head",""]',
        '    1: ["","{{name}}"]',
        '  [group] group 110,120 300x40:',
        '    [inner] TEXT_BOX 110,120 300x40: "In a group"',
        '  [s2_notes] notes: (empty)',
        '',
        'Slide 3 [s3] TITLE_AND_BODY',
        '  [s3_notes] notes: (empty)',
      ].join('\n')
    );
  });

  it('takes slides by ID, number and range', async () => {
    const numbers = async (refs: string[]) =>
      [...(await call('readPresentation', { slides: refs })).matchAll(/^Slide (\d)/gm)].map(
        (match) => match[1]
      );
    expect(await numbers(['s3', '1'])).toEqual(['3', '1']);
    expect(await numbers(['2-3'])).toEqual(['2', '3']);
    await expect(numbers(['4'])).rejects.toThrow('There is no slide "4"');
  });

  it('names images, videos, lines, charts, word art and what it does not know', async () => {
    const box = at(1, 2, 3, 4);
    deck.slides[2].pageElements = [
      { objectId: 'i', ...box, image: { sourceUrl: 'https://e.com/a.png' }, title: 'A cat' },
      { objectId: 'v', ...box, video: { url: 'https://e.com/v' } },
      { objectId: 'l', ...box, line: {} },
      { objectId: 'w', ...box, wordArt: { renderedText: 'Wow' } },
      { objectId: 'c', ...box, sheetsChart: { spreadsheetId: 'sheet', chartId: 7 } },
      { objectId: 'x', ...box },
    ] as any;
    const lines = (await call('readPresentation', { slides: ['3'] })).split('\n');
    expect(lines.filter((line: string) => line.startsWith('  [')).slice(0, 6)).toEqual([
      '  [i] image 1,2 3x4 alt "A cat": https://e.com/a.png',
      '  [v] video 1,2 3x4: https://e.com/v',
      '  [l] line 1,2 3x4',
      '  [w] word art 1,2 3x4: "Wow"',
      '  [c] chart 1,2 3x4: 7 of spreadsheet sheet',
      '  [x] element 1,2 3x4',
    ]);
  });

  it('gives raw data only of named slides', async () => {
    await expect(call('readPresentation', { format: 'json' })).rejects.toThrow('needs `slides`');
    slides.presentations.pages.get.mockResolvedValue({ data: { objectId: 's2' } });
    expect(await call('readPresentation', { format: 'json', slides: ['2'] })).toBe(
      '[{"objectId":"s2"}]'
    );
  });
});

describe('editSlideText', () => {
  it('replaces by UTF-16 positions, also between Chinese and emoji', async () => {
    const text = `甲😀乙😀 ${FAMILY}名😀`;
    deck.slides[0].pageElements[0] = shape('title', text, 'TITLE');
    await call('editSlideText', { edits: [{ objectId: 'title', find: '😀', text: '🎉好' }] });
    expect(applied(sent(), { title: text })).toEqual({ title: `甲🎉好乙🎉好 ${FAMILY}名🎉好` });
  });

  it('fills a template field everywhere: shapes, cells and notes', async () => {
    const answer = await call('editSlideText', { edits: [{ find: '{{name}}', text: '小明' }] });
    expect(answer).toBe('Replaced 3 text(s).');
    expect(
      applied(sent(), {
        title: '你好 {{name}}',
        s1_notes: 'Say {{name}}',
        'table:1:1': '{{name}}',
      })
    ).toEqual({ title: '你好 小明', s1_notes: 'Say 小明', 'table:1:1': '小明' });
  });

  it('makes each edit on what the one before left', async () => {
    await call('editSlideText', {
      edits: [
        { objectId: 'title', text: 'one two' },
        { objectId: 'title', find: 'two', text: 'three\r\nfour' },
        { objectId: 'title', find: 'four', text: '' },
      ],
    });
    expect(batchUpdate).toHaveBeenCalledTimes(1);
    expect(applied(sent(), { title: '你好 {{name}}' })).toEqual({ title: 'one three\n' });
  });

  it('inserts into the old text, whose style the new one takes, at a whole character', async () => {
    const text = `a ${FAMILY}b`;
    deck.slides[0].pageElements[0] = shape('title', text, 'TITLE');
    await call('editSlideText', {
      edits: [{ objectId: 'title', find: `${FAMILY}b`, text: 'New\u0007\ue000' }],
    });
    expect(sent()).toMatchObject([
      { insertText: { insertionIndex: 2 + FAMILY.length, text: 'New' } },
      { deleteText: {} },
      { deleteText: {} },
    ]);
    expect(applied(sent(), { title: text })).toEqual({ title: 'a New' });
  });

  it('inserts behind a single character, not before it, where its style is not taken', async () => {
    deck.slides[0].pageElements[0] = shape('title', 'a 行', 'TITLE');
    await call('editSlideText', { edits: [{ objectId: 'title', find: '行', text: 'b' }] });
    expect(sent()[0].insertText.insertionIndex).toBe(3);
    expect(applied(sent(), { title: 'a 行' })).toEqual({ title: 'a b' });
  });

  it('writes into what is empty: a placeholder, a cell, notes that do not exist yet', async () => {
    await call('editSlideText', {
      edits: [
        { objectId: 'body', text: 'a' },
        { objectId: 'table', row: 1, column: 0, text: 'b' },
        { objectId: 's3_notes', text: 'c' },
      ],
    });
    expect(sent().every((request) => request.insertText)).toBe(true);
    expect(applied(sent(), {})).toEqual({ body: 'a', 'table:1:0': 'b', s3_notes: 'c' });
  });

  it.each([
    ['a table without a cell', { objectId: 'table', text: 'x' }, 'does not name one text'],
    ['a slide', { objectId: 's3', text: 'x' }, 'does not name one text'],
    ['no object', { text: 'x' }, 'does not name one text'],
    ['a text that is not there', { find: 'nowhere', text: 'x' }, 'was not found there'],
    ['an unknown ID', { objectId: 'nope', text: 'x' }, 'No slide has an object "nope"'],
    ['a merged-away cell', { objectId: 'table', row: 0, column: 1, text: 'x' }, 'no table cell'],
  ])('changes nothing for %s', async (_name, edit, message) => {
    const edits = [{ objectId: 'title', text: 'fine' }, edit];
    await expect(call('editSlideText', { edits })).rejects.toThrow(message);
    expect(batchUpdate).not.toHaveBeenCalled();
  });
});

describe('styleSlideText', () => {
  it('styles every occurrence and only the fields given', async () => {
    deck.slides[0].pageElements[0] = shape('title', '😀好 好', 'TITLE');
    await call('styleSlideText', {
      targets: [{ objectId: 'title', find: '好' }],
      style: { bold: false, fontSize: 20, color: '#f00' },
    });
    expect(sent().map((request) => request.updateTextStyle.textRange)).toEqual([
      { type: 'FIXED_RANGE', startIndex: 2, endIndex: 3 },
      { type: 'FIXED_RANGE', startIndex: 4, endIndex: 5 },
    ]);
    expect(sent()[0].updateTextStyle).toMatchObject({
      fields: 'bold,fontSize,foregroundColor',
      style: {
        bold: false,
        fontSize: { magnitude: 20, unit: 'PT' },
        foregroundColor: { opaqueColor: { rgbColor: { red: 1, green: 0, blue: 0 } } },
      },
    });
  });

  it('takes a whole table row and leaves empty texts out, which Google refuses', async () => {
    const targets = [{ objectId: 'table', row: 1 }];
    await call('styleSlideText', { targets, style: { alignment: 'CENTER' } });
    expect(sent()).toEqual([
      {
        updateParagraphStyle: {
          objectId: 'table',
          cellLocation: { rowIndex: 1, columnIndex: 1 },
          textRange: { type: 'ALL' },
          style: { alignment: 'CENTER' },
          fields: 'alignment',
        },
      },
    ]);
    await expect(
      call('styleSlideText', { targets: [{ objectId: 'body' }], style: { bold: true } })
    ).rejects.toThrow('has no text to style');
  });

  it('makes bullets last, of whole paragraphs, neighbors as one list and from the end', async () => {
    const text = 'x one x\n\tx two\nthree\nfour x';
    deck.slides[0].pageElements[0] = shape('title', text, 'TITLE');
    await call('styleSlideText', {
      targets: [{ objectId: 'title', find: 'x' }],
      style: { bullets: 'NUMBERED', italic: true },
    });
    const kinds = sent().map((request) => Object.keys(request)[0]);
    expect(kinds).toEqual([
      ...Array(4).fill('updateTextStyle'),
      ...Array(2).fill('createParagraphBullets'),
    ]);
    const ranges = sent()
      .slice(4)
      .map((request) => request.createParagraphBullets.textRange);
    expect(ranges.map(({ startIndex, endIndex }) => text.slice(startIndex, endIndex))).toEqual([
      'four x',
      'x one x\n\tx two',
    ]);
  });

  it('removes a link when its address is empty', async () => {
    await call('styleSlideText', { targets: [{ objectId: 'title' }], style: { linkUrl: '' } });
    expect(sent()[0].updateTextStyle).toMatchObject({ style: {}, fields: 'link' });
  });
});

describe('addSlides', () => {
  it('fills the placeholders of the layout that fits, in their order', async () => {
    await call('addSlides', { slides: [{ title: 'T', body: ['left', 'right'] }], position: 2 });
    const [create, ...fills] = sent();
    expect(create.createSlide).toMatchObject({
      insertionIndex: 1,
      slideLayoutReference: { layoutId: 'l2' },
    });
    const placeholderOf = Object.fromEntries(
      create.createSlide.placeholderIdMappings.map((mapping: any) => [
        mapping.objectId,
        mapping.layoutPlaceholderObjectId,
      ])
    );
    expect(
      fills.map(({ insertText }) => [placeholderOf[insertText.objectId], insertText.text])
    ).toEqual([
      ['l2_1', 'T'],
      ['l2_2', 'left'],
      ['l2_0', 'right'],
    ]);
  });

  it.each([
    [{}, 'BLANK'],
    [{ title: 'T' }, 'TITLE_ONLY'],
    [{ title: 'T', subtitle: 'S' }, 'TITLE'],
    [{ title: 'T', body: ['b'] }, 'TITLE_AND_BODY'],
    [{ body: ['b', 'c'] }, 'TITLE_AND_TWO_COLUMNS'],
  ])('takes for %j the layout %s', async (wanted, name) => {
    const types: [string, number?][] = [['TITLE'], ['SUBTITLE'], ['BODY', 0], ['BODY', 1]];
    deck.layouts = ['BLANK', 'TITLE_ONLY', 'TITLE', 'TITLE_AND_BODY', 'TITLE_AND_TWO_COLUMNS'].map(
      (each) => layout(each, each, types)
    );
    await call('addSlides', { slides: [wanted] });
    expect(sent()[0].createSlide.slideLayoutReference).toEqual({ layoutId: name });
  });

  it('takes the layout of the master its neighbor has, where several share a name', async () => {
    deck.layouts.unshift(layout('other', 'TITLE_AND_BODY', [], { masterObjectId: 'm2' }));
    await call('addSlides', { slides: [{ body: ['b'] }] });
    expect(sent()[0].createSlide.slideLayoutReference).toEqual({ layoutId: 'l1' });
  });

  it('puts bullets on the body only, and slides one after the other', async () => {
    const wanted = { title: 'T', body: ['b'], bullets: true };
    const answer = await call('addSlides', { slides: [wanted, wanted], position: 4 });
    const slidesMade = sent().filter((request) => request.createSlide);
    expect(slidesMade.map((request) => request.createSlide.insertionIndex)).toEqual([3, 4]);
    expect(answer).toMatch(/^Slide 4 .*\nSlide 5 /m);
    const bodies = sent().filter((request) => request.insertText?.text === 'b');
    const bulleted = sent().filter((request) => request.createParagraphBullets);
    expect(bulleted.map((request) => request.createParagraphBullets.objectId)).toEqual(
      bodies.map((request) => request.insertText.objectId)
    );
  });

  it('refuses a position behind the end', async () => {
    await expect(call('addSlides', { slides: [{}], position: 5 })).rejects.toThrow('at most 4');
  });

  it("finds a theme's own layout by the name the editor shows", async () => {
    await call('addSlides', { slides: [{ layout: 'quote', title: 'T' }] });
    expect(sent()[0].createSlide).toMatchObject({
      insertionIndex: 3,
      slideLayoutReference: { layoutId: 'l3' },
    });
  });

  it.each([
    [{ layout: 'Nope' }, 'This presentation has: TITLE_AND_BODY, TITLE_AND_TWO_COLUMNS, Quote'],
    [{ layout: 'Quote', body: ['x'] }, 'layout "Quote" has 0 place(s) for it'],
  ])('adds nothing when %j does not fit', async (wrong, message) => {
    const wanted = [{ title: 'fine', body: ['b'] }, wrong];
    await expect(call('addSlides', { slides: wanted })).rejects.toThrow(message);
    expect(batchUpdate).not.toHaveBeenCalled();
  });

  it('writes notes once the slide is there, and says so when only that fails', async () => {
    const add = { slides: [{ title: 'T', body: ['b'], notes: 'n' }] };
    slides.presentations.get
      .mockResolvedValueOnce({ data: deck })
      .mockImplementationOnce(async () => ({
        data: { slides: [slide(sent()[0].createSlide.objectId, [])] },
      }));
    await call('addSlides', add);
    const id = sent()[0].createSlide.objectId;
    expect(sent(1)).toEqual([{ insertText: { objectId: `${id}_notes`, text: 'n' } }]);

    const answer = await call('addSlides', add);
    expect(answer).toContain('Added 1 slide(s).');
    expect(answer).toContain('NOT written');
  });
});

describe('arrangeSlides', () => {
  /** Carries out the moves as Google documents them, and checks what it asks for. */
  function moved(order: string[], requests: any[]): string[] {
    for (const { updateSlidesPosition: move } of requests) {
      const { slideObjectIds: ids, insertionIndex } = move;
      expect(order.filter((id) => ids.includes(id))).toEqual(ids);
      const before = order.slice(0, insertionIndex).filter((id) => !ids.includes(id));
      const after = order.slice(insertionIndex).filter((id) => !ids.includes(id));
      order = [...before, ...ids, ...after];
    }
    return order;
  }

  it.each([
    [['e'], 1, 'eabcd'],
    [['a'], 5, 'bcdea'],
    [['d', 'b'], 2, 'adbce'],
    [['a', 'b', 'c', 'd', 'e'], 1, 'abcde'],
    [['e', 'd', 'c', 'b', 'a'], 1, 'edcba'],
  ])('moves %j to %i', (ids, position, expected) => {
    const order = [...'abcde'];
    expect(moved(order, moveRequests(order, ids, position)).join('')).toBe(expected);
  });

  it('refuses a position that is not there', () => {
    expect(() => moveRequests([...'abc'], ['a'], 4)).toThrow('at most 3');
  });

  it('moves only to a position that is named, and says where the slides are then', async () => {
    const move = { action: 'move', slides: ['s3'] };
    await expect(call('arrangeSlides', move)).rejects.toThrow('needs `position`');
    expect(batchUpdate).not.toHaveBeenCalled();
    batchUpdate.mockImplementationOnce(async () => {
      deck.slides = [deck.slides[0], deck.slides[2], deck.slides[1]];
      return { data: {} };
    });
    expect(await call('arrangeSlides', { ...move, position: 2 })).toBe('Moved. Now slide 2 [s3].');
    expect(moved(['s1', 's2', 's3'], sent())).toEqual(['s1', 's3', 's2']);
  });

  it('duplicates slides to a place of their own', async () => {
    await call('arrangeSlides', { action: 'duplicate', slides: ['1', '2'], position: 1 });
    const copies = sent()
      .slice(0, 2)
      .map(({ duplicateObject }) => {
        expect(Object.keys(duplicateObject.objectIds)).toEqual([duplicateObject.objectId]);
        return duplicateObject.objectIds[duplicateObject.objectId];
      });
    const order = ['s1', copies[0], 's2', copies[1], 's3'];
    expect(moved(order, sent().slice(2))).toEqual([...copies, 's1', 's2', 's3']);
  });
});

describe('placing elements', () => {
  it('moves and resizes, whatever scale and rotation the element has', () => {
    const turned = {
      objectId: 'e',
      ...at(0, 0, 100, 50),
      // Scaled by 2 and turned by 90 degrees.
      transform: { shearY: 2, shearX: -2, translateX: 300 * EMU, translateY: 0, unit: 'EMU' },
    };
    expect(boxOf(turned)).toEqual({ x: 200, y: 0, width: 200, height: 100, rotation: 90 });
    const request: any = placeRequest(turned, { x: 5, y: 6, width: 100 });
    const box = boxOf({ ...turned, transform: request.updatePageElementTransform.transform });
    expect(box.x).toBeCloseTo(5);
    expect(box.y).toBeCloseTo(6);
    expect(box.width).toBeCloseTo(100);
    expect(box.height).toBeCloseTo(100);
    expect(box.rotation).toBe(90);
  });

  it.each([
    [{ width: 50 }, { width: 50, height: 25 }],
    [{ height: 100 }, { width: 200, height: 100 }],
    [
      { width: 10, height: 10 },
      { width: 10, height: 10 },
    ],
  ])('keeps the proportions of an image given only one side: %j', async (given, expected) => {
    const image = { objectId: 'pic', ...at(5, 6, 100, 50), image: {} };
    deck.slides[2].pageElements = [image] as any;
    await call('placeSlideElement', { objectId: 'pic', ...given });
    const { transform } = sent()[0].updatePageElementTransform;
    expect(boxOf({ ...image, transform })).toEqual({ x: 5, y: 6, ...expected, rotation: 0 });
  });

  it('refuses an element that is not there', async () => {
    await expect(call('placeSlideElement', { objectId: 'nope', x: 1 })).rejects.toThrow(
      'No slide has an element "nope"'
    );
  });

  it('refuses what Google cannot do', async () => {
    await expect(call('placeSlideElement', { objectId: 'inner', x: 1 })).rejects.toThrow(
      'Place the group'
    );
    await expect(call('placeSlideElement', { objectId: 'table', width: 9 })).rejects.toThrow(
      'updateTableColumnProperties'
    );
    await call('placeSlideElement', { objectId: 'table', x: 9 });
    expect(sent()[0].updatePageElementTransform.transform).toMatchObject({
      scaleX: 1,
      scaleY: 1,
      translateX: 9,
      translateY: 60,
    });
  });
});

describe('addSlideElement', () => {
  it('adds a table with its texts, centered', async () => {
    await call('addSlideElement', {
      slide: '2',
      table: [
        ['a', ''],
        ['好', 'd', 'e'],
      ],
    });
    const [{ createTable }, ...texts] = sent();
    expect(createTable).toMatchObject({
      rows: 2,
      columns: 3,
      elementProperties: { pageObjectId: 's2', transform: { translateX: 72, translateY: 172.5 } },
    });
    expect(applied(texts, {})).toEqual({
      [`${createTable.objectId}:0:0`]: 'a',
      [`${createTable.objectId}:1:0`]: '好',
      [`${createTable.objectId}:1:1`]: 'd',
      [`${createTable.objectId}:1:2`]: 'e',
    });
  });

  it('adds a text box, or another shape where asked', async () => {
    await call('addSlideElement', { slide: 's1', text: '你好😀', x: 1, y: 2, width: 100 });
    const [{ createShape }, { insertText }] = sent();
    expect(createShape).toMatchObject({
      shapeType: 'TEXT_BOX',
      elementProperties: {
        pageObjectId: 's1',
        size: { width: { magnitude: 100, unit: 'PT' }, height: { magnitude: 50, unit: 'PT' } },
        transform: { translateX: 1, translateY: 2, unit: 'PT' },
      },
    });
    expect(insertText).toEqual({ objectId: createShape.objectId, text: '你好😀' });

    await call('addSlideElement', { slide: 's1', text: '', shape: 'ellipse' });
    expect(sent(1)).toHaveLength(1);
    expect(sent(1)[0].createShape.shapeType).toBe('ELLIPSE');
  });

  it('does not lose an image that was added but not placed', async () => {
    slides.presentations.pages.get.mockRejectedValue(new Error('gone'));
    const answer = await call('addSlideElement', {
      slide: '1',
      imageUrl: 'https://example.com/a.png',
    });
    expect(answer).toContain(`[${sent()[0].createImage.objectId}]`);
    expect(answer).toContain('could not be placed (gone). Do not add it again');
  });

  it('takes exactly one kind of content', async () => {
    await expect(call('addSlideElement', { slide: '1' })).rejects.toThrow('exactly one');
    await expect(
      call('addSlideElement', { slide: '1', text: 'a', imageUrl: 'https://example.com/a.png' })
    ).rejects.toThrow('exactly one');
  });

  const image = () =>
    slides.presentations.pages.get.mockImplementation(async () => ({
      data: {
        pageElements: [{ objectId: sent()[0].createImage.objectId, ...at(0, 0, 1440, 405) }],
      },
    }));

  it.each([
    [{}, { x: 0, y: 101.25, width: 720, height: 202.5 }],
    [
      { width: 288, x: 1, y: 2 },
      { x: 1, y: 2, width: 288, height: 81 },
    ],
    [
      { width: 1000, height: 81, x: 0, y: 0 },
      { x: 0, y: 0, width: 288, height: 81 },
    ],
  ])('puts an image given %j in place, its proportions kept', async (where, expected) => {
    image();
    await call('addSlideElement', { slide: '1', imageUrl: 'https://example.com/a.png', ...where });
    const { transform } = sent(1)[0].updatePageElementTransform;
    expect(boxOf({ ...at(0, 0, 1440, 405), transform })).toEqual({ ...expected, rotation: 0 });
  });

  it('inserts a local image from its temporary copy, and passes on what is said of that', async () => {
    vi.mocked(withTemporaryImage).mockImplementation(async (_drive, _file, options, use) => {
      expect(options).toEqual({ openByLink: true });
      await use({ fileId: 'uploaded', url: 'https://drive.example/x' });
      return ' The copy is still there.';
    });
    image();
    const answer = await call('addSlideElement', { slide: '1', localImagePath: 'pic.png' });
    expect(sent()[0].createImage.url).toBe('https://drive.example/x');
    expect(answer).toContain(']. The copy is still there.');

    vi.mocked(withTemporaryImage).mockClear();
    await expect(
      call('addSlideElement', { slide: '1', localImagePath: 'notes.txt' })
    ).rejects.toThrow('PNG, JPEG and GIF');
    expect(withTemporaryImage).not.toHaveBeenCalled();
  });
});

describe('the other tools', () => {
  it('shows a slide as an image, and keeps its address to itself', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    slides.presentations.pages.getThumbnail.mockResolvedValue({
      data: { contentUrl: 'https://images.example/secret' },
    });
    const fetched = vi.fn(async () => new Response(png));
    vi.stubGlobal('fetch', fetched);
    expect(await call('getSlideThumbnail', { slide: '2' })).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: png.toString('base64'),
    });
    expect(slides.presentations.pages.getThumbnail.mock.calls[0][0]).toMatchObject({
      pageObjectId: 's2',
      'thumbnailProperties.thumbnailSize': 'MEDIUM',
    });

    fetched.mockResolvedValueOnce(new Response('', { status: 403 }));
    const error = await call('getSlideThumbnail', { slide: '2' }).catch((e) => e);
    expect(error.message).toContain('403');
    expect(error.message).not.toContain('secret');
  });

  it('creates in a folder through Drive, and does not lose a file it cannot read', async () => {
    const create = vi.fn(async () => ({ data: { id: 'new' } }));
    vi.mocked(getDriveClient).mockResolvedValue({ files: { create } } as any);
    const answer = await call('createPresentation', {
      title: 'T',
      parentFolderId: 'folder',
    });
    expect(answer).toContain('Created presentation new');
    expect(slides.presentations.create).not.toHaveBeenCalled();
    expect(create.mock.calls).toMatchObject([
      [{ requestBody: { name: 'T', parents: ['folder'] }, supportsAllDrives: true }],
    ]);

    slides.presentations.get.mockRejectedValueOnce(new Error('no'));
    expect(await call('createPresentation', { title: 'T' })).toContain('Do not create it again');
    expect(slides.presentations.create.mock.calls[0][0].requestBody).toEqual({ title: 'T' });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('passes requests through and gives back what Google answered', async () => {
    batchUpdate.mockResolvedValueOnce({
      data: { replies: [{}, { createLine: { objectId: 'line1' } }] },
    });
    const requests = [
      { deleteObject: { objectId: 'a' } },
      { createLine: { lineCategory: 'BENT' } },
    ];
    expect(await call('batchUpdatePresentation', { requests })).toBe(
      'Applied 2 request(s). Replies: [{"createLine":{"objectId":"line1"}}]'
    );
    expect(sent()).toEqual(requests);
  });

  it('does not pass comments off as saved when Google did not save them', async () => {
    batchUpdate.mockResolvedValueOnce({
      data: { commentUpdateState: 'ALL_FAILED_UNKNOWN_REASON' },
    });
    await expect(
      call('batchUpdatePresentation', { requests: [{ insertComment: {} }] })
    ).rejects.toThrow('did not save the comments');
  });

  it('deletes slides and elements', async () => {
    await call('deleteSlideObjects', { objectIds: ['s1', 'title', 's1'] });
    expect(sent().map((request) => request.deleteObject.objectId)).toEqual(['s1', 'title']);
  });
});

describe('errors', () => {
  it('say what to enable, and where, when the Slides API is off', () => {
    const link =
      'https://console.developers.google.com/apis/api/slides.googleapis.com/overview?project=123';
    const message = `Google Slides API has not been used in project 123 before or it is disabled. Enable it by visiting ${link} then retry.`;
    const error = Object.assign(new Error(message), {
      response: {
        status: 403,
        data: { error: { message, details: [{ reason: 'SERVICE_DISABLED' }] } },
      },
    });
    const { message: said } = toSlidesError(error, 'read the presentation');
    expect(said).toContain('the Google Slides API is not enabled');
    expect(said).toContain(`${link} `);
  });

  it('pass on what Google says otherwise', () => {
    expect(toSlidesError(new Error('Invalid requests[0]'), 'add slides').message).toBe(
      'Failed to add slides: Invalid requests[0]'
    );
  });
});
