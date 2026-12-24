import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const batchUpdate = vi.fn();
const exportFile = vi.fn();

vi.mock('../../clients.js', () => ({
  getDocsClient: vi.fn(async () => ({ documents: { get, batchUpdate } })),
  getDriveClient: vi.fn(async () => ({ files: { export: exportFile } })),
}));

const { register: readDocument } = await import('./readGoogleDoc.js');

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
