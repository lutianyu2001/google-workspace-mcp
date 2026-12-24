import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const batchUpdate = vi.fn();
const exportFile = vi.fn();

/** As Google does, gives the tabs only to a request that asks for their content. */
const getAsGoogle = async (params: any) => {
  const answer = await get(params);
  if (params.includeTabsContent) return answer;
  const { tabs: _tabs, ...data } = answer.data;
  return { ...answer, data };
};

vi.mock('../../clients.js', () => ({
  getDocsClient: vi.fn(async () => ({ documents: { get: getAsGoogle, batchUpdate } })),
  getDriveClient: vi.fn(async () => ({ files: { export: exportFile } })),
}));

const { register: readDocument } = await import('./readGoogleDoc.js');

const { register: listTabs } = await import('./listDocumentTabs.js');
const { register: deleteTab } = await import('./deleteTab.js');
const { register: findElement } = await import('./findElement.js');
const { register: findAndReplace } = await import('./findAndReplace.js');
const { register: applyTextStyle } = await import('./formatting/applyTextStyle.js');
const { register: applyParagraphStyle } = await import('./formatting/applyParagraphStyle.js');
const { register: modifyText } = await import('./modifyText.js');
const { register: batchApplyTextStyle } = await import('./formatting/batchApplyTextStyle.js');
const { register: findSectionsByHeading } = await import('./findSectionsByHeading.js');
const { register: listDocumentTables } = await import('./listDocumentTables.js');
const { register: appendText } = await import('./appendToGoogleDoc.js');
const { register: appendMarkdown } = await import('../utils/appendMarkdownToGoogleDoc.js');
const { register: replaceDocumentWithMarkdown } =
  await import('../utils/replaceDocumentWithMarkdown.js');
const { register: listSmartChips } = await import('./listSmartChips.js');

const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };

/** A tab whose body is the one paragraph `text`, starting at index 1. */
const tab = (tabId: string, text: string, childTabs?: unknown[]) => ({
  tabProperties: { tabId },
  documentTab: {
    body: {
      content: [
        {
          startIndex: 1,
          endIndex: 1 + text.length,
          paragraph: {
            elements: [{ startIndex: 1, endIndex: 1 + text.length, textRun: { content: text } }],
          },
        },
      ],
    },
  },
  ...(childTabs && { childTabs }),
});

/** Runs a tool and returns the texts it answers with, one per content block. */
async function run(register: (server: any) => void, args: Record<string, unknown>) {
  let tool: any;
  register({ addTool: (config: any) => (tool = config) });
  const result = await tool.execute(tool.parameters.parse({ documentId: 'doc1', ...args }), {
    log,
  });
  return typeof result === 'string' ? [result] : result.content.map((block: any) => block.text);
}

beforeEach(() => {
  get.mockReset();
  batchUpdate.mockReset();
  exportFile.mockReset();
  batchUpdate.mockResolvedValue({ data: {} });
});

describe('readDocument as plain text', () => {
  it('asks for the text of table cells, with and without a tabId', async () => {
    get.mockResolvedValue({
      data: { tabs: [{ tabProperties: { tabId: 't.0' }, documentTab: { body: { content: [] } } }] },
    });
    await run(readDocument, {});
    await run(readDocument, { tabId: 't.0' });
    for (const [params] of get.mock.calls) {
      expect(params.fields).toContain(
        'table(tableRows(tableCells(content(paragraph(elements(textRun(content)))'
      );
    }
  });
});

describe('a tabId the document does not have', () => {
  const missing = /^Tab with ID "nope" not found in document\.$/;

  beforeEach(() => {
    get.mockResolvedValue({
      data: { tabs: [{ tabProperties: { tabId: 't.0' }, documentTab: { body: { content: [] } } }] },
    });
  });

  it('is refused by a tool that lists things', async () => {
    await expect(run(listSmartChips, { tabId: 'nope' })).rejects.toThrow(missing);
  });

  it('is refused by the tools that look for text or a paragraph first', async () => {
    const style = { bold: true };
    await expect(
      run(applyTextStyle, { tabId: 'nope', target: { textToFind: 'x' }, style })
    ).rejects.toThrow(missing);
    await expect(
      run(applyParagraphStyle, {
        tabId: 'nope',
        target: { indexWithinParagraph: 3 },
        style: { alignment: 'CENTER' },
      })
    ).rejects.toThrow(missing);
    expect(batchUpdate).not.toHaveBeenCalled();
  });

  it('is named by findAndReplace, where Google only reports an internal error', async () => {
    batchUpdate.mockRejectedValue(
      Object.assign(new Error('Internal error encountered.'), { code: 500 })
    );
    const args = { findText: 'a', replaceText: 'b' };
    await expect(run(findAndReplace, { ...args, tabId: 'nope' })).rejects.toThrow(missing);
    await expect(run(findAndReplace, { ...args, tabId: 't.0' })).rejects.toThrow(
      'Internal error encountered.'
    );
  });
});

describe('readDocument when the Docs API is refused', () => {
  it('does not pass the export of the whole document off as one tab', async () => {
    get.mockRejectedValue(Object.assign(new Error('forbidden'), { code: 403 }));
    exportFile.mockResolvedValue({ data: 'every tab' });
    expect(await run(readDocument, {})).toEqual(['Content (9 characters):\n---\nevery tab']);
    await expect(run(readDocument, { tabId: 't.1' })).rejects.toThrow('Permission denied');
  });
});

describe('findElement', () => {
  it('searches the tab it is given, nested ones too', async () => {
    get.mockResolvedValue({
      data: { tabs: [tab('t.0', 'alpha\n'), tab('t.1', 'beta\n', [tab('t.2', 'a gamma\n')])] },
    });
    const [answer] = await run(findElement, { textQuery: 'gamma', tabId: 't.2' });
    expect(JSON.parse(answer).elements).toEqual([
      { type: 'text', instance: 1, startIndex: 3, endIndex: 8, text: 'gamma' },
    ]);
    await expect(run(findElement, { textQuery: 'gamma', tabId: 'nope' })).rejects.toThrow(
      'Tab with ID "nope" not found in document.'
    );
  });
});

describe('a call without a tabId on a document with several tabs', () => {
  const note =
    "Note: this covers only the first of the document's 3 tabs. For another, pass its tabId from listTabs.";
  const several = {
    data: { tabs: [tab('t.0', 'alpha\n'), tab('t.1', 'beta\n', [tab('t.2', 'gamma\n')])] },
  };
  const single = { data: { tabs: [tab('t.0', 'alpha\n')] } };

  it.each(['text', 'markdown', 'json'])('readDocument says so beside the %s', async (format) => {
    get.mockResolvedValue(several);
    const [first, content] = await run(readDocument, { format });
    expect(first).toBe(note);
    expect(content).toContain('alpha');
    expect(content).not.toContain('beta');

    expect(await run(readDocument, { format, tabId: 't.2' })).toHaveLength(1);
    get.mockResolvedValue(single);
    expect(await run(readDocument, { format })).toEqual([content]);
  });

  it('readDocument says so when the first tab is empty', async () => {
    get.mockResolvedValue({
      data: { tabs: [tab('t.0', '\n'), tab('t.1', 'b\n'), tab('t.2', '')] },
    });
    expect(await run(readDocument, {})).toEqual([note, 'Document found, but appears empty.']);
  });

  it.each([
    ['listDocumentTables', listDocumentTables, {}],
    ['listSmartChips', listSmartChips, {}],
    ['findSectionsByHeading', findSectionsByHeading, { headings: ['x'] }],
    ['findElement', findElement, { textQuery: 'alpha' }],
  ])('%s says so in its JSON', async (_name, register, args) => {
    get.mockResolvedValue(several);
    expect(JSON.parse((await run(register, args))[0]).note).toBe(note);
    expect(JSON.parse((await run(register, { ...args, tabId: 't.0' }))[0])).not.toHaveProperty(
      'note'
    );
    get.mockResolvedValue(single);
    expect(JSON.parse((await run(register, args))[0])).not.toHaveProperty('note');
  });

  it('a search that finds nothing says so', async () => {
    get.mockResolvedValue(several);
    const target = { textToFind: 'gamma' };
    const style = { bold: true };
    expect((await run(findElement, { textQuery: 'gamma' }))[0]).toContain(note);
    for (const call of [
      run(modifyText, { target, text: 'x' }),
      run(applyTextStyle, { target, style }),
      run(applyParagraphStyle, { target, style: { alignment: 'CENTER' } }),
      run(batchApplyTextStyle, { operations: [{ target, style }] }),
    ]) {
      await expect(call).rejects.toThrow(note);
    }
    expect(batchUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['appendText', appendText, { text: 'x' }],
    ['appendMarkdown', appendMarkdown, { markdown: 'x' }],
    ['replaceDocumentWithMarkdown', replaceDocumentWithMarkdown, { markdown: 'x' }],
  ])('%s says so once it has written', async (_name, register, args) => {
    get.mockResolvedValue(several);
    expect((await run(register, args))[0]).toContain(note);
    expect((await run(register, { ...args, tabId: 't.2' }))[0]).not.toContain('Note:');
    get.mockResolvedValue(single);
    expect((await run(register, args))[0]).not.toContain('Note:');
  });
});

describe('readDocument with a maxLength', () => {
  it.each([
    ['text', 'alpha\n', '4 more characters'],
    ['markdown', 'alpha', 'Markdown truncated to 2 chars of 5 total'],
    ['json', '{', 'JSON truncated'],
  ])('cuts the %s and says so', async (format, whole, said) => {
    get.mockResolvedValue({ data: { tabs: [tab('t.0', 'alpha\n')] } });
    const [answer] = await run(readDocument, { format, maxLength: 2 });
    expect(answer).toContain(whole.slice(0, 2));
    expect(answer).not.toContain('alp');
    expect(answer).toContain(said);
  });
});

describe('text put at the end or in place of the old', () => {
  const requests = () => batchUpdate.mock.calls.flatMap(([call]) => call.requestBody.requests);
  const inserted = () => requests().find((request) => request.insertText).insertText;

  it('goes before the last line break of the tab', async () => {
    get.mockResolvedValue({
      data: { tabs: [tab('t.0', 'alpha\n', [tab('t.1', 'longer text\n')])] },
    });
    await run(appendText, { text: 'x' });
    expect(inserted()).toEqual({ location: { index: 6 }, text: '\nx' });
    batchUpdate.mockClear();
    await run(appendText, { text: 'x', tabId: 't.1' });
    expect(inserted()).toEqual({ location: { index: 12, tabId: 't.1' }, text: '\nx' });
  });

  it('replaces all but the last line break, in the tab asked for', async () => {
    get.mockResolvedValue({ data: { tabs: [tab('t.0', 'a\n'), tab('t.1', 'alpha\n')] } });
    await run(replaceDocumentWithMarkdown, { markdown: 'x', tabId: 't.1' });
    expect(requests()[0]).toEqual({
      deleteContentRange: { range: { startIndex: 1, endIndex: 6, tabId: 't.1' } },
    });
    expect(inserted().location).toEqual({ index: 1, tabId: 't.1' });
  });
});

describe('listTabs with includeContent', () => {
  it('gives the length of every tab, nested ones too, from the end index of its body', async () => {
    const withEnd = (tabId: string, endIndex: number, childTabs: unknown[] = []) => ({
      tabProperties: { tabId },
      documentTab: { body: { content: [{ endIndex: 1 }, { endIndex }] } },
      childTabs,
    });
    get.mockResolvedValue({ data: { tabs: [withEnd('t.0', 7, [withEnd('t.1', 2)])] } });
    const [answer] = await run(listTabs, { includeContent: true });
    expect(JSON.parse(answer).tabs.map((t: any) => t.characterCount)).toEqual([6, 1]);
    // One for the top level and one for each of the three levels nested in it.
    expect(get.mock.calls[0][0].fields.split('documentTab(')).toHaveLength(5);
  });
});

describe('deleteTab', () => {
  const titled = (tabId: string, title: string, childTabs: unknown[] = []) => ({
    tabProperties: { tabId, title },
    childTabs,
  });

  beforeEach(() => {
    get.mockResolvedValue({
      data: { tabs: [titled('t.0', 'One'), titled('t.1', 'Two', [titled('t.2', 'Three')])] },
    });
  });

  it('deletes the tab and names what went with it', async () => {
    expect(await run(deleteTab, { tabId: 't.1' })).toEqual([
      'Successfully deleted tab "Two" (t.1) and the tabs nested in it: "Three" (t.2).',
    ]);
    expect(batchUpdate.mock.calls[0][0].requestBody.requests).toEqual([
      { deleteTab: { tabId: 't.1' } },
    ]);
    expect(await run(deleteTab, { tabId: 't.0' })).toEqual([
      'Successfully deleted tab "One" (t.0).',
    ]);
  });

  it.each([
    [404, 'Document not found (ID: doc1).'],
    [403, 'Permission denied for document (ID: doc1).'],
    [500, 'Failed to delete tab: broken'],
  ])('reports a %i', async (code, message) => {
    get.mockRejectedValue(Object.assign(new Error('broken'), { code }));
    await expect(run(deleteTab, { tabId: 't.1' })).rejects.toThrow(message);
  });

  it('changes nothing for a tab that is not there', async () => {
    await expect(run(deleteTab, { tabId: 'nope' })).rejects.toThrow(
      'Tab with ID "nope" not found in document.'
    );
    expect(batchUpdate).not.toHaveBeenCalled();
  });
});
