// src/editorAccount.ts
//
// Two Google accounts: the user's own (main) and an optional editor account that
// makes the changes, so that version history, comments and activity tell what was
// changed through this server from what the user changed. There are two once the
// editor account has been authorized (`auth editor`, or the manageEditorAccount
// tool); nothing else configures it.
//
// The split is made for each request to Google, not for each tool: a tool that
// reads, creates and writes has each of its requests sent by the right account,
// and a new tool needs nothing of its own.
//
//   - Reads, and everything in Gmail (mail sent by another account would be other
//     mail): the main account.
//   - Creating a file (also by copying): the main account, which then owns it. Its
//     content is written by the editor account.
//   - Every other change: the editor account. A file it cannot change yet is shared
//     with it first, by the main account.
//   - A file that exists only while a tool runs, and the folder for such files (withMainAccount):
//     the main account, which alone can delete them. The user has no use for them, so nothing is
//     said about it.
//   - A change Google does not let the editor account make: the main account, and
//     the tool's answer says so. A change never goes under the user's name unsaid.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { OAuth2Client } from 'google-auth-library';
import {
  accountEmailOf,
  authorizeEditor,
  AuthorizationRequiredError,
  savedEditor,
  type SavedEditor,
} from './auth.js';
import {
  addCallNote,
  isRejectedGrant,
  noteAuthorizationRequired,
  noteEditorMissing,
  watchForRejectedGrant,
} from './localAuth.js';

const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// ---------------------------------------------------------------------------
// Which account a request belongs to
// ---------------------------------------------------------------------------

export type Route =
  /** Sent by the main account, with nothing to say about it. */
  | { kind: 'main' }
  /** A new file, made by the main account; the editor account must be ready to fill it. */
  | { kind: 'create' }
  /** A change to files, made by the editor account. */
  | {
      kind: 'files';
      fileIds: string[];
      /** What the editor account has to be able to do with them. */
      needs: 'canEdit' | 'canComment';
      /** Whether to share the files with the editor account when it cannot. */
      share: boolean;
    }
  /** A change to a calendar's events, made by the editor account. */
  | { kind: 'calendar'; calendarId: string }
  /** A change this module does not know. */
  | { kind: 'unknown' };

/** The requests of a Docs or Slides batchUpdate that whoever may comment on the file may make. */
const COMMENT_REQUESTS = new Set([
  'insertComment',
  'addCommentReply',
  'updateCommentPost',
  'deleteComment',
  'deleteCommentReply',
]);

/** Decides which account sends a request, from its method, URL and JSON body. */
export function routeRequest(method: string, url: string, body?: any): Route {
  if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return { kind: 'main' };

  const { hostname, pathname } = new URL(url);
  const service = hostname.split('.')[0];
  const files = (
    fileIds: string[],
    needs: 'canEdit' | 'canComment' = 'canEdit',
    share = true
  ): Route => ({ kind: 'files', fileIds: fileIds.map(decodeURIComponent), needs, share });
  let match: RegExpMatchArray | null;

  if (service === 'gmail' || pathname.startsWith('/gmail/')) return { kind: 'main' };

  if (service === 'docs' || service === 'slides') {
    if (/^\/v1\/(documents|presentations)\/?$/.test(pathname)) return { kind: 'create' };
    match = pathname.match(/^\/v1\/(?:documents|presentations)\/([^/:]+)/);
    if (match) {
      const requests: object[] = body?.requests ?? [];
      const onlyComments =
        requests.length > 0 &&
        requests.every((request) => Object.keys(request).every((key) => COMMENT_REQUESTS.has(key)));
      return files([match[1]], onlyComments ? 'canComment' : 'canEdit');
    }
  }

  if (service === 'sheets') {
    if (/^\/v4\/spreadsheets\/?$/.test(pathname)) return { kind: 'create' };
    // Reads that take their filter in a request body.
    if (/(:getByDataFilter|:batchGetByDataFilter|developerMetadata:search)$/.test(pathname)) {
      return { kind: 'main' };
    }
    match = pathname.match(/^\/v4\/spreadsheets\/([^/:]+)/);
    if (match) {
      const target = body?.destinationSpreadsheetId;
      return files(target && target !== match[1] ? [match[1], target] : [match[1]]);
    }
  }

  if (service === 'script') {
    if (/^\/v1\/projects\/?$/.test(pathname)) return { kind: 'create' };
    match = pathname.match(/^\/v1\/projects\/([^/:]+)/);
    if (match) return files([match[1]]);
  }

  match = pathname.match(/^(?:\/upload)?\/drive\/v3\/files(?:\/([^/]+)(\/.*)?)?$/);
  if (match) {
    const [, fileId, rest = ''] = match;
    if (!fileId || rest === '/copy') return { kind: 'create' };
    if (rest.startsWith('/comments')) return files([fileId], 'canComment');
    // Only a file's owner may delete it, so sharing it first would gain nothing.
    const deletes = !rest && (/^DELETE$/i.test(method) || body?.trashed === true);
    return files([fileId], 'canEdit', !deletes);
  }

  match = pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events/);
  if (match) return { kind: 'calendar', calendarId: decodeURIComponent(match[1]) };

  return { kind: 'unknown' };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

type Send = (options: any) => Promise<any>;

const mainOnly = new AsyncLocalStorage<true>();

/** Does all that `work` does as the main account. Only for files the server keeps for itself. */
export function withMainAccount<T>(work: () => Promise<T>): Promise<T> {
  return mainOnly.run(true, work);
}

export interface EditorRoutingOptions {
  editorEmail: string;
  /** Sends a request as the main account. */
  main: Send;
  /** The main account's address, which `primary` in a calendar request stands for. */
  mainEmail: () => Promise<string>;
  /**
   * Resolves with what sends a request as the editor account. Throws when the
   * account is not authorized; nothing has been changed by then.
   */
  editor: () => Promise<Send>;
  /** Waits between looks at whether a new share has taken effect, in milliseconds. */
  shareWaits?: number[];
}

/** Each sending needs options of its own: the auth client writes its header into them. */
function copyOf(options: any, changes: object = {}): any {
  return { ...options, headers: new Headers(options.headers), ...changes };
}

function statusOf(error: any): number | undefined {
  const status = Number(error?.response?.status ?? error?.status ?? error?.code);
  return Number.isFinite(status) ? status : undefined;
}

/** Whether Google refused the editor account's request, so that nothing was changed. */
function isRefusal(error: any): boolean {
  if (isRejectedGrant(error)) return false;
  const status = statusOf(error);
  if (status === 403) {
    return !/rate ?limit|quota/i.test(
      `${error?.message ?? ''} ${JSON.stringify(error?.response?.data ?? '')}`
    );
  }
  // 400 too: a protected cell, for one, is a bad request. When the request itself is at
  // fault, the main account gets the same answer and that is what the tool reports.
  return status === 400 || status === 404;
}

function isStream(body: any): boolean {
  return typeof body?.pipe === 'function';
}

/** Returns a function that sends each request as the account it belongs to. */
export function createEditorRouting(options: EditorRoutingOptions): Send {
  const { editorEmail, main, mainEmail, editor } = options;
  const shareWaits = options.shareWaits ?? [0, 300, 700, 1500, 2500];
  /** Files the editor account is known to have access to, as `<need> <file id>`. */
  const accessible = new Set<string>();
  /** Shares in progress, so that calls made side by side share a file once. */
  const sharing = new Map<string, Promise<string | null>>();

  async function editorCan(send: Send, fileId: string, needs: string): Promise<boolean> {
    try {
      const answer = await send({
        url: `${DRIVE_FILES}/${encodeURIComponent(fileId)}`,
        method: 'GET',
        params: { fields: 'capabilities(canEdit,canComment)', supportsAllDrives: true },
      });
      return answer.data?.capabilities?.[needs] === true;
    } catch (error) {
      if (isRefusal(error)) return false;
      throw error;
    }
  }

  /** Shares a file with the editor account. Returns why that is not possible, or null. */
  async function share(send: Send, fileId: string, needs: string): Promise<string | null> {
    const url = `${DRIVE_FILES}/${encodeURIComponent(fileId)}`;
    let file: any;
    try {
      const answer = await main({
        url,
        method: 'GET',
        params: { fields: 'name,mimeType,capabilities(canShare)', supportsAllDrives: true },
      });
      file = answer.data;
    } catch (error) {
      // Not a file Drive shows (a script bound to a document): let the change itself tell.
      if (isRefusal(error)) return null;
      throw error;
    }

    if (file.mimeType === FOLDER_MIME) {
      return (
        `the folder "${file.name}" is not shared with it, and sharing it would give it ` +
        'everything inside'
      );
    }
    if (!file.capabilities?.canShare) {
      return `it cannot change "${file.name}", and the main account may not share that file`;
    }
    try {
      await main({
        url: `${url}/permissions`,
        method: 'POST',
        params: { sendNotificationEmail: false, supportsAllDrives: true, fields: 'id' },
        data: { type: 'user', role: 'writer', emailAddress: editorEmail },
      });
    } catch (error: any) {
      if (!isRefusal(error)) throw error;
      return `"${file.name}" could not be shared with it (${error.message})`;
    }
    addCallNote(`"${file.name}" is now shared with the editor account ${editorEmail}.`);

    for (const wait of shareWaits) {
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      if (await editorCan(send, fileId, needs)) return null;
    }
    return null;
  }

  /** Gives the editor account access to a file. Returns why that is not possible, or null. */
  async function giveAccess(send: Send, fileId: string, needs: string): Promise<string | null> {
    const key = `${needs} ${fileId}`;
    if (accessible.has(key)) return null;
    let pending = sharing.get(key);
    if (!pending) {
      pending = (async () => {
        const problem = (await editorCan(send, fileId, needs))
          ? null
          : await share(send, fileId, needs);
        if (!problem) accessible.add(key);
        return problem;
      })().finally(() => sharing.delete(key));
      sharing.set(key, pending);
    }
    return pending;
  }

  /** Sends a change as the main account, and says so in the tool's answer once it is made. */
  async function sendAsMain(request: any, why: string): Promise<any> {
    const answer = await main(copyOf(request));
    addCallNote(
      `NOTE: a change in this call was made by the user's main account, not by the editor ` +
        `account ${editorEmail}: ${why}. Tell the user.`
    );
    return answer;
  }

  return async (request: any) => {
    if (mainOnly.getStore()) return main(request);
    const url = String(request.url);
    const route = routeRequest(request.method ?? 'GET', url, request.data);
    if (route.kind === 'main') return main(request);

    // Before anything is changed, so that a call that has to wait for an authorization
    // leaves nothing half done (an empty file, say) and can be made again.
    const send = await editor();

    if (route.kind === 'create') return main(request);
    if (route.kind === 'unknown') {
      return sendAsMain(request, 'the server does not know how to make it as another account');
    }

    let editorRequest = copyOf(request);
    if (route.kind === 'files') {
      if (route.share) {
        for (const fileId of route.fileIds) {
          const problem = await giveAccess(send, fileId, route.needs);
          if (problem) return sendAsMain(request, problem);
        }
      }
    } else if (route.calendarId === 'primary') {
      // To the editor account, `primary` is its own calendar.
      const calendar = encodeURIComponent(await mainEmail());
      editorRequest = copyOf(request, {
        url: url.replace('/calendars/primary/', () => `/calendars/${calendar}/`),
      });
    }

    try {
      return await send(editorRequest);
    } catch (error: any) {
      if (!isRefusal(error)) throw error;
      if (route.kind === 'files') {
        for (const fileId of route.fileIds) accessible.delete(`${route.needs} ${fileId}`);
      }
      // A body that was streamed is used up.
      if (isStream(request.data)) throw error;
      const status = statusOf(error);
      const why =
        route.kind === 'calendar' && status !== 400
          ? `it may not change that calendar (${error.message}); to let it, share the calendar ` +
            'with that address in Google Calendar, with the permission "Make changes to events"'
          : `Google refused it for that account (${error.message})`;
      return sendAsMain(request, why);
    }
  };
}

// ---------------------------------------------------------------------------
// Wiring to the real accounts
// ---------------------------------------------------------------------------

/** Makes the function that gives a client ready to act as the editor account. */
function editorClientSource(): () => Promise<OAuth2Client> {
  let client: OAuth2Client | null = null;
  return async () => {
    try {
      if (!client) {
        client = await authorizeEditor();
        watchForRejectedGrant(client, 'editor');
      }
      // Refreshes the access token when it is due, which is where a revoked one shows.
      await client.getAccessToken();
      return client;
    } catch (error) {
      if (error instanceof AuthorizationRequiredError) {
        noteAuthorizationRequired(error.message, 'editor');
      } else if (!isRejectedGrant(error)) {
        throw error;
      }
      noteEditorMissing();
      throw new Error('The editor account is not authorized with Google.');
    }
  };
}

/**
 * Makes the main account's client send changes as the editor account whenever there
 * is one. Every Google API client is built on this one, so nothing else has to know
 * that there may be two.
 */
export function installEditorRouting(client: OAuth2Client): void {
  const target = client as unknown as { request: Send };
  const main = target.request.bind(client);
  let mainEmail: Promise<string> | null = null;
  let current: { version: string; send: Send } | null = null;

  const routingFor = (editor: SavedEditor): Send => {
    const readyClient = editorClientSource();
    return createEditorRouting({
      editorEmail: editor.email ?? '',
      main,
      mainEmail: () => {
        mainEmail ??= accountEmailOf(client).catch((error) => {
          mainEmail = null;
          throw error;
        });
        return mainEmail;
      },
      editor: async () => {
        const ready = await readyClient();
        return (options) => ready.request(options);
      },
    });
  };

  target.request = async (request) => {
    const editor = savedEditor();
    if (!editor) return main(request);
    // Another authorization may be another account, with access to other files.
    if (current?.version !== editor.version) {
      current = { version: editor.version, send: routingFor(editor) };
    }
    return current.send(request);
  };
}
