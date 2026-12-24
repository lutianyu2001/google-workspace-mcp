import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastMCP } from 'fastmcp';
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { beginAuthorization, describeAccounts, savedEditor, type AccountName } from './auth.js';
import {
  createEditorRouting,
  installEditorRouting,
  routeRequest,
  withMainAccount,
  type Route,
} from './editorAccount.js';
import { addCallNote, resetLocalAuthForTests, wrapServerForLocalAuth } from './localAuth.js';

const EDITOR = 'editor@example.com';
const MAIN = 'me@example.com';

/** The route of the request the real API client makes for a call. */
async function routeOf(call: (auth: OAuth2Client) => Promise<unknown>): Promise<Route> {
  const auth = new OAuth2Client();
  let route: Route | undefined;
  (auth as any).request = async (options: any) => {
    route = routeRequest(options.method, String(options.url), options.data);
    return { data: {}, headers: new Headers(), status: 200 };
  };
  await call(auth);
  return route!;
}

const drive = (auth: OAuth2Client) => google.drive({ version: 'v3', auth });
const docs = (auth: OAuth2Client) => google.docs({ version: 'v1', auth });
const sheets = (auth: OAuth2Client) => google.sheets({ version: 'v4', auth });
const slides = (auth: OAuth2Client) => google.slides({ version: 'v1', auth });
const calendar = (auth: OAuth2Client) => google.calendar({ version: 'v3', auth });
const script = (auth: OAuth2Client) => google.script({ version: 'v1', auth });
const gmail = (auth: OAuth2Client) => google.gmail({ version: 'v1', auth });

const edit = (...fileIds: string[]): Route => ({
  kind: 'files',
  fileIds,
  needs: 'canEdit',
  share: true,
});
const comment: Route = { kind: 'files', fileIds: ['f'], needs: 'canComment', share: true };
const remove: Route = { kind: 'files', fileIds: ['f'], needs: 'canEdit', share: false };
const media = () => ({ mimeType: 'text/markdown', body: Readable.from(['# text']) });

describe('which account sends a request', () => {
  const cases: [string, (auth: OAuth2Client) => Promise<unknown>, Route][] = [
    ['documents.get', (a) => docs(a).documents.get({ documentId: 'f' }), { kind: 'main' }],
    ['files.list', (a) => drive(a).files.list({}), { kind: 'main' }],
    ['files.get', (a) => drive(a).files.get({ fileId: 'f' }), { kind: 'main' }],
    ['comments.list', (a) => drive(a).comments.list({ fileId: 'f' }), { kind: 'main' }],
    [
      'values.get',
      (a) => sheets(a).spreadsheets.values.get({ spreadsheetId: 'f', range: 'A1' }),
      { kind: 'main' },
    ],
    [
      'spreadsheets.getByDataFilter',
      (a) => sheets(a).spreadsheets.getByDataFilter({ spreadsheetId: 'f', requestBody: {} }),
      { kind: 'main' },
    ],
    [
      'values.batchGetByDataFilter',
      (a) =>
        sheets(a).spreadsheets.values.batchGetByDataFilter({ spreadsheetId: 'f', requestBody: {} }),
      { kind: 'main' },
    ],
    [
      'developerMetadata.search',
      (a) =>
        sheets(a).spreadsheets.developerMetadata.search({ spreadsheetId: 'f', requestBody: {} }),
      { kind: 'main' },
    ],
    [
      'presentations.get',
      (a) => slides(a).presentations.get({ presentationId: 'f' }),
      { kind: 'main' },
    ],
    [
      'pages.getThumbnail',
      (a) => slides(a).presentations.pages.getThumbnail({ presentationId: 'f', pageObjectId: 'p' }),
      { kind: 'main' },
    ],
    ['events.list', (a) => calendar(a).events.list({ calendarId: 'primary' }), { kind: 'main' }],
    [
      'messages.send',
      (a) => gmail(a).users.messages.send({ userId: 'me', requestBody: {} }),
      { kind: 'main' },
    ],
    [
      'drafts.delete',
      (a) => gmail(a).users.drafts.delete({ userId: 'me', id: 'd' }),
      { kind: 'main' },
    ],

    ['files.create', (a) => drive(a).files.create({ requestBody: {} }), { kind: 'create' }],
    [
      'files.create with content',
      (a) => drive(a).files.create({ requestBody: {}, media: media() }),
      { kind: 'create' },
    ],
    [
      'files.copy',
      (a) => drive(a).files.copy({ fileId: 'f', requestBody: {} }),
      { kind: 'create' },
    ],
    [
      'spreadsheets.create',
      (a) => sheets(a).spreadsheets.create({ requestBody: {} }),
      { kind: 'create' },
    ],
    [
      'presentations.create',
      (a) => slides(a).presentations.create({ requestBody: {} }),
      { kind: 'create' },
    ],
    ['projects.create', (a) => script(a).projects.create({ requestBody: {} }), { kind: 'create' }],

    [
      'documents.batchUpdate',
      (a) => docs(a).documents.batchUpdate({ documentId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'presentations.batchUpdate',
      (a) => slides(a).presentations.batchUpdate({ presentationId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'spreadsheets.batchUpdate',
      (a) => sheets(a).spreadsheets.batchUpdate({ spreadsheetId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'values.update',
      (a) =>
        sheets(a).spreadsheets.values.update({ spreadsheetId: 'f', range: 'A1', requestBody: {} }),
      edit('f'),
    ],
    [
      'values.append',
      (a) =>
        sheets(a).spreadsheets.values.append({ spreadsheetId: 'f', range: 'A1', requestBody: {} }),
      edit('f'),
    ],
    [
      'values.clear',
      (a) => sheets(a).spreadsheets.values.clear({ spreadsheetId: 'f', range: 'A1' }),
      edit('f'),
    ],
    [
      'values.batchUpdate',
      (a) => sheets(a).spreadsheets.values.batchUpdate({ spreadsheetId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'sheets.copyTo',
      (a) =>
        sheets(a).spreadsheets.sheets.copyTo({
          spreadsheetId: 'f',
          sheetId: 0,
          requestBody: { destinationSpreadsheetId: 'g' },
        }),
      edit('f', 'g'),
    ],
    [
      'files.update (rename)',
      (a) => drive(a).files.update({ fileId: 'f', requestBody: { name: 'n' } }),
      edit('f'),
    ],
    [
      'files.update with content',
      (a) => drive(a).files.update({ fileId: 'f', media: media() }),
      edit('f'),
    ],
    [
      'permissions.create',
      (a) => drive(a).permissions.create({ fileId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'projects.updateContent',
      (a) => script(a).projects.updateContent({ scriptId: 'f', requestBody: {} }),
      edit('f'),
    ],
    [
      'files.update (trash)',
      (a) => drive(a).files.update({ fileId: 'f', requestBody: { trashed: true } }),
      remove,
    ],
    ['files.delete', (a) => drive(a).files.delete({ fileId: 'f' }), remove],
    [
      'comments.create',
      (a) => drive(a).comments.create({ fileId: 'f', fields: 'id', requestBody: {} }),
      comment,
    ],
    [
      'replies.create',
      (a) =>
        drive(a).replies.create({ fileId: 'f', commentId: 'c', fields: 'id', requestBody: {} }),
      comment,
    ],
    [
      'documents.batchUpdate that only comments',
      (a) =>
        docs(a).documents.batchUpdate({
          documentId: 'f',
          requestBody: { requests: [{ insertComment: { content: 'c' } }] },
        }),
      comment,
    ],
    [
      'documents.batchUpdate that comments and writes',
      (a) =>
        docs(a).documents.batchUpdate({
          documentId: 'f',
          requestBody: {
            requests: [{ insertComment: { content: 'c' } }, { insertText: { text: 't' } }],
          },
        }),
      edit('f'),
    ],
    [
      'presentations.batchUpdate that only comments',
      (a) =>
        slides(a).presentations.batchUpdate({
          presentationId: 'f',
          requestBody: { requests: [{ insertComment: { content: 'c' } }] },
        }),
      comment,
    ],
    ['comments.delete', (a) => drive(a).comments.delete({ fileId: 'f', commentId: 'c' }), comment],

    [
      'events.insert',
      (a) => calendar(a).events.insert({ calendarId: 'primary', requestBody: {} }),
      { kind: 'calendar', calendarId: 'primary' },
    ],
    [
      'events.quickAdd',
      (a) => calendar(a).events.quickAdd({ calendarId: 'team@example.com', text: 't' }),
      { kind: 'calendar', calendarId: 'team@example.com' },
    ],
    [
      'events.delete',
      (a) => calendar(a).events.delete({ calendarId: 'primary', eventId: 'e' }),
      { kind: 'calendar', calendarId: 'primary' },
    ],
    [
      'a change it does not know',
      (a) => drive(a).drives.delete({ driveId: 'd' }),
      { kind: 'unknown' },
    ],
  ];

  it.each(cases)('%s', async (_name, call, expected) => {
    expect(await routeOf(call)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

function refusal(status: number, message: string) {
  return Object.assign(new Error(message), { response: { status, data: { error: { message } } } });
}

/** A made-up Google with one file, and a record of who asked it for what. */
function fakeGoogle(file: {
  editorCanEdit?: boolean;
  canShare?: boolean;
  mimeType?: string;
  /** Throws to refuse the sharing. */
  share?: () => void;
  /** How often the editor account still finds no access after the sharing. */
  slow?: number;
  /** Answers a change; throws to refuse it. */
  change?: (who: string, request: any) => void;
}) {
  const log: string[] = [];
  let shared = file.editorCanEdit ?? false;
  let slow = file.slow ?? 0;
  const as = (who: 'main' | 'editor') => async (request: any) => {
    const url = new URL(request.url);
    const method = request.method;
    log.push(`${who} ${method} ${url.pathname}`);
    if (method === 'GET') {
      // Without these Drive finds no file on a shared drive, and names no capabilities.
      if (url.pathname.startsWith('/drive/')) {
        expect(request.params).toMatchObject({
          fields: expect.stringContaining('capabilities('),
          supportsAllDrives: true,
        });
      }
      if (who === 'editor') {
        if (!shared || slow-- > 0) throw refusal(404, 'File not found');
        return { data: { capabilities: { canEdit: true, canComment: true } } };
      }
      return {
        data: {
          name: 'Report',
          mimeType: file.mimeType ?? 'application/vnd.google-apps.document',
          capabilities: { canShare: file.canShare ?? true },
        },
      };
    }
    if (who === 'main' && url.pathname.endsWith('/permissions')) {
      expect(request.data).toEqual({ type: 'user', role: 'writer', emailAddress: EDITOR });
      expect(request.params.sendNotificationEmail).toBe(false);
      file.share?.();
      shared = true;
      return { data: { id: 'p' } };
    }
    file.change?.(who, request);
    return { data: { by: who } };
  };
  const editor = vi.fn(async () => as('editor'));
  const send = createEditorRouting({
    editorEmail: EDITOR,
    main: as('main'),
    mainEmail: async () => MAIN,
    editor,
    shareWaits: [0, 1, 1],
  });
  return { send, log, editor };
}

const change = (extra: object = {}) => ({
  method: 'POST',
  url: 'https://docs.googleapis.com/v1/documents/f:batchUpdate',
  data: { requests: [] },
  ...extra,
});

type Tool = { name: string; execute: (args: any, context: any) => Promise<any> };

function wrappedTools(execute: () => Promise<any>): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  const server = { addTool: (tool: Tool) => tools.set(tool.name, tool) } as unknown as FastMCP;
  wrapServerForLocalAuth(server, () => {});
  server.addTool({ name: 'tool', execute } as any);
  return tools;
}

/** Runs something as a tool call of the wrapped server, and returns the answer's text parts. */
async function asToolCall(execute: () => Promise<any>): Promise<string[]> {
  const tools = wrappedTools(execute);
  const answer = await tools.get('tool')!.execute({}, {});
  return typeof answer === 'string' ? [answer] : answer.content.map((part: any) => part.text);
}

beforeEach(() => resetLocalAuthForTests());
afterEach(() => resetLocalAuthForTests());

describe('sending a change', () => {
  it('is done by the editor account, without a word, when it has access', async () => {
    const { send, log } = fakeGoogle({ editorCanEdit: true });
    const parts = await asToolCall(async () => (await send(change())).data.by);
    expect(parts).toEqual(['editor']);
    expect(log.filter((line) => line.startsWith('main'))).toEqual([]);
  });

  it('shares the file first when it has none, once, and says so', async () => {
    const { send, log } = fakeGoogle({});
    const parts = await asToolCall(async () => {
      const answers = await Promise.all([send(change()), send(change())]);
      await send(change());
      return answers.map((answer) => answer.data.by).join();
    });
    expect(parts).toEqual([
      'editor,editor',
      `"Report" is now shared with the editor account ${EDITOR}.`,
    ]);
    expect(log.filter((line) => line.endsWith('/permissions'))).toHaveLength(1);
  });

  it.each([
    ['may not be shared', { canShare: false }, 'the main account may not share that file'],
    [
      'is a folder',
      { mimeType: 'application/vnd.google-apps.folder' },
      'would give it everything inside',
    ],
  ])('is done by the main account, said aloud, when the file %s', async (_n, file, why) => {
    const { send, log } = fakeGoogle(file);
    const parts = await asToolCall(async () => (await send(change())).data.by);
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain("made by the user's main account");
    expect(parts[1]).toContain(why);
    expect(log.filter((line) => line.endsWith('/permissions'))).toEqual([]);
  });

  it('is done by the main account, said aloud, when Google refuses the editor account', async () => {
    const { send } = fakeGoogle({
      editorCanEdit: true,
      change: (who) => {
        if (who === 'editor') throw refusal(400, 'You are trying to edit a protected cell');
      },
    });
    const parts = await asToolCall(async () => (await send(change())).data.by);
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain('protected cell');
  });

  it('waits until the sharing has reached the editor account', async () => {
    const { send, log } = fakeGoogle({ slow: 2 });
    expect((await send(change())).data.by).toBe('editor');
    expect(log.slice(-4)).toEqual([
      ...Array(3).fill('editor GET /drive/v3/files/f'),
      'editor POST /v1/documents/f:batchUpdate',
    ]);
  });

  it('is done by the main account, said aloud, when Google refuses the sharing', async () => {
    const { send } = fakeGoogle({
      share: () => {
        throw refusal(403, 'Sharing outside the organization is off');
      },
    });
    const parts = await asToolCall(async () => (await send(change())).data.by);
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain('Sharing outside the organization is off');
  });

  it('is not made at all when the sharing fails for another reason', async () => {
    const { send, log } = fakeGoogle({
      share: () => {
        throw refusal(503, 'Backend Error');
      },
    });
    await expect(send(change())).rejects.toThrow('Backend Error');
    expect(log.filter((line) => line.endsWith(':batchUpdate'))).toEqual([]);
  });

  it('is done by the main account, said aloud, when the server does not know it', async () => {
    const { send } = fakeGoogle({ editorCanEdit: true });
    const request = { method: 'POST', url: 'https://www.googleapis.com/drive/v3/new-thing' };
    const parts = await asToolCall(async () => (await send(request)).data.by);
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain('does not know how');
  });

  it('is not sent a second time once its content was streamed', async () => {
    const { send, log } = fakeGoogle({
      editorCanEdit: true,
      change: () => {
        throw refusal(403, 'no');
      },
    });
    await expect(send(change({ data: Readable.from(['x']) }))).rejects.toThrow('no');
    expect(log.filter((line) => line.startsWith('main'))).toEqual([]);
  });

  it('fails without a claim about accounts when the request itself is wrong', async () => {
    const { send } = fakeGoogle({
      editorCanEdit: true,
      change: () => {
        throw refusal(400, 'Invalid index');
      },
    });
    const error = await asToolCall(() => send(change())).catch((e) => e);
    expect(error.message).toBe('Invalid index');
  });

  it.each([
    ['a rate limit', refusal(403, 'User Rate Limit Exceeded')],
    ['too many requests', refusal(429, 'Slow down')],
    ['a server error', refusal(503, 'Backend Error')],
    ['a lost connection', new Error('socket hang up')],
  ])('is not handed to the main account on %s', async (_name, failure) => {
    const { send, log } = fakeGoogle({
      editorCanEdit: true,
      change: () => {
        throw failure;
      },
    });
    await expect(send(change())).rejects.toBe(failure);
    expect(log.filter((line) => line.startsWith('main'))).toEqual([]);
  });

  it('does not share a file only to delete it', async () => {
    const { send, log } = fakeGoogle({
      change: (who) => {
        if (who === 'editor') throw refusal(404, 'File not found');
      },
    });
    const parts = await asToolCall(
      async () =>
        (await send({ method: 'DELETE', url: 'https://www.googleapis.com/drive/v3/files/f' })).data
          .by
    );
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain('main account');
    expect(log).toEqual(['editor DELETE /drive/v3/files/f', 'main DELETE /drive/v3/files/f']);
  });

  it('leaves the options of the request as they were', async () => {
    const { send } = fakeGoogle({
      editorCanEdit: true,
      change: (who, request) => {
        expect(request.headers.get('authorization')).toBeNull();
        request.headers.set('authorization', `Bearer ${who}`);
        if (who === 'editor') throw refusal(403, 'no');
      },
    });
    const request = change({ headers: new Headers({ 'content-type': 'application/json' }) });
    expect((await send(request)).data.by).toBe('main');
  });

  it('leaves a file that the same call deletes again to the main account, without a word', async () => {
    const { send, log, editor } = fakeGoogle({});
    const parts = await asToolCall(() =>
      withMainAccount(async () => (await send(change())).data.by)
    );
    expect(parts).toEqual(['main']);
    expect(log).toHaveLength(1);
    expect(editor).not.toHaveBeenCalled();
    expect((await send(change())).data.by).toBe('editor');
  });

  it('creates files as the main account, once the editor account is ready to fill them', async () => {
    const { send, log, editor } = fakeGoogle({});
    const create = { method: 'POST', url: 'https://www.googleapis.com/drive/v3/files', data: {} };
    expect((await send(create)).data.by).toBe('main');
    expect(editor).toHaveBeenCalledTimes(1);

    editor.mockRejectedValueOnce(new Error('not authorized'));
    log.length = 0;
    await expect(send(create)).rejects.toThrow('not authorized');
    expect(log).toEqual([]);
  });

  it('reads and mails without the editor account', async () => {
    const { send, editor } = fakeGoogle({});
    await send({ method: 'GET', url: 'https://docs.googleapis.com/v1/documents/f' });
    await send({
      method: 'POST',
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    });
    expect(editor).not.toHaveBeenCalled();
  });
});

describe('a change to a calendar', () => {
  const insert = {
    method: 'POST',
    url: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    data: { summary: 's' },
  };

  it('goes to the main account’s calendar, not to the editor account’s own', async () => {
    const { send, log } = fakeGoogle({});
    expect((await send(insert)).data.by).toBe('editor');
    expect(log).toEqual(['editor POST /calendar/v3/calendars/me%40example.com/events']);
  });

  it('is made by the main account while the calendar is not shared, and says how to share it', async () => {
    const { send, log } = fakeGoogle({
      change: (who) => {
        if (who === 'editor') throw refusal(404, 'Not Found');
      },
    });
    const parts = await asToolCall(async () => (await send(insert)).data.by);
    expect(parts[0]).toBe('main');
    expect(parts[1]).toContain('Make changes to events');
    expect(log[1]).toBe('main POST /calendar/v3/calendars/primary/events');
  });
});

// ---------------------------------------------------------------------------
// Adding and removing the editor account
// ---------------------------------------------------------------------------

describe('the editor account of this machine', () => {
  const env = { ...process.env };
  let home: string;
  const tokenFile = (account: AccountName) =>
    path.join(home, 'google-docs-mcp', account === 'main' ? 'token.json' : 'editor-token.json');
  /** An access token that is still good, so that nothing has to be refreshed. */
  const authorize = (account: AccountName, email?: string) => {
    mkdirSync(path.dirname(tokenFile(account)), { recursive: true });
    writeFileSync(
      tokenFile(account),
      JSON.stringify({
        refresh_token: `refresh-${email}`,
        access_token: `access-${email}`,
        expiry_date: Date.now() + 3600_000,
        email,
      })
    );
  };

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'gws-mcp-editor-'));
    process.env.XDG_CONFIG_HOME = home;
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    delete process.env.GOOGLE_MCP_PROFILE;
    delete process.env.GOOGLE_MCP_LOGIN_COMMAND;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...env };
    rmSync(home, { recursive: true, force: true });
  });

  /** Goes through a login as the browser does, with Google played by the test. */
  async function login(account: AccountName, email: string) {
    vi.spyOn(OAuth2Client.prototype, 'getToken').mockImplementation(
      async () => ({ tokens: { refresh_token: 'r', access_token: 'a' }, res: null }) as any
    );
    vi.spyOn(OAuth2Client.prototype, 'request').mockImplementation(
      async () => ({ data: { user: { emailAddress: email } }, headers: new Headers() }) as any
    );
    const pending = await beginAuthorization(10_000, account);
    const page = await fetch(`${pending.redirectUri}/?state=${pending.state}&code=4/abc`);
    const outcome = await pending.done.then(
      () => 'saved',
      (error) => error.message
    );
    return { outcome, page: await page.text(), url: new URL(pending.authorizeUrl) };
  }

  it('is there once a second account logged in, and the browser says who does what', async () => {
    const own = await login('main', MAIN);
    expect(own.outcome).toBe('saved');
    expect(own.page).toContain(`One account is set up: ${MAIN} reads and makes the changes.`);
    expect(own.url.searchParams.get('prompt')).toBe('consent');
    expect(savedEditor()).toBeNull();

    const second = await login('editor', EDITOR);
    expect(second.outcome).toBe('saved');
    expect(second.page).toContain(
      `Two accounts are set up: ${MAIN} reads, ${EDITOR} makes the changes.`
    );
    expect(second.url.searchParams.get('prompt')).toBe('select_account consent');
    expect(second.url.searchParams.get('scope')).not.toContain('gmail');
    expect(savedEditor()?.email).toBe(EDITOR);
  });

  it.each([
    ['editor', MAIN],
    ['main', EDITOR],
  ] as const)('refuses to log the other account in as %s', async (account, email) => {
    authorize('main', MAIN);
    if (account === 'main') authorize('editor', EDITOR);
    const before = existsSync(tokenFile(account)) && readFileSync(tokenFile(account), 'utf8');

    const { outcome, page } = await login(account, email);
    expect(outcome).toContain('nothing was saved');
    expect(page).toContain('Authorization failed');
    expect(existsSync(tokenFile(account)) && readFileSync(tokenFile(account), 'utf8')).toBe(before);
  });

  it('cannot be added before the main account', async () => {
    await expect(beginAuthorization(10_000, 'editor')).rejects.toThrow(
      'The main account has to be authorized before the editor account'
    );
  });

  it('is followed by a running server when it is added, replaced and removed', async () => {
    authorize('main', MAIN);
    const sent: string[] = [];
    const client = new OAuth2Client();
    (client as any).request = async (request: any) => {
      sent.push('main');
      return { data: { by: 'main', name: 'Report', capabilities: { canShare: true } }, request };
    };
    vi.spyOn(OAuth2Client.prototype, 'request').mockImplementation(async function (
      this: OAuth2Client
    ) {
      const by = this.credentials.access_token;
      return { data: { by, capabilities: { canEdit: true } } } as any;
    });
    installEditorRouting(client);
    const by = async () => ((await client.request(change() as any)) as any).data.by;

    expect(await by()).toBe('main');
    authorize('editor', EDITOR);
    expect(await by()).toBe(`access-${EDITOR}`);
    authorize('editor', 'other@example.com');
    expect(await by()).toBe('access-other@example.com');
    rmSync(tokenFile('editor'));
    expect(await by()).toBe('main');
    expect(sent).toHaveLength(2);
  });

  it('makes no change under the user’s name when its saved authorization is broken', async () => {
    authorize('main', MAIN);
    writeFileSync(tokenFile('editor'), 'not json');
    const client = new OAuth2Client();
    const main = vi.fn();
    (client as any).request = main;
    installEditorRouting(client);

    const error = await asToolCall(() => client.request(change() as any)).catch((e) => e);
    expect(error.message).toContain('This is for the editor account');
    expect(error.message).toContain('https://accounts.google.com/');
    expect(main).not.toHaveBeenCalled();
  });

  it('is added and removed from a conversation', async () => {
    authorize('main', MAIN);
    const tools = wrappedTools(async () => 'the document');
    const manage = (action: string) => tools.get('manageEditorAccount')!.execute({ action }, {});

    expect(await manage('status')).toContain('One account is set up');
    const asked: string = await manage('add');
    expect(asked).toContain(`not as their own (${MAIN})`);
    expect(asked).toContain('Nothing has to be called again after that');
    // Until the account is there, everything goes on with the main one.
    expect(await tools.get('tool')!.execute({}, {})).toBe('the document');

    vi.spyOn(OAuth2Client.prototype, 'getToken').mockImplementation(
      async () => ({ tokens: { refresh_token: 'r', access_token: 'a' }, res: null }) as any
    );
    vi.spyOn(OAuth2Client.prototype, 'request').mockImplementation(
      async () => ({ data: { user: { emailAddress: EDITOR } } }) as any
    );
    const url = new URL(asked.match(/https:\/\/accounts\.google\.com\/\S+/)![0]);
    const callbackUrl = `${url.searchParams.get('redirect_uri')}/?state=${url.searchParams.get('state')}&code=4/abc`;
    expect(await tools.get('completeAuthorization')!.execute({ callbackUrl }, {})).toContain(
      `${EDITOR} makes the changes`
    );

    expect(await manage('remove')).toContain('stay shared');
    expect(await manage('status')).toContain('One account is set up');
    expect(existsSync(tokenFile('editor'))).toBe(false);
  });
});

describe('notes of a tool call', () => {
  it.each([
    ['content parts', { content: [{ type: 'text', text: 'a' }] }],
    ['a single part', { type: 'text', text: 'a' }],
    ['text', 'a'],
  ])('come after %s', async (_name, result) => {
    const execute = async () => {
      addCallNote('note');
      return result;
    };
    expect(await asToolCall(execute)).toEqual(['a', 'note']);
  });

  it('reach the user also when the call fails', async () => {
    const error = await asToolCall(async () => {
      addCallNote('"Report" is now shared.');
      throw new Error('Invalid index');
    }).catch((e) => e);
    expect(error.message).toBe('Invalid index\n"Report" is now shared.');
  });
});
