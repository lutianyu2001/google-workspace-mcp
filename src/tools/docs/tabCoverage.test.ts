import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const batchUpdate = vi.fn();
const exportFile = vi.fn();

vi.mock('../../clients.js', () => ({
  getDocsClient: vi.fn(async () => ({ documents: { get, batchUpdate } })),
  getDriveClient: vi.fn(async () => ({ files: { export: exportFile } })),
}));

const { register: readDocument } = await import('./readGoogleDoc.js');

const { register: findAndReplace } = await import('./findAndReplace.js');
const { register: applyTextStyle } = await import('./formatting/applyTextStyle.js');
const { register: applyParagraphStyle } = await import('./formatting/applyParagraphStyle.js');
const { register: listSmartChips } = await import('./listSmartChips.js');

const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };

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
