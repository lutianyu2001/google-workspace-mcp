import { beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('../../clients.js', () => ({ getDriveClient: vi.fn() }));
vi.mock('../../auth.js', () => ({ savedEditor: vi.fn() }));

import { savedEditor } from '../../auth.js';
import { getDriveClient } from '../../clients.js';
import {
  ensureMarkdownFileName,
  isEditableMarkdownMime,
  register,
  truncateContent,
} from './markdownFiles.js';

describe('ensureMarkdownFileName', () => {
  it('adds .md when missing', () => {
    expect(ensureMarkdownFileName('notes')).toBe('notes.md');
  });

  it('keeps existing .md and .markdown (any case)', () => {
    expect(ensureMarkdownFileName('notes.md')).toBe('notes.md');
    expect(ensureMarkdownFileName('notes.MD')).toBe('notes.MD');
    expect(ensureMarkdownFileName('notes.markdown')).toBe('notes.markdown');
  });

  it('trims whitespace', () => {
    expect(ensureMarkdownFileName('  notes  ')).toBe('notes.md');
  });
});

describe('isEditableMarkdownMime', () => {
  it('accepts markdown and plain text', () => {
    expect(isEditableMarkdownMime('text/markdown')).toBe(true);
    expect(isEditableMarkdownMime('text/x-markdown')).toBe(true);
    expect(isEditableMarkdownMime('text/plain')).toBe(true);
    expect(isEditableMarkdownMime('text/csv')).toBe(true);
  });

  it('rejects workspace docs and binaries', () => {
    expect(isEditableMarkdownMime('application/vnd.google-apps.document')).toBe(false);
    expect(isEditableMarkdownMime('application/pdf')).toBe(false);
    expect(isEditableMarkdownMime('image/png')).toBe(false);
  });
});

describe('truncateContent', () => {
  it('returns content untouched when short', () => {
    expect(truncateContent('abc', 10)).toEqual({ content: 'abc', truncated: false });
  });

  it('cuts long content and flags it', () => {
    expect(truncateContent('abcdef', 4)).toEqual({ content: 'abcd', truncated: true });
  });
});

describe('createMarkdownFile', () => {
  const tools = new Map<string, any>();
  register({ addTool: (tool: any) => tools.set(tool.name, tool) } as any);
  const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const run = (args: object) => {
    const tool = tools.get('createMarkdownFile');
    return tool.execute(tool.parameters.parse(args), { log });
  };
  const textOf = async (request: any) => (await request.media.body.toArray()).join('');
  const file = { id: 'f', name: 'notes.md', mimeType: 'text/markdown', webViewLink: 'link' };
  const files = { create: vi.fn(), update: vi.fn() };

  beforeEach(() => {
    files.create.mockReset().mockResolvedValue({ data: file });
    files.update.mockReset().mockResolvedValue({ data: {} });
    vi.mocked(getDriveClient).mockResolvedValue({ files } as any);
    vi.mocked(savedEditor).mockReturnValue(null);
  });

  it('creates the file with its content when there is one account', async () => {
    const answer = await run({ title: 'notes', parentFolderId: 'folder', content: '# 你好' });
    expect(JSON.parse(answer)).toMatchObject({ id: 'f', url: 'link' });
    const [request] = files.create.mock.calls[0];
    expect(request.requestBody).toEqual({
      name: 'notes.md',
      mimeType: 'text/markdown',
      parents: ['folder'],
    });
    expect(await textOf(request)).toBe('# 你好');
    expect(files.update).not.toHaveBeenCalled();
  });

  it('writes the content in a change of its own when there is an editor account', async () => {
    vi.mocked(savedEditor).mockReturnValue({ email: 'editor@example.com', version: '1' });
    await run({ title: 'notes', content: '# 你好' });
    expect(files.create.mock.calls[0][0]).not.toHaveProperty('media');
    const [request] = files.update.mock.calls[0];
    expect(request.fileId).toBe('f');
    expect(await textOf(request)).toBe('# 你好');

    files.update.mockClear();
    await run({ title: 'empty' });
    expect(files.update).not.toHaveBeenCalled();
  });

  it('names the empty file that is left when its content cannot be written', async () => {
    vi.mocked(savedEditor).mockReturnValue({ email: 'editor@example.com', version: '1' });
    files.update.mockRejectedValue(new Error('quota'));
    const error = await run({ title: 'notes', content: 'x' }).catch((e: Error) => e);
    expect(error.message).toContain('(id: f, url: link)');
    expect(error.message).toContain('currently EMPTY');
    expect(error.message).toContain('quota');
  });
});
