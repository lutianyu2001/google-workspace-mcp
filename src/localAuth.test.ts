import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastMCP } from 'fastmcp';
import type { PendingAuthorization } from './auth.js';

// The attempts the code under test started, newest last.
const attempts: (PendingAuthorization & { submitted: string[] })[] = [];
let tokenModifiedAt: () => number | null = () => null;

vi.mock('./auth.js', () => ({
  beginAuthorization: vi.fn(async (timeoutMs: number) => {
    let resolve!: (client: any) => void;
    let reject!: (error: Error) => void;
    const done = new Promise<any>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    done.catch(() => {});
    const index = attempts.length + 1;
    const attempt = {
      authorizeUrl: `https://accounts.google.com/o/oauth2/v2/auth?attempt=${index}`,
      redirectUri: `http://localhost:${40000 + index}`,
      state: `state-${index}`,
      expiresAt: Date.now() + timeoutMs,
      done,
      submitted: [] as string[],
      submitCode(code: string) {
        attempt.submitted.push(code);
        if (code === 'bad-code') reject(new Error('invalid_grant: Bad Request'));
        else resolve({});
      },
      cancel: reject,
    };
    attempts.push(attempt);
    return attempt;
  }),
  savedTokenModifiedAt: vi.fn(async () => tokenModifiedAt()),
  savedEditor: () => null,
  mainAccountEmail: async () => 'me@example.com',
  describeAccounts: async () => 'One account is set up.',
  removeEditor: async () => false,
}));

const {
  copyToTerminalClipboard,
  isRejectedGrant,
  loginWaitMs,
  noteAuthorizationRequired,
  authorizationRequiredReason,
  resetLocalAuthForTests,
  watchForRejectedGrant,
  wrapServerForLocalAuth,
} = await import('./localAuth.js');

type Tool = { name: string; execute: (args: any, context: any) => Promise<any> };

/** A server that only keeps the tools added to it, wrapped as the real one would be. */
function serverWithTool(execute: Tool['execute']) {
  const tools = new Map<string, Tool>();
  const server = { addTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as FastMCP;
  const resetClient = vi.fn();
  wrapServerForLocalAuth(server, resetClient);
  server.addTool({ name: 'readSomething', execute } as any);
  return {
    call: (args: any = {}) => tools.get('readSomething')!.execute(args, {}),
    complete: (callbackUrl: string) =>
      tools.get('completeAuthorization')!.execute({ callbackUrl }, {}),
    resetClient,
  };
}

/** A tool that works only while the server is authorized, as the real ones do. */
function googleTool() {
  return vi.fn(async () => {
    if (authorizationRequiredReason()) throw new Error('Google client initialization failed.');
    return 'the document';
  });
}

const tempDirs: string[] = [];

/** Makes a directory that is removed after the test. */
function tempDir(purpose: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `gws-mcp-${purpose}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // Never the real terminal: a test run must not put its URLs on the clipboard.
  resetLocalAuthForTests();
  attempts.length = 0;
  tokenModifiedAt = () => null;
  delete process.env.GOOGLE_MCP_LOGIN_COMMAND;
  delete process.env.GOOGLE_MCP_LOGIN_WAIT_SECONDS;
});

afterEach(() => {
  resetLocalAuthForTests();
});

describe('a tool call on a server that is not authorized', () => {
  it('passes other errors through untouched', async () => {
    const { call } = serverWithTool(async () => {
      throw new Error('Doc not found');
    });
    await expect(call()).rejects.toThrow('Doc not found');
    expect(attempts).toHaveLength(0);
  });

  it('is answered with the consent URL and how to complete it', async () => {
    const tool = vi.fn(async () => {
      noteAuthorizationRequired('this server has no saved Google authorization');
      throw new Error('Google client initialization failed.');
    });
    const { call } = serverWithTool(tool);

    const error = await call().catch((e) => e);
    expect(error.message).toContain(
      'Google authorization is required: this server has no saved Google authorization.'
    );
    expect(error.message).toContain(attempts[0].authorizeUrl);
    expect(error.message).toContain('http://localhost:40001/');
    expect(error.message).toContain('completeAuthorization');
  });

  it('keeps one attempt for the calls that follow, without running the tool', async () => {
    const tool = googleTool();
    const { call } = serverWithTool(tool);
    noteAuthorizationRequired('Google no longer accepts the saved authorization');

    const first = await call().catch((e) => e);
    const second = await call().catch((e) => e);
    expect(attempts).toHaveLength(1);
    expect(second.message).toContain(attempts[0].authorizeUrl);
    expect(first.message).toContain('Google no longer accepts the saved authorization');
    expect(tool).not.toHaveBeenCalled();
  });

  it('runs the tool again once the loopback callback completed the attempt', async () => {
    const tool = googleTool();
    const { call, resetClient } = serverWithTool(tool);
    noteAuthorizationRequired('this server has no saved Google authorization');
    await call().catch(() => {});

    attempts[0].submitCode('code-from-loopback');
    await attempts[0].done;
    await Promise.resolve();

    expect(resetClient).toHaveBeenCalledTimes(1);
    await expect(call()).resolves.toBe('the document');
  });

  it('starts a new attempt after one failed, and says why the last one failed', async () => {
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('this server has no saved Google authorization');
    await call().catch(() => {});

    attempts[0].cancel(new Error('No authorization arrived within 15 minutes.'));
    await attempts[0].done.catch(() => {});
    await Promise.resolve();

    const error = await call().catch((e) => e);
    expect(attempts).toHaveLength(2);
    expect(error.message).toContain(
      'The last attempt did not complete: No authorization arrived within 15 minutes.'
    );
    expect(error.message).toContain(attempts[1].authorizeUrl);
  });

  it('takes over an authorization saved outside the server', async () => {
    const tool = googleTool();
    const { call, resetClient } = serverWithTool(tool);
    noteAuthorizationRequired('this server has no saved Google authorization');
    await call().catch(() => {});

    tokenModifiedAt = () => Date.now() + 1000;
    await expect(call()).resolves.toBe('the document');
    expect(resetClient).toHaveBeenCalledTimes(1);
  });
});

describe('the clipboard', () => {
  it('gets the URL once when an attempt starts, and the answer says so', async () => {
    const copy = vi.fn(() => true);
    resetLocalAuthForTests(copy);
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    const first = await call().catch((e) => e);
    await call().catch(() => {});
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith(attempts[0].authorizeUrl);
    expect(first.message).toContain('also sent to the clipboard');
  });

  it('is not mentioned when the server has no terminal', async () => {
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    const error = await call().catch((e) => e);
    expect(error.message).not.toContain('clipboard');
  });

  it('is reached with an OSC 52 sequence written to the terminal', () => {
    const dir = tempDir('tty');
    const terminal = path.join(dir, 'tty');
    const tmux = process.env.TMUX;
    delete process.env.TMUX;
    try {
      expect(copyToTerminalClipboard('https://example.com/a?b=c', terminal)).toBe(true);
    } finally {
      if (tmux !== undefined) process.env.TMUX = tmux;
    }
    const written = readFileSync(terminal, 'utf8');
    const encoded = Buffer.from('https://example.com/a?b=c').toString('base64');
    expect(written).toBe(`\x1b]52;c;${encoded}\x07`);
  });

  it('reports a server without a terminal', () => {
    expect(copyToTerminalClipboard('text', '/nonexistent-directory/tty')).toBe(false);
  });
});

describe('completeAuthorization', () => {
  async function pendingServer() {
    const made = serverWithTool(googleTool());
    noteAuthorizationRequired('this server has no saved Google authorization');
    await made.call().catch(() => {});
    return made;
  }

  it('completes the attempt from the pasted callback address', async () => {
    const { call, complete, resetClient } = await pendingServer();

    const answer = await complete('http://localhost:40001/?state=state-1&code=the-code&scope=x');
    expect(answer).toContain('Authorization complete');
    expect(attempts[0].submitted).toEqual(['the-code']);
    expect(resetClient).toHaveBeenCalledTimes(1);
    await expect(call()).resolves.toBe('the document');
  });

  it('refuses an address of another attempt and keeps the attempt open', async () => {
    const { complete } = await pendingServer();

    await expect(complete('http://localhost:40001/?state=other&code=the-code')).rejects.toThrow(
      'belongs to another authorization attempt'
    );
    expect(attempts[0].submitted).toEqual([]);
    await expect(
      complete('http://localhost:40001/?state=state-1&code=the-code')
    ).resolves.toContain('Authorization complete');
  });

  it('refuses the authorization URL pasted in place of the callback address', async () => {
    const { complete } = await pendingServer();
    await expect(complete(attempts[0].authorizeUrl)).rejects.toThrow('has no "code" parameter');
  });

  it('reports the error Google put into the address', async () => {
    const { complete } = await pendingServer();
    await expect(
      complete('http://localhost:40001/?state=state-1&error=access_denied')
    ).rejects.toThrow('access_denied');
  });

  it('reports a code Google does not accept', async () => {
    const { complete } = await pendingServer();
    await expect(complete('http://localhost:40001/?state=state-1&code=bad-code')).rejects.toThrow(
      'The authorization could not be completed: invalid_grant'
    );
  });

  it('says so when nothing is pending', async () => {
    const { complete } = serverWithTool(googleTool());
    await expect(complete('http://localhost:40001/?state=s&code=c')).resolves.toContain(
      'already authorized'
    );
  });

  it('hands out a new URL for an address of an attempt that is over', async () => {
    const { complete } = await pendingServer();
    attempts[0].cancel(new Error('No authorization arrived within 15 minutes.'));
    await attempts[0].done.catch(() => {});
    await Promise.resolve();

    const error = await complete('http://localhost:40001/?state=state-1&code=c').catch((e) => e);
    expect(error.message).toContain('an authorization attempt that is over');
    expect(error.message).toContain(attempts[1].authorizeUrl);
  });
});

describe('the login command', () => {
  it('gets the URL in its environment, and its failure is reported with its output', async () => {
    const dir = tempDir('login');
    const seen = path.join(dir, 'seen');
    process.env.GOOGLE_MCP_LOGIN_COMMAND =
      `printf '%s %s %s' "$GOOGLE_MCP_AUTH_URL" "$GOOGLE_MCP_AUTH_REDIRECT_URI" ` +
      `"$GOOGLE_MCP_AUTH_REASON" > '${seen}'; echo no display >&2; exit 3`;
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    const error = await call().catch((e) => e);
    expect(readFileSync(seen, 'utf8')).toBe(
      `${attempts[0].authorizeUrl} http://localhost:40001 expired`
    );
    expect(error.message).toContain('The login command failed (exit status 3): no display');
    expect(error.message).toContain(attempts[0].authorizeUrl);
  });

  it('runs once for an attempt, not once for each call', async () => {
    const dir = tempDir('login');
    const runs = path.join(dir, 'runs');
    process.env.GOOGLE_MCP_LOGIN_COMMAND = `echo run >> '${runs}'`;
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    await call().catch(() => {});
    await call().catch(() => {});
    expect(readFileSync(runs, 'utf8')).toBe('run\n');
  });

  it('lets the call go through when the command saved an authorization itself', async () => {
    const dir = tempDir('login');
    const token = path.join(dir, 'token.json');
    process.env.GOOGLE_MCP_LOGIN_COMMAND = `sleep 0.2; echo '{}' > '${token}'`;
    tokenModifiedAt = () => {
      try {
        return statSync(token).mtimeMs;
      } catch {
        return null;
      }
    };
    const { call, resetClient } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    await expect(call()).resolves.toBe('the document');
    expect(resetClient).toHaveBeenCalledTimes(1);
  });

  it('is not waited for longer than GOOGLE_MCP_LOGIN_WAIT_SECONDS', async () => {
    process.env.GOOGLE_MCP_LOGIN_COMMAND = 'sleep 5';
    process.env.GOOGLE_MCP_LOGIN_WAIT_SECONDS = '0.1';
    const { call } = serverWithTool(googleTool());
    noteAuthorizationRequired('expired');

    const before = Date.now();
    const error = await call().catch((e) => e);
    expect(Date.now() - before).toBeLessThan(3000);
    expect(error.message).toContain(attempts[0].authorizeUrl);
    expect(error.message).not.toContain('login command failed');
  });

  it('reads the wait, falling back to 60 seconds', () => {
    expect(loginWaitMs(undefined)).toBe(60_000);
    expect(loginWaitMs('')).toBe(60_000);
    expect(loginWaitMs('soon')).toBe(60_000);
    expect(loginWaitMs('-1')).toBe(60_000);
    expect(loginWaitMs('0')).toBe(0);
    expect(loginWaitMs('90')).toBe(90_000);
  });
});

describe('a refresh token Google rejects', () => {
  it('is recognized in the token endpoint answer and in the message', () => {
    expect(isRejectedGrant({ response: { data: { error: 'invalid_grant' } } })).toBe(true);
    expect(isRejectedGrant(new Error('invalid_grant: Token has been expired or revoked.'))).toBe(
      true
    );
    expect(isRejectedGrant({ response: { data: { error: 'invalid_client' } } })).toBe(false);
    expect(isRejectedGrant(new Error('socket hang up'))).toBe(false);
    expect(isRejectedGrant(null)).toBe(false);
  });

  it('marks the server as needing authorization, and still throws', async () => {
    const rejection = Object.assign(new Error('invalid_grant'), {
      response: { data: { error: 'invalid_grant' } },
    });
    const client = {
      refreshTokenNoCache: vi.fn(async () => {
        throw rejection;
      }),
    };
    watchForRejectedGrant(client as any);

    await expect(client.refreshTokenNoCache()).rejects.toBe(rejection);
    expect(authorizationRequiredReason()).toBe('Google no longer accepts the saved authorization');
  });

  it('leaves other refresh failures alone', async () => {
    const client = {
      refreshTokenNoCache: vi.fn(async () => {
        throw new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com');
      }),
    };
    watchForRejectedGrant(client as any);

    await expect(client.refreshTokenNoCache()).rejects.toThrow('ENOTFOUND');
    expect(authorizationRequiredReason()).toBeNull();
  });

  it('passes a successful refresh through', async () => {
    const client = { refreshTokenNoCache: vi.fn(async () => ({ tokens: { access_token: 'a' } })) };
    watchForRejectedGrant(client as any);
    await expect(client.refreshTokenNoCache()).resolves.toEqual({ tokens: { access_token: 'a' } });
  });
});
