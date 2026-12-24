import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastMCP } from 'fastmcp';

const batchUpdate = vi.fn();
vi.mock('../../../clients.js', () => ({
  getDocsClient: async () => ({ documents: { batchUpdate } }),
}));

const { register } = await import('./addComment.js');

let tool: any;
register({ addTool: (added: any) => (tool = added) } as unknown as FastMCP);
const log = { info() {}, error() {}, warn() {}, debug() {} };
const add = (args: object) =>
  tool.execute(
    { documentId: 'doc', startIndex: 3, endIndex: 7, content: 'why?', ...args },
    { log }
  );

const saved = {
  data: {
    commentUpdateState: 'ALL_SAVED',
    replies: [{ insertComment: { commentThread: { commentId: 'c1' } } }],
  },
};

beforeEach(() => {
  batchUpdate.mockReset();
  batchUpdate.mockResolvedValue(saved);
});

describe('addComment', () => {
  it('anchors the comment to the range as the Docs editor does', async () => {
    expect(await add({})).toContain('Comment ID: c1');
    expect(batchUpdate).toHaveBeenCalledWith({
      documentId: 'doc',
      requestBody: {
        requests: [{ insertComment: { content: 'why?', range: { startIndex: 3, endIndex: 7 } } }],
      },
    });
  });

  it('takes a range in another tab', async () => {
    await add({ tabId: 't.1' });
    const [{ insertComment }] = batchUpdate.mock.calls[0][0].requestBody.requests;
    expect(insertComment.range).toEqual({ startIndex: 3, endIndex: 7, tabId: 't.1' });
  });

  it('counts the length in bytes, and says what to do with a longer comment', async () => {
    await expect(add({ content: '\u5b57'.repeat(682) })).resolves.toContain('c1');
    await expect(add({ content: '\u5b57'.repeat(683) })).rejects.toThrow(
      /2049 bytes.*replyToComment/
    );
    expect(batchUpdate).toHaveBeenCalledTimes(1);
  });

  it('does not report a comment that Google did not save', async () => {
    batchUpdate.mockResolvedValue({
      data: { commentUpdateState: 'ALL_FAILED_UNKNOWN_REASON', replies: [{}] },
    });
    await expect(add({})).rejects.toThrow('did not save the comment');
  });
});
