import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastMCP } from 'fastmcp';

const batchUpdate = vi.fn();
let content: any[];
vi.mock('../../clients.js', () => ({
  getDocsClient: async () => ({
    documents: {
      batchUpdate,
      // Like Google, returns only what the field mask asks for
      get: async ({ fields }: { fields: string }) => {
        const body = {
          content: content.map(({ startIndex, endIndex, ...element }) => ({
            startIndex,
            endIndex,
            ...(fields.includes('paragraph') ? element : {}),
          })),
        };
        return {
          data: { body, tabs: [{ tabProperties: { tabId: 't.1' }, documentTab: { body } }] },
        };
      },
    },
  }),
}));

const { registerUtilsTools } = await import('./index.js');

const tools: Record<string, any> = {};
registerUtilsTools({ addTool: (tool: any) => (tools[tool.name] = tool) } as unknown as FastMCP);
const log = { info() {}, error() {}, warn() {}, debug() {} };
const call = (name: string, args: object) =>
  tools[name].execute({ documentId: 'doc', ...args }, { log });

const paragraph = (startIndex: number, endIndex: number) => ({
  startIndex,
  endIndex,
  paragraph: { elements: [] },
});
const batches = () => batchUpdate.mock.calls.map(([call]) => call.requestBody);
const requests = () => batches().flatMap((body) => body.requests);
const plainParagraphs = () =>
  requests()
    .filter((r) => r.updateParagraphStyle?.paragraphStyle.namedStyleType === 'NORMAL_TEXT')
    .map(({ updateParagraphStyle: { range } }) => [range.startIndex, range.endIndex]);
const insertions = () =>
  requests()
    .filter((r) => r.insertText)
    .map(({ insertText }) => [insertText.location.index, insertText.text]);

beforeEach(() => {
  batchUpdate.mockReset();
  batchUpdate.mockResolvedValue({ data: { commentUpdateState: 'ALL_SAVED' } });
  content = [{ endIndex: 1, sectionBreak: {} }, paragraph(1, 7), paragraph(7, 20)];
});

describe('replaceDocumentWithMarkdown', () => {
  it('resets the new content together with the paragraph that cannot be deleted', async () => {
    await call('replaceDocumentWithMarkdown', { markdown: 'New' });
    expect(requests()[0].deleteContentRange.range).toEqual({ startIndex: 1, endIndex: 19 });
    expect(plainParagraphs()).toEqual([[1, 6]]);
  });

  it('only suggests the reset of that paragraph in suggest mode', async () => {
    await call('replaceDocumentWithMarkdown', { markdown: 'New', suggestMode: true });
    expect(plainParagraphs()).toEqual([
      [19, 20],
      [1, 5],
    ]);
    expect(batches().every((body) => body.writeControl?.writeMode === 'SUGGEST')).toBe(true);
  });
});

describe('replaceDocumentWithMarkdown with preserveTitle', () => {
  it.each([undefined, 't.1'])('keeps the first paragraph (tab %s)', async (tabId) => {
    await call('replaceDocumentWithMarkdown', { markdown: 'New', preserveTitle: true, tabId });
    expect(requests()[0].deleteContentRange.range).toMatchObject({ startIndex: 7, endIndex: 19 });
    expect(insertions()[0]).toEqual([7, 'New']);
    expect(plainParagraphs()).toEqual([[7, 12]]);
  });

  it('adds a paragraph after a title that is all the document has', async () => {
    content = [{ endIndex: 1, sectionBreak: {} }, paragraph(1, 7)];
    await call('replaceDocumentWithMarkdown', { markdown: 'New', preserveTitle: true });
    expect(requests().some((r) => r.deleteContentRange)).toBe(false);
    expect(insertions().slice(0, 2)).toEqual([
      [6, '\n'],
      [7, 'New'],
    ]);
  });
});

describe('replaceRangeWithMarkdown', () => {
  it('leaves the following paragraph alone', async () => {
    await call('replaceRangeWithMarkdown', { startIndex: 1, endIndex: 7, markdown: 'New' });
    expect(plainParagraphs()).toEqual([[1, 5]]);
  });

  it('leaves the paragraph alone whose text stands before the range', async () => {
    await call('replaceRangeWithMarkdown', { startIndex: 3, endIndex: 5, markdown: '# New' });
    expect(insertions()[0]).toEqual([3, '\n']);
    expect(plainParagraphs()).toEqual([[4, 8]]);
  });

  it('does not ask for a page break setting in a table cell', async () => {
    const tableCells = [{ content: [paragraph(10, 15)] }];
    content = [
      paragraph(1, 7),
      { startIndex: 7, endIndex: 16, table: { tableRows: [{ tableCells }] } },
      paragraph(16, 17),
    ];
    await call('replaceRangeWithMarkdown', { startIndex: 10, endIndex: 14, markdown: 'New' });
    const reset = requests().find((r) => r.updateParagraphStyle).updateParagraphStyle;
    expect(reset.fields).not.toMatch(/pageBreakBefore|\*/);
  });
});

describe('appendMarkdown', () => {
  it('resets the spacing, the new content and the last paragraph, not the old text', async () => {
    await call('appendMarkdown', { markdown: 'New', addNewlineIfNeeded: true });
    expect(insertions()[0]).toEqual([19, '\n\n']);
    expect(plainParagraphs()).toEqual([
      [20, 21],
      [21, 26],
    ]);
  });

  it('starts a heading on a line of its own when no spacing is added', async () => {
    await call('appendMarkdown', { markdown: '# New', addNewlineIfNeeded: false });
    expect(insertions()[0]).toEqual([19, '\n']);
    expect(plainParagraphs()).toEqual([[20, 25]]);
  });
});
