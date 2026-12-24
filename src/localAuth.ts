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

import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { UserError } from 'fastmcp';
import type { FastMCP } from 'fastmcp';
import type { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import {
  beginAuthorization,
  describeAccounts,
  mainAccountEmail,
  removeEditor,
  savedEditor,
  savedTokenModifiedAt,
  type AccountName,
  type PendingAuthorization,
} from './auth.js';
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

interface AccountState {
  /** Why the account needs a new authorization and since when; null while it has a usable one. */
  required: { reason: string; since: number } | null;
  attempt: Attempt | null;
  /** Why the last attempt ended without an authorization, for the next message. */
  lastFailure: string | null;
}

const accounts: Record<AccountName, AccountState> = {
  main: { required: null, attempt: null, lastFailure: null },
  editor: { required: null, attempt: null, lastFailure: null },
};

/** Records that the server cannot act as an account until the user authorizes it again. */
export function noteAuthorizationRequired(reason: string, account: AccountName = 'main'): void {
  const state = accounts[account];
  if (!state.required) state.required = { reason, since: Date.now() };
}

/** Why an authorization is needed, or null. */
export function authorizationRequiredReason(account: AccountName = 'main'): string | null {
  return accounts[account].required?.reason ?? null;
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
export function watchForRejectedGrant(client: OAuth2Client, account: AccountName = 'main'): void {
  const target = client as unknown as {
    refreshTokenNoCache: (...args: unknown[]) => Promise<unknown>;
  };
  const refresh = target.refreshTokenNoCache.bind(client);
  target.refreshTokenNoCache = async (...args: unknown[]) => {
    try {
      return await refresh(...args);
    } catch (error) {
      if (isRejectedGrant(error)) {
        noteAuthorizationRequired('Google no longer accepts the saved authorization', account);
      }
      throw error;
    }
  };
}

// ---------------------------------------------------------------------------
// What a tool call has to tell besides its result
// ---------------------------------------------------------------------------

interface ToolCall {
  notes: string[];
  /** Set when a request of the call needed the editor account and it is not authorized. */
  editorMissing: boolean;
}

const toolCall = new AsyncLocalStorage<ToolCall>();

/** Adds a sentence to the answer of the tool call in progress. */
export function addCallNote(note: string): void {
  const call = toolCall.getStore();
  if (call && !call.notes.includes(note)) call.notes.push(note);
}

/** Marks the tool call in progress as one that cannot go on without the editor account. */
export function noteEditorMissing(): void {
  const call = toolCall.getStore();
  if (call) call.editorMissing = true;
}

/** Appends the notes to a tool's result, as a content part of their own. */
function withNotes(result: any, notes: string[]): any {
  if (notes.length === 0) return result;
  const note = { type: 'text' as const, text: notes.join('\n') };
  if (Array.isArray(result?.content)) return { ...result, content: [...result.content, note] };
  if (typeof result === 'string') return { content: [{ type: 'text', text: result }, note] };
  return { content: result ? [result, note] : [note] };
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
  /** What the host does once the user has approved. */
  next: string;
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

const hooks: { resetClient: () => void; copy: (text: string) => boolean } = {
  resetClient: () => {},
  copy: copyToTerminalClipboard,
};

function authorized(account: AccountName): void {
  accounts[account].required = null;
  accounts[account].lastFailure = null;
  // The editor account's client follows its saved authorization by itself.
  if (account === 'main') hooks.resetClient();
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

async function currentAttempt(
  account: AccountName,
  reason: string,
  next: string
): Promise<{ attempt: Attempt; started: boolean }> {
  const state = accounts[account];
  if (state.attempt) return { attempt: state.attempt, started: false };

  const pending = await beginAuthorization(ATTEMPT_LIFETIME_MS, account);
  const attempt: Attempt = { pending, copied: hooks.copy(pending.authorizeUrl), next };
  state.attempt = attempt;
  pending.done.then(
    () => {
      if (state.attempt === attempt) state.attempt = null;
      authorized(account);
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
async function adoptSavedAuthorization(account: AccountName): Promise<boolean> {
  const state = accounts[account];
  if (!state.required) return true;
  const modifiedAt = await savedTokenModifiedAt(account);
  if (modifiedAt === null || modifiedAt < state.required.since) return false;
  state.attempt?.pending.cancel(new Error('An authorization was saved outside this attempt.'));
  state.attempt = null;
  authorized(account);
  return true;
}

/** Which account has to approve, said only when there are two or a second is being added. */
async function describeAccount(account: AccountName): Promise<string[]> {
  const editor = savedEditor()?.email;
  if (account === 'main') {
    return editor
      ? [`This is for the user's own account: the user must not approve as ${editor}.`]
      : [];
  }
  const main = await mainAccountEmail().catch(() => null);
  return [
    'This is for the editor account, which makes the changes: the user has to approve as ' +
      (editor ?? 'the Google account that is to make them') +
      `, not as their own${main ? ` (${main})` : ''}.`,
  ];
}

async function describeAttempt(
  account: AccountName,
  reason: string,
  attempt: Attempt,
  notes: string[]
): Promise<string> {
  const { pending } = attempt;
  const minutes = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60_000));
  return [
    `Google authorization is required: ${reason}.`,
    ...(await describeAccount(account)),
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
      `${attempt.next} The URL can be used for ${minutes} more ` +
      `minute${minutes === 1 ? '' : 's'}.`,
  ].join('\n');
}

/**
 * Called for a tool call that cannot reach Google. Resolves with null once the
 * server is authorized again (the call can be made again), or with the message
 * that tells the host how the user authorizes.
 */
export async function requestAuthorization(
  account: AccountName = 'main',
  next = 'Then make this tool call again.'
): Promise<string | null> {
  if (await adoptSavedAuthorization(account)) return null;
  const state = accounts[account];
  const reason = state.required!.reason;

  const notes: string[] = [];
  if (state.lastFailure) {
    notes.push(`The last attempt did not complete: ${state.lastFailure}`);
    state.lastFailure = null;
  }

  const { attempt, started } = await currentAttempt(account, reason, next);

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

    if (await adoptSavedAuthorization(account)) return null;
    if (typeof result === 'object' && result.status !== 0) {
      notes.push(
        `The login command failed (${result.status === null ? 'could not be started' : `exit status ${result.status}`})` +
          (result.output ? `: ${result.output}` : '.')
      );
    }
  }

  // The attempt may have ended while the login command ran.
  if (state.attempt !== attempt) return requestAuthorization(account, next);
  return describeAttempt(account, reason, attempt, notes);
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
 * the call waits. Registers the completeAuthorization and manageEditorAccount
 * tools. Tool files are not changed.
 */
export function wrapServerForLocalAuth(server: FastMCP, resetClient: () => void): void {
  if (wrappedServers.has(server)) return;
  wrappedServers.add(server);
  hooks.resetClient = resetClient;
  const previousAddTool = server.addTool.bind(server);

  (server as unknown as { addTool: (tool: AddToolArg) => void }).addTool = (
    toolDef: AddToolArg
  ) => {
    const originalExecute = toolDef.execute;
    previousAddTool({
      ...toolDef,
      execute: async (args: any, context: any) => {
        for (let round = 1; ; round++) {
          if (accounts.main.required) {
            const message = await requestAuthorization('main');
            if (message) throw new UserError(message);
          }

          const call: ToolCall = { notes: [], editorMissing: false };
          let result: any;
          let failure: { error: any } | null = null;
          try {
            result = await toolCall.run(call, () => originalExecute(args, context));
          } catch (error) {
            failure = { error };
          }

          // Nothing was changed when the editor account is missing (a change is sent only
          // once it is there), so the whole call can be made again.
          const missing: AccountName | null = call.editorMissing
            ? 'editor'
            : failure && accounts.main.required
              ? 'main'
              : null;
          if (missing && round < 3) {
            const message = await requestAuthorization(missing);
            if (message) throw new UserError(message);
            continue;
          }

          if (!failure) return withNotes(result, call.notes);
          if (call.notes.length === 0) throw failure.error;
          throw new UserError(
            [failure.error?.message || String(failure.error), ...call.notes].join('\n')
          );
        }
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
      const missing: AccountName[] = [];
      for (const account of ['main', 'editor'] as const) {
        if (!(await adoptSavedAuthorization(account))) missing.push(account);
      }
      const attempts = missing.flatMap((account) => accounts[account].attempt ?? []);
      // With an attempt open for each account, the address says which one it belongs to.
      const attempt =
        attempts.find((open) => args.callbackUrl.includes(open.pending.state)) ?? attempts[0];
      if (!attempt) {
        const message = missing.length > 0 ? await requestAuthorization(missing[0]) : null;
        if (!message) {
          return `This server is already authorized with Google. ${await describeAccounts()}`;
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
      return (
        `Authorization complete. ${await describeAccounts()} ` +
        'If another tool call asked for it, make that call again.'
      );
    },
  } as AddToolArg);

  previousAddTool({
    name: 'manageEditorAccount',
    description:
      'Adds or removes the optional second Google account that makes all changes, so that ' +
      "version history tells them from the user's own, or says which accounts are set up. Use " +
      'it only when the user asks for it.',
    parameters: z.object({
      action: z
        .enum(['add', 'remove', 'status'])
        .describe(
          '"add" starts the authorization of the second account, or of another one in its ' +
            'place; "remove" goes back to one account; "status" says which are set up.'
        ),
    }),
    execute: async ({ action }: { action: 'add' | 'remove' | 'status' }) => {
      if (action === 'status') return describeAccounts();

      if (action === 'remove') {
        const removed = await removeEditor();
        const { editor } = accounts;
        editor.attempt?.pending.cancel(new Error('The editor account was removed.'));
        accounts.editor = { required: null, attempt: null, lastFailure: null };
        return (
          (removed
            ? 'The editor account was removed from this machine. Files and calendars shared ' +
              'with it stay shared. '
            : 'There was no editor account. ') + (await describeAccounts())
        );
      }

      if (accounts.main.required) {
        const message = await requestAuthorization('main');
        if (message) throw new UserError(message);
      }
      noteAuthorizationRequired('the editor account is to be added', 'editor');
      let message: string | null;
      try {
        message = await requestAuthorization(
          'editor',
          'Nothing has to be called again after that; call this tool with "status" to see ' +
            'whether the account was added.'
        );
      } catch (error: any) {
        throw new UserError(error?.message || String(error));
      }
      return message ?? `The editor account is authorized. ${await describeAccounts()}`;
    },
  } as AddToolArg);
}

/** Puts the module back into its initial state, for tests, which give their own clipboard. */
export function resetLocalAuthForTests(copy: (text: string) => boolean = () => false): void {
  hooks.copy = copy;
  for (const state of Object.values(accounts)) {
    state.attempt?.pending.cancel(new Error('reset'));
    state.attempt = null;
    state.lastFailure = null;
    state.required = null;
  }
}
