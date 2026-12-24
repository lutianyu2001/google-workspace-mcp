// src/localAuth.ts
//
// Authorization from inside a running stdio server.
//
// The server is a child of its MCP host and has no terminal, so it cannot run the
// `auth` subcommand's prompt. When a tool call finds the server without a usable
// Google authorization (no saved token, or Google rejected the saved one), the
// call is answered with the consent URL instead. The user approves in a browser:
//
//   - on this machine, Google's redirect reaches the loopback callback server and
//     the authorization completes by itself;
//   - on another device, the browser ends on an http://localhost:<port>/?code=...
//     address that does not load there; the user pastes that address into the
//     conversation and the host passes it to the completeAuthorization tool.
//
// Either way the tool call is then made again. A login command
// (GOOGLE_MCP_LOGIN_COMMAND) may be configured to run when an authorization
// attempt starts, to bring the URL to the user some other way (a notification, a
// browser opened on the desktop) or to authorize by its own means.
//
// The URL is long, so when an attempt starts it is also sent to the clipboard of
// the terminal the host runs in (OSC 52, as the `auth` subcommand's c key does).

import { spawn } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { UserError } from 'fastmcp';
import type { FastMCP } from 'fastmcp';
import type { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { beginAuthorization, savedTokenModifiedAt, type PendingAuthorization } from './auth.js';
import { copyToClipboard, parseCallbackInput } from './authPrompt.js';
import { logger } from './logger.js';

/** How long a consent URL handed out in a tool result stays usable. */
const ATTEMPT_LIFETIME_MS = 15 * 60 * 1000;
const DEFAULT_LOGIN_WAIT_SECONDS = 60;
/** How much of the login command's output is kept for an error message. */
const LOGIN_OUTPUT_LIMIT = 2000;

// ---------------------------------------------------------------------------
// Whether an authorization is needed
// ---------------------------------------------------------------------------

/** Why the server needs a new authorization and since when; null while it has a usable one. */
let required: { reason: string; since: number } | null = null;

/** Records that the server cannot reach Google until the user authorizes it again. */
export function noteAuthorizationRequired(reason: string): void {
  if (!required) required = { reason, since: Date.now() };
}

/** Why an authorization is needed, or null. */
export function authorizationRequiredReason(): string | null {
  return required?.reason ?? null;
}

/** Whether Google's answer to a token refresh says the saved authorization is no longer valid. */
export function isRejectedGrant(error: unknown): boolean {
  const e = error as { response?: { data?: { error?: unknown } }; message?: unknown } | null;
  if (e?.response?.data?.error === 'invalid_grant') return true;
  return typeof e?.message === 'string' && e.message.includes('invalid_grant');
}

/**
 * Makes a client report when Google rejects its refresh token (revoked, expired
 * or replaced). Tools turn API errors into messages of their own, so the
 * rejection is caught here, where the refresh happens, and not read back out of
 * those messages.
 */
export function watchForRejectedGrant(client: OAuth2Client): void {
  const target = client as unknown as {
    refreshTokenNoCache: (...args: unknown[]) => Promise<unknown>;
  };
  const refresh = target.refreshTokenNoCache.bind(client);
  target.refreshTokenNoCache = async (...args: unknown[]) => {
    try {
      return await refresh(...args);
    } catch (error) {
      if (isRejectedGrant(error)) {
        noteAuthorizationRequired('Google no longer accepts the saved authorization');
      }
      throw error;
    }
  };
}

// ---------------------------------------------------------------------------
// The authorization attempt in progress
// ---------------------------------------------------------------------------

interface LoginCommandResult {
  status: number | null;
  output: string;
}

interface Attempt {
  pending: PendingAuthorization;
  /** Whether the URL was sent to the terminal's clipboard. */
  copied: boolean;
  /** Settles when the login command exits; absent when none is configured. */
  login?: Promise<LoginCommandResult>;
}

/**
 * Sends text to the clipboard of the terminal the MCP host runs in. The server's
 * own stdin and stdout carry the protocol, but it shares the host's controlling
 * terminal, and the escape sequence draws nothing there. Returns false when the
 * server has no terminal (a host without one, Windows); whether the terminal
 * honours the sequence cannot be known from here.
 */
export function copyToTerminalClipboard(text: string, terminalPath = '/dev/tty'): boolean {
  let fd: number;
  try {
    fd = openSync(terminalPath, 'w');
  } catch {
    return false;
  }
  try {
    copyToClipboard(text, {
      write: (chunk: string) => writeSync(fd, chunk) > 0,
    } as unknown as NodeJS.WritableStream);
    return true;
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
}

interface LocalAuthState {
  attempt: Attempt | null;
  /** Why the last attempt ended without an authorization, for the next message. */
  lastFailure: string | null;
  resetClient: () => void;
  copy: (text: string) => boolean;
}

const state: LocalAuthState = {
  attempt: null,
  lastFailure: null,
  resetClient: () => {},
  copy: copyToTerminalClipboard,
};

function authorized(): void {
  required = null;
  state.lastFailure = null;
  state.resetClient();
}

/** Reads GOOGLE_MCP_LOGIN_WAIT_SECONDS; a value that is not a number of seconds falls back to the default. */
export function loginWaitMs(raw: string | undefined = process.env.GOOGLE_MCP_LOGIN_WAIT_SECONDS) {
  const seconds = Number(raw);
  if (!raw?.trim() || !Number.isFinite(seconds) || seconds < 0) {
    return DEFAULT_LOGIN_WAIT_SECONDS * 1000;
  }
  return seconds * 1000;
}

/**
 * Runs the login command through the shell, with the attempt's URL in its
 * environment. Its stdin is closed and its output is kept for an error message;
 * stdout must not reach ours, which carries the MCP protocol.
 */
function runLoginCommand(command: string, pending: PendingAuthorization, reason: string) {
  return new Promise<LoginCommandResult>((resolve) => {
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-LOGIN_OUTPUT_LIMIT);
    };
    const child = spawn(command, {
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GOOGLE_MCP_AUTH_URL: pending.authorizeUrl,
        GOOGLE_MCP_AUTH_REDIRECT_URI: pending.redirectUri,
        GOOGLE_MCP_AUTH_REASON: reason,
      },
    });
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => resolve({ status: null, output: String(error.message || error) }));
    child.on('close', (status) => resolve({ status, output: output.trim() }));
  });
}

async function currentAttempt(reason: string): Promise<{ attempt: Attempt; started: boolean }> {
  if (state.attempt) return { attempt: state.attempt, started: false };

  const pending = await beginAuthorization(ATTEMPT_LIFETIME_MS);
  const attempt: Attempt = { pending, copied: state.copy(pending.authorizeUrl) };
  state.attempt = attempt;
  pending.done.then(
    () => {
      if (state.attempt === attempt) state.attempt = null;
      authorized();
    },
    (error: Error) => {
      if (state.attempt === attempt) state.attempt = null;
      state.lastFailure = error.message || String(error);
    }
  );

  const command = process.env.GOOGLE_MCP_LOGIN_COMMAND?.trim();
  if (command) {
    logger.info('Running the login command (GOOGLE_MCP_LOGIN_COMMAND).');
    attempt.login = runLoginCommand(command, pending, reason);
  }
  return { attempt, started: true };
}

/**
 * Takes over an authorization saved outside this server since the need for one
 * was noted (the `auth` subcommand in a terminal, the login command).
 */
async function adoptSavedAuthorization(): Promise<boolean> {
  if (!required) return true;
  const modifiedAt = await savedTokenModifiedAt();
  if (modifiedAt === null || modifiedAt < required.since) return false;
  state.attempt?.pending.cancel(new Error('An authorization was saved outside this attempt.'));
  state.attempt = null;
  authorized();
  return true;
}

function describeAttempt(reason: string, attempt: Attempt, notes: string[]): string {
  const { pending } = attempt;
  const minutes = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60_000));
  return [
    `Google authorization is required: ${reason}.`,
    ...notes,
    'Ask the user to open this URL in a browser, on any device, and approve access:',
    '',
    pending.authorizeUrl,
    '',
    ...(attempt.copied
      ? [
          'The URL was also sent to the clipboard of the terminal this conversation runs in: ' +
            'tell the user that it can be pasted into the browser, and that it is above when ' +
            'nothing arrived.',
          '',
        ]
      : []),
    `After approval the browser goes to an address that starts with ${pending.redirectUri}/. ` +
      'When the browser runs on the machine this server runs on, that completes the ' +
      'authorization. On another device that page does not load: ask the user to copy the ' +
      'full address from the address bar, and pass it to the completeAuthorization tool. ' +
      `Then make this tool call again. The URL can be used for ${minutes} more ` +
      `minute${minutes === 1 ? '' : 's'}.`,
  ].join('\n');
}

/**
 * Called for a tool call that cannot reach Google. Resolves with null once the
 * server is authorized again (the call can be made again), or with the message
 * that tells the host how the user authorizes.
 */
export async function requestAuthorization(): Promise<string | null> {
  if (await adoptSavedAuthorization()) return null;
  const reason = required!.reason;

  const notes: string[] = [];
  if (state.lastFailure) {
    notes.push(`The last attempt did not complete: ${state.lastFailure}`);
    state.lastFailure = null;
  }

  const { attempt, started } = await currentAttempt(reason);

  if (started && attempt.login) {
    // The command may complete the authorization itself (a browser on this
    // machine, a flow of its own), so give it a while before answering.
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<'waited'>((resolve) => {
      timer = setTimeout(() => resolve('waited'), loginWaitMs());
    });
    const result = await Promise.race([
      attempt.login,
      attempt.pending.done.then(
        () => 'done' as const,
        () => 'done' as const
      ),
      waited,
    ]);
    clearTimeout(timer);

    if (await adoptSavedAuthorization()) return null;
    if (typeof result === 'object' && result.status !== 0) {
      notes.push(
        `The login command failed (${result.status === null ? 'could not be started' : `exit status ${result.status}`})` +
          (result.output ? `: ${result.output}` : '.')
      );
    }
  }

  // The attempt may have ended while the login command ran.
  if (state.attempt !== attempt) return requestAuthorization();
  return describeAttempt(reason, attempt, notes);
}

// ---------------------------------------------------------------------------
// Wiring into the server
// ---------------------------------------------------------------------------

type AddToolArg = Parameters<FastMCP['addTool']>[0];

const wrappedServers = new WeakSet<FastMCP>();

/**
 * Wraps server.addTool() so that, in stdio mode with an OAuth client, a tool call
 * that cannot reach Google for want of an authorization is answered with how to
 * authorize, and is made again by itself when the authorization completes while
 * the call waits. Registers the completeAuthorization tool. Tool files are not
 * changed.
 */
export function wrapServerForLocalAuth(server: FastMCP, resetClient: () => void): void {
  if (wrappedServers.has(server)) return;
  wrappedServers.add(server);
  state.resetClient = resetClient;
  const previousAddTool = server.addTool.bind(server);

  (server as unknown as { addTool: (tool: AddToolArg) => void }).addTool = (
    toolDef: AddToolArg
  ) => {
    const originalExecute = toolDef.execute;
    previousAddTool({
      ...toolDef,
      execute: async (args: any, context: any) => {
        if (!required) {
          try {
            return await originalExecute(args, context);
          } catch (error) {
            if (!required) throw error;
          }
        }
        const message = await requestAuthorization();
        if (message) throw new UserError(message);
        return originalExecute(args, context);
      },
    });
  };

  previousAddTool({
    name: 'completeAuthorization',
    description:
      'Completes the Google authorization that another tool of this server asked for. Use it ' +
      'only after such a tool answered that authorization is required and the user approved ' +
      'access in a browser on another device: pass the full address the browser ended on ' +
      '(it starts with http://localhost and does not load there).',
    parameters: z.object({
      callbackUrl: z
        .string()
        .describe(
          'The full address from the browser after the user approved access, such as ' +
            'http://localhost:<port>/?state=...&code=...'
        ),
    }),
    execute: async (args: { callbackUrl: string }) => {
      if (await adoptSavedAuthorization()) {
        return 'This server is already authorized with Google. Make the tool call again.';
      }
      const attempt = state.attempt;
      if (!attempt) {
        const message = await requestAuthorization();
        if (!message) {
          return 'This server is already authorized with Google. Make the tool call again.';
        }
        throw new UserError(
          `That address belongs to an authorization attempt that is over.\n\n${message}`
        );
      }

      const parsed = parseCallbackInput(args.callbackUrl, attempt.pending.state);
      if ('invalid' in parsed) throw new UserError(parsed.invalid);
      if ('error' in parsed) {
        attempt.pending.cancel(new Error(`Authorization error: ${parsed.error}`));
        throw new UserError(
          `Google reported an error instead of an authorization: ${parsed.error}. ` +
            'Make the tool call again to get a new URL.'
        );
      }

      attempt.pending.submitCode(parsed.code);
      try {
        await attempt.pending.done;
      } catch (error: any) {
        throw new UserError(
          `The authorization could not be completed: ${error?.message || error} ` +
            'Make the tool call again to get a new URL.'
        );
      }
      return 'Authorization complete. Make the tool call again.';
    },
  } as AddToolArg);
}

/** Puts the module back into its initial state, for tests, which give their own clipboard. */
export function resetLocalAuthForTests(copy: (text: string) => boolean = () => false): void {
  state.copy = copy;
  state.attempt?.pending.cancel(new Error('reset'));
  state.attempt = null;
  state.lastFailure = null;
  required = null;
}
