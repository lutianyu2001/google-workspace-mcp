// Authorization from inside the running stdio server, tested on the built server
// as an MCP host meets it: a tool call on a server without a saved authorization
// is answered with the consent URL, and completeAuthorization takes the pasted
// callback address. Nothing here reaches Google.

import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, '..', 'dist', 'index.js');

let child: ChildProcessWithoutNullStreams | undefined;
const tempDirs: string[] = [];

/** Makes a directory that is removed after the test. */
function tempDir(purpose: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `gws-mcp-${purpose}-`));
  tempDirs.push(dir);
  return dir;
}

/** Starts the built server with an OAuth client but no saved authorization, and initializes it. */
async function startServer(env: Record<string, string> = {}, home = tempDir('home')) {
  const started = spawn(process.execPath, [entry], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      SERVICE_ACCOUNT_PATH: '',
      MCP_TRANSPORT: '',
      GOOGLE_MCP_LOGIN_COMMAND: '',
      GOOGLE_MCP_PROFILE: '',
      LOG_LEVEL: 'error',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    // A session of its own, so without a terminal: the server must not put the
    // tests' URLs on the clipboard of whoever runs them.
    detached: true,
  });
  child = started;

  const waiting = new Map<number, (message: any) => void>();
  let buffer = '';
  started.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });

  let nextId = 1;
  const request = (method: string, params: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`No answer to ${method}`)), 20_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      started.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'local-auth-test', version: '1.0.0' },
  });
  started.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
  );

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const answer = await request('tools/call', { name, arguments: args });
    const text = (answer.result?.content ?? []).map((part: any) => part.text ?? '').join('\n');
    return { isError: Boolean(answer.result?.isError), text };
  };
  return { request, callTool };
}

afterEach(async () => {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  child = undefined;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!existsSync(entry))('authorization from inside the stdio server', () => {
  it('lists completeAuthorization among the tools', async () => {
    const { request } = await startServer();
    const answer = await request('tools/list', {});
    const names = answer.result.tools.map((tool: any) => tool.name);
    expect(names).toContain('completeAuthorization');
  }, 30_000);

  it('refuses a cursor it never gave out', async () => {
    const { request } = await startServer();
    const answer = await request('tools/list', { cursor: 'no-such-page' });
    expect(answer.error?.code).toBe(-32602);
  });

  it('answers a tool call with the consent URL, the same one each time', async () => {
    const { callTool } = await startServer();

    const first = await callTool('listDocuments', {});
    expect(first.isError).toBe(true);
    expect(first.text).toContain('Google authorization is required');
    const url = first.text.match(/https:\/\/accounts\.google\.com\/\S+/)?.[0];
    expect(url).toBeTruthy();
    const consent = new URL(url!);
    expect(consent.searchParams.get('client_id')).toBe('test-client-id');
    expect(consent.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/);
    expect(consent.searchParams.get('access_type')).toBe('offline');

    const second = await callTool('readSpreadsheet', { spreadsheetId: 'x', range: 'A1' });
    expect(second.isError).toBe(true);
    expect(second.text).toContain(url!);
  }, 30_000);

  it('checks a pasted callback address against the attempt', async () => {
    const { callTool } = await startServer();
    const asked = await callTool('listDocuments', {});
    const consent = new URL(asked.text.match(/https:\/\/accounts\.google\.com\/\S+/)![0]);
    const redirect = consent.searchParams.get('redirect_uri')!;

    const other = await callTool('completeAuthorization', {
      callbackUrl: `${redirect}/?state=not-this-attempt&code=4/abc`,
    });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('belongs to another authorization attempt');

    const denied = await callTool('completeAuthorization', {
      callbackUrl: `${redirect}/?state=${consent.searchParams.get('state')}&error=access_denied`,
    });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('access_denied');

    // The denied attempt is over: the next call starts another one.
    const again = await callTool('listDocuments', {});
    const next = new URL(again.text.match(/https:\/\/accounts\.google\.com\/\S+/)![0]);
    expect(next.searchParams.get('state')).not.toBe(consent.searchParams.get('state'));
    expect(again.text).toContain(
      'The last attempt did not complete: Authorization error: access_denied'
    );
  }, 30_000);

  it('runs the login command with the URL when an attempt starts', async () => {
    const seen = path.join(tempDir('login'), 'url');
    const { callTool } = await startServer({
      GOOGLE_MCP_LOGIN_COMMAND: `printf %s "$GOOGLE_MCP_AUTH_URL" > '${seen}'`,
    });

    const asked = await callTool('listDocuments', {});
    expect(asked.isError).toBe(true);
    const url = asked.text.match(/https:\/\/accounts\.google\.com\/\S+/)![0];
    expect(readFileSync(seen, 'utf8')).toBe(url);
  }, 30_000);

  it('adds an editor account when asked, and removes it with the auth command', async () => {
    const home = tempDir('home');
    const config = path.join(home, '.config', 'google-docs-mcp');
    const save = (file: string, email: string) =>
      writeFileSync(path.join(config, file), JSON.stringify({ refresh_token: 'made-up', email }));
    mkdirSync(config, { recursive: true });
    save('token.json', 'me@example.com');
    const { callTool } = await startServer({}, home);

    const asked = await callTool('manageEditorAccount', { action: 'add' });
    expect(asked.isError).toBe(false);
    expect(asked.text).toContain('not as their own (me@example.com)');
    expect(asked.text).toMatch(/https:\/\/accounts\.google\.com\/\S+/);

    save('editor-token.json', 'ai@example.com');
    const two = await callTool('manageEditorAccount', { action: 'status' });
    expect(two.text).toContain('me@example.com reads, ai@example.com makes the changes');

    const removal = spawnSync(process.execPath, [entry, 'auth', 'editor', '--remove'], {
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        GOOGLE_MCP_PROFILE: '',
        LOG_LEVEL: 'info',
      },
      input: '',
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(removal.status).toBe(0);
    expect(removal.stderr).toContain('me@example.com reads and makes the changes');
    const one = await callTool('manageEditorAccount', { action: 'status' });
    expect(one.text).toContain('One account is set up');
  }, 30_000);
});
