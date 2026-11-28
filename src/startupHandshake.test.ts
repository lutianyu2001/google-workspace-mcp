// Regression test for the MCP spec-conformance reports in issues #157 and #158.
//
// Bug: src/index.ts authorized Google *before* server.start(), so a host could
// never complete the MCP `initialize` handshake when credentials were
// unavailable. Missing credentials threw and the startup catch called
// process.exit(1); a missing saved token sent authorize() into the interactive
// browser flow, which blocks on a local callback server. Conformance tooling
// reported "server exited" for version negotiation, official-SDK interop and
// three other requirements.
//
// Once it has some credentials, the server must always answer `initialize`;
// authorization failures belong to the individual tool calls that need Google
// (getDocsClient() and friends already raise a UserError when the client cannot
// be built). A server with no credentials at all, or with the placeholder client
// from the docs, exits at startup with a message saying what to set, since every
// tool call would fail.
//
// These tests spawn the built server with an empty HOME and no credentials.json.

import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(here, '..', 'dist', 'index.js');
// The server looks for credentials.json next to dist/, not in its cwd.
const repoCredentials = path.resolve(here, '..', 'credentials.json');

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'conformance-regression', version: '1.0.0' },
  },
};

type StartupOutcome =
  | { kind: 'response'; message: any; stderr: string }
  | { kind: 'exit'; code: number | null; stderr: string };

/**
 * Spawns the built server with an empty HOME and cwd (so no saved token and no
 * credentials.json), sends `initialize`, and reports whichever comes first: the
 * response or the process exiting.
 */
function startServer(credentialEnv: Record<string, string>, timeoutMs = 20_000) {
  const emptyHome = mkdtempSync(path.join(tmpdir(), 'gdocs-mcp-home-'));
  const emptyCwd = mkdtempSync(path.join(tmpdir(), 'gdocs-mcp-cwd-'));

  return new Promise<StartupOutcome>((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      cwd: emptyCwd,
      env: {
        ...process.env,
        HOME: emptyHome,
        USERPROFILE: emptyHome,
        XDG_CONFIG_HOME: path.join(emptyHome, '.config'),
        // Make sure no ambient configuration authorizes the server for us.
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
        SERVICE_ACCOUNT_PATH: '',
        MCP_TRANSPORT: '',
        // vitest.config.ts silences logging; these tests read the server's stderr.
        LOG_LEVEL: 'error',
        ...credentialEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      fn();
    };
    const timer = setTimeout(
      () => done(() => reject(new Error(`Timed out waiting for the server. stderr:\n${stderr}`))),
      timeoutMs
    );

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (message.id === 1) return done(() => resolve({ kind: 'response', message, stderr }));
        } catch {
          // Partial line; wait for more output.
        }
      }
    });

    // 'close', not 'exit': it fires after stderr has been read to the end.
    child.on('close', (code) => done(() => resolve({ kind: 'exit', code, stderr })));
    child.on('error', (error) => done(() => reject(error)));

    // The server may already have exited; that is reported through 'exit'.
    child.stdin.on('error', () => {});
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

describe.skipIf(!existsSync(entry))('MCP startup and Google credentials', () => {
  it('completes initialize when credentials exist but are not authorized yet (issues #157, #158)', async () => {
    // No saved token: authorize() would enter the interactive browser flow,
    // which must not block the handshake.
    const outcome = await startServer({
      GOOGLE_CLIENT_ID: 'test-client-id',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
    });

    expect(outcome.kind).toBe('response');
    if (outcome.kind !== 'response') return;
    expect(outcome.message.error).toBeUndefined();
    expect(outcome.message.result.protocolVersion).toBeTruthy();
    expect(outcome.message.result.serverInfo?.name).toBeTruthy();
  }, 30_000);

  it.skipIf(existsSync(repoCredentials))(
    'exits with a message saying what to set when there are no credentials at all',
    async () => {
      const outcome = await startServer({});

      expect(outcome.kind).toBe('exit');
      if (outcome.kind !== 'exit') return;
      expect(outcome.code).toBe(1);
      expect(outcome.stderr).toContain('No OAuth credentials found');
      expect(outcome.stderr).toContain('GOOGLE_CLIENT_ID');
    },
    30_000
  );

  it('exits when the OAuth client is still the placeholder from the docs', async () => {
    const outcome = await startServer({
      GOOGLE_CLIENT_ID: 'your-client-id',
      GOOGLE_CLIENT_SECRET: 'your-client-secret',
    });

    expect(outcome.kind).toBe('exit');
    if (outcome.kind !== 'exit') return;
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain('GOOGLE_CLIENT_ID="your-client-id"');
    expect(outcome.stderr).toContain('GOOGLE_CLIENT_SECRET="your-client-secret"');
  }, 30_000);
});
