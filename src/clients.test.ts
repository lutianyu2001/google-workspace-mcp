import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OAuth2Client } from 'google-auth-library';

const authorize = vi.hoisted(() => vi.fn());
vi.mock('./auth.js', async (original) => ({ ...(await original<object>()), authorize }));
vi.mock('./editorAccount.js', () => ({ installEditorRouting: vi.fn() }));

import * as clients from './clients.js';
import { installEditorRouting } from './editorAccount.js';
import { requestClients } from './remoteWrapper.js';

const getters = {
  docs: clients.getDocsClient,
  drive: clients.getDriveClient,
  sheets: clients.getSheetsClient,
  slides: clients.getSlidesClient,
  script: clients.getScriptClient,
  gmail: clients.getGmailClient,
  calendar: clients.getCalendarClient,
};
const authOf = (client: any) => client.context._options.auth;

beforeEach(() => {
  clients.resetGoogleClient();
  authorize.mockReset();
  vi.mocked(installEditorRouting).mockClear();
});

describe('the Google clients', () => {
  it('are all built again from the new authorization after a reset', async () => {
    const [first, second] = [new OAuth2Client(), new OAuth2Client()];
    authorize.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    for (const get of Object.values(getters)) expect(authOf(await get())).toBe(first);
    clients.resetGoogleClient();
    for (const get of Object.values(getters)) expect(authOf(await get())).toBe(second);
    expect(vi.mocked(installEditorRouting).mock.calls).toEqual([[first], [second]]);
  });

  it('are tried again after an authorization that failed', async () => {
    authorize.mockRejectedValueOnce(new Error('no'));
    await expect(clients.getSlidesClient()).rejects.toThrow('initialization failed');
    const auth = new OAuth2Client();
    authorize.mockResolvedValueOnce(auth);
    expect(authOf(await clients.getSlidesClient())).toBe(auth);
  });

  it("are the request's own when the server is remote", async () => {
    const own = Object.fromEntries(Object.keys(getters).map((name) => [name, { name }]));
    await requestClients.run(own as any, async () => {
      for (const [name, get] of Object.entries(getters)) expect(await get()).toBe(own[name]);
    });
    expect(authorize).not.toHaveBeenCalled();
  });
});
