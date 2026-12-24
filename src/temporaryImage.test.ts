import { beforeEach, describe, expect, it, vi } from 'vitest';

const ownRequests = vi.hoisted(() => ({ depth: 0 }));
vi.mock('./editorAccount.js', () => ({
  withMainAccount: async (work: () => Promise<unknown>) => {
    ownRequests.depth++;
    try {
      return await work();
    } finally {
      ownRequests.depth--;
    }
  },
}));

const IMAGE = 'assets/google.docs.mcp.1.gif';
const open = { openByLink: true };
const refusal = (message: string, code = 403) =>
  Object.assign(new Error(message), { response: { status: code } });

/** A Drive that holds what is put into it, and takes changes from the main account only. */
function fakeDrive() {
  const files = new Map<string, any>();
  const log: string[] = [];
  let next = 0;
  const does = (name: string, work: (args: any) => any) =>
    vi.fn(async (args: any) => {
      expect(ownRequests.depth, `${name} is sent by the main account`).toBeGreaterThan(0);
      log.push(name);
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { data: work(args) ?? {} };
    });
  const get = (id: string) => {
    if (!files.has(id)) throw refusal('File not found', 404);
    return files.get(id);
  };
  const drive = {
    files: {
      list: does('list', () => ({
        files: [...files.values()].filter(
          (file) => file.appProperties?.mcpTemporaryImages && !file.trashed
        ),
      })),
      create: does('create', ({ requestBody, media }) => {
        media?.body.destroy();
        const file = { ...requestBody, id: `f${++next}`, type: media?.mimeType };
        files.set(file.id, file);
        return { id: file.id };
      }),
      get: does('get', ({ fileId }) => ({
        ...get(fileId),
        webContentLink: `https://drive.example/${fileId}`,
      })),
      delete: does('delete', ({ fileId }) => void (get(fileId) && files.delete(fileId))),
    },
    permissions: {
      create: does('open', ({ fileId, requestBody }) => {
        expect(requestBody).toEqual({ role: 'reader', type: 'anyone' });
        get(fileId).open = true;
      }),
      delete: does('close', ({ fileId, permissionId }) => {
        expect(permissionId).toBe('anyoneWithLink');
        get(fileId).open = false;
      }),
    },
  };
  return {
    drive: drive as any,
    files,
    log,
    folders: () => [...files.values()].filter((file) => file.appProperties),
  };
}

let google: ReturnType<typeof fakeDrive>;
let withTemporaryImage: typeof import('./temporaryImage.js').withTemporaryImage;

beforeEach(async () => {
  vi.resetModules();
  ({ withTemporaryImage } = await import('./temporaryImage.js'));
  google = fakeDrive();
});

describe('a local image on its way into a document', () => {
  it('is in a folder of its own, open by link, only while it is used', async () => {
    const said = await withTemporaryImage(google.drive, IMAGE, open, async ({ fileId, url }) => {
      expect(ownRequests.depth).toBe(0);
      const [folder] = google.folders();
      expect(folder.name).toBe('MCP temporary images');
      expect(google.files.get(fileId)).toMatchObject({
        name: 'google.docs.mcp.1.gif',
        type: 'image/gif',
        parents: [folder.id],
        open: true,
      });
      expect(url).toBe(`https://drive.example/${fileId}`);
    });
    expect(said).toBe('');
    expect([...google.files.values()]).toEqual(google.folders());
  });

  it('is never opened when only its ID is needed', async () => {
    await withTemporaryImage(google.drive, IMAGE, { openByLink: false }, async ({ url }) => {
      expect(url).toBe('');
    });
    expect(google.log).toEqual(['list', 'create', 'create', 'delete']);
  });

  it('is gone also when the insertion fails, whose error comes through as it is', async () => {
    const failure = new Error('cannot fetch');
    const failing = withTemporaryImage(google.drive, IMAGE, open, () => Promise.reject(failure));
    await expect(failing).rejects.toBe(failure);
    expect(google.files.size).toBe(1);
  });

  it('is closed and reported when it cannot be deleted', async () => {
    google.drive.files.delete.mockRejectedValue(refusal('offline'));
    const said = await withTemporaryImage(google.drive, IMAGE, open, async () => {});
    const [, left] = [...google.files.values()];
    expect(left.open).toBe(false);
    expect(said).toContain('could not be deleted (offline)');
    expect(said).toContain(`in the Drive folder "MCP temporary images", file ID ${left.id}.`);
    expect(said).toContain('not open by link any more');

    google.drive.permissions.delete.mockRejectedValue(refusal('offline too'));
    const error = await withTemporaryImage(google.drive, IMAGE, open, () =>
      Promise.reject(new Error('cannot fetch'))
    ).catch((e) => e);
    expect(error.message).toContain('Failed to insert the image: cannot fetch.');
    expect(error.message).toContain('STILL OPEN to anyone with its link');
  });

  it.each([
    ['/etc/hostname', 'within the working directory'],
    ['assets/nothing.png', 'not found'],
  ])('is not uploaded from %s', async (file, message) => {
    await expect(withTemporaryImage(google.drive, file, open, async () => {})).rejects.toThrow(
      message
    );
    expect(google.log).toEqual([]);
  });

  it('is deleted again when Drive gives no link to it', async () => {
    google.drive.files.get.mockImplementation(async () => ({ data: {} }));
    const use = vi.fn();
    await expect(withTemporaryImage(google.drive, IMAGE, open, use)).rejects.toThrow('no link');
    expect(use).not.toHaveBeenCalled();
    expect([...google.files.values()]).toEqual(google.folders());
  });
});

describe('the folder', () => {
  const insert = () => withTemporaryImage(google.drive, IMAGE, open, async () => {});

  it('is not made a second time when Drive cannot say whether it is there', async () => {
    await insert();
    google.drive.files.get.mockRejectedValueOnce(refusal('Backend Error', 503));
    await expect(insert()).rejects.toThrow('Backend Error');
    await insert();
    expect(google.folders()).toHaveLength(1);
  });

  it('is made once, also by calls side by side', async () => {
    await Promise.all([insert(), insert(), insert()]);
    await insert();
    expect(google.folders()).toHaveLength(1);
  });

  it('is found again by its mark, after a restart and under another name', async () => {
    google.files.set('old', {
      id: 'old',
      name: 'x',
      appProperties: { mcpTemporaryImages: 'true' },
    });
    await insert();
    expect(google.folders()).toHaveLength(1);
    expect(google.drive.files.list.mock.calls[0][0].q).toBe(
      "appProperties has { key='mcpTemporaryImages' and value='true' } and " +
        "mimeType = 'application/vnd.google-apps.folder' and trashed = false and 'me' in owners"
    );
  });

  it.each([
    ['trashed', () => (google.folders()[0].trashed = true)],
    ['deleted', () => google.files.clear()],
  ])('is made again when the user has %s it', async (_how, lose) => {
    await insert();
    const [first] = google.folders();
    lose();
    await insert();
    const now = google.folders().filter((folder) => !folder.trashed);
    expect(now).toHaveLength(1);
    expect(now[0].id).not.toBe(first.id);
  });
});
