import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../clients.js', () => ({
  getDocsClient: vi.fn(),
  getDriveClient: vi.fn(),
  getScriptClient: vi.fn(),
}));
vi.mock('../../temporaryImage.js', () => ({ withTemporaryImage: vi.fn() }));

import { getDocsClient, getDriveClient, getScriptClient } from '../../clients.js';
import { withTemporaryImage } from '../../temporaryImage.js';
import { register } from './insertImage.js';

let execute: (args: any, context: any) => Promise<string>;
register({ addTool: (tool: any) => (execute = tool.execute) } as any);
const call = (args: object) =>
  execute({ documentId: 'doc', index: 1, ...args }, { log: { info: vi.fn(), error: vi.fn() } });

const drive = { name: 'drive' };
const batchUpdate = vi.fn(async (_request: any) => ({ data: {} }));
const run = vi.fn(async (_request: any) => ({ data: { response: { result: { success: true } } } }));
const sent = () => batchUpdate.mock.calls.map(([request]) => request.requestBody.requests[0]);

beforeEach(() => {
  vi.stubEnv('APPS_SCRIPT_DEPLOYMENT_ID', '');
  vi.mocked(getDocsClient).mockResolvedValue({ documents: { batchUpdate } } as any);
  vi.mocked(getDriveClient).mockResolvedValue(drive as any);
  vi.mocked(getScriptClient).mockResolvedValue({ scripts: { run } } as any);
  vi.mocked(withTemporaryImage).mockImplementation(async (_drive, _file, { openByLink }, use) => {
    await use({ fileId: 'up', url: openByLink ? 'https://drive.example/up' : '' });
    return ' The copy is still there.';
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('insertImage', () => {
  it('inserts a local image from its temporary copy, and passes on what is said of that', async () => {
    const answer = await call({ localImagePath: 'pic.png', width: 30, height: 20 });
    expect(vi.mocked(withTemporaryImage).mock.calls[0].slice(0, 3)).toEqual([
      drive,
      'pic.png',
      { openByLink: true },
    ]);
    expect(sent()[0].insertInlineImage).toMatchObject({
      uri: 'https://drive.example/up',
      location: { index: 1 },
    });
    expect(answer).toBe(
      'Successfully inserted image at index 1 with size 30x20pt. The copy is still there.'
    );
  });

  it('does the same through Apps Script, without opening the copy by link', async () => {
    vi.stubEnv('APPS_SCRIPT_DEPLOYMENT_ID', 'script');
    const answer = await call({ localImagePath: 'pic.png' });
    expect(vi.mocked(withTemporaryImage).mock.calls[0][2]).toEqual({ openByLink: false });
    expect(sent()[0].insertText.text).toBe('[mcp-img-up]');
    expect(run.mock.calls[0][0].requestBody.parameters).toEqual(['doc', 'up']);
    expect(answer).toContain('via Apps Script. The copy is still there.');
  });

  it('uploads nothing for an image that has an address', async () => {
    await call({ imageUrl: 'https://example.com/a.png' });
    expect(sent()[0].insertInlineImage.uri).toBe('https://example.com/a.png');
    expect(withTemporaryImage).not.toHaveBeenCalled();
  });
});
