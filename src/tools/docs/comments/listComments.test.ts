import { expect, it, vi } from 'vitest';
import type { FastMCP } from 'fastmcp';

const list = vi.fn();
vi.mock('../../../clients.js', () => ({ getAuthClient: async () => ({}) }));
vi.mock('googleapis', () => ({ google: { drive: () => ({ comments: { list } }) } }));

const { register } = await import('./listComments.js');

it('lists the comments of every page with their reply counts', async () => {
  list.mockImplementation(async ({ pageToken }) => ({
    data: pageToken
      ? { comments: [{ id: 'c2', content: 'two', modifiedTime: '2026-01-02T00:00:00Z' }] }
      : {
          comments: [{ id: 'c1', content: 'one', replies: [{ id: 'r1' }, { id: 'r2' }] }],
          nextPageToken: 'next',
        },
  }));
  let tool: any;
  register({ addTool: (added: any) => (tool = added) } as unknown as FastMCP);

  const answer = await tool.execute({ documentId: 'doc' }, { log: { info() {}, error() {} } });

  expect(JSON.parse(answer).comments).toMatchObject([
    { id: 'c1', replyCount: 2 },
    { id: 'c2', replyCount: 0, modifiedTime: '2026-01-02T00:00:00Z' },
  ]);
  // Drive leaves out of the answer whatever is not asked for.
  expect(list.mock.calls[0][0].fields).toMatch(/nextPageToken.*modifiedTime.*replies/);
});
