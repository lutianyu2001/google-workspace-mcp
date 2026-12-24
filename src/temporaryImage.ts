// src/temporaryImage.ts
//
// Google Docs and Slides take an image by an address they can fetch, and keep a copy of their
// own. A local image therefore goes into Drive for as long as the insertion takes, into a folder
// of its own, so that a copy left by a crash lies there and not among the user's files.

import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { UserError } from 'fastmcp';
import type { drive_v3 } from 'googleapis';
import { withMainAccount } from './editorAccount.js';
import { requestClients } from './remoteWrapper.js';

export const FOLDER_NAME = 'MCP temporary images';
/** Tells the folder from any other of that name. Only this server's OAuth client sees it. */
const FOLDER_MARK = 'mcpTemporaryImages';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/** The folder of each user, so that calls made side by side do not make two. */
const folders = new Map<string, Promise<string>>();

async function findOrMakeFolder(drive: drive_v3.Drive): Promise<string> {
  const { data } = await drive.files.list({
    q:
      `appProperties has { key='${FOLDER_MARK}' and value='true' } and ` +
      `mimeType = '${FOLDER_MIME}' and trashed = false and 'me' in owners`,
    orderBy: 'createdTime',
    pageSize: 1,
    fields: 'files(id)',
  });
  const found = data.files?.[0]?.id;
  if (found) return found;
  const made = await drive.files.create({
    requestBody: {
      name: FOLDER_NAME,
      mimeType: FOLDER_MIME,
      appProperties: { [FOLDER_MARK]: 'true' },
    },
    fields: 'id',
  });
  if (!made.data.id) throw new Error(`Drive gave no ID for the folder "${FOLDER_NAME}".`);
  return made.data.id;
}

/** Whether a folder known from an earlier call is still where it was. */
async function isThere(drive: drive_v3.Drive, folderId: string): Promise<boolean> {
  try {
    const { data } = await drive.files.get({ fileId: folderId, fields: 'trashed' });
    return !data.trashed;
  } catch (error: any) {
    if (Number(error?.response?.status ?? error?.code) === 404) return false;
    throw error;
  }
}

function temporaryFolder(drive: drive_v3.Drive): Promise<string> {
  const token = requestClients.getStore()?.accessToken;
  const key = token ?? '';
  const known = folders.get(key);
  const folder = (async () => {
    const id = await known?.catch(() => undefined);
    return id && (await isThere(drive, id)) ? id : findOrMakeFolder(drive);
  })();
  folders.set(key, folder);
  const forget = () => {
    if (folders.get(key) === folder) folders.delete(key);
  };
  // A remote server has many users, whose tokens are not kept.
  folder.then(() => token !== undefined && forget(), forget);
  return folder;
}

const reasonOf = (error: any): string =>
  error?.response?.data?.error?.message || error?.message || String(error);

async function upload(drive: drive_v3.Drive, file: string): Promise<string> {
  const { data } = await drive.files.create({
    requestBody: { name: path.basename(file), parents: [await temporaryFolder(drive)] },
    media: {
      mimeType: MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      body: createReadStream(file),
    },
    fields: 'id',
  });
  if (!data.id) throw new Error('Drive gave no ID for the uploaded image.');
  return data.id;
}

/**
 * Uploads a local image, calls `use` with it and deletes the upload again, whether or not `use`
 * worked. With `openByLink` anyone who has `url` can fetch the image meanwhile, as Google does
 * to insert it; without it `url` is empty.
 *
 * Returns what is left to say in the tool's answer: nothing, or that the upload is still there.
 */
export async function withTemporaryImage(
  drive: drive_v3.Drive,
  localPath: string,
  { openByLink }: { openByLink: boolean },
  use: (image: { fileId: string; url: string }) => Promise<void>
): Promise<string> {
  const file = path.resolve(localPath);
  if (!existsSync(file)) throw new UserError(`Image file not found: ${localPath}`);
  // The path comes from the model.
  if (!file.startsWith(process.cwd() + path.sep)) {
    throw new UserError('Image file path must be within the working directory.');
  }

  // All of it by the user's own account: the one that owns the upload can delete it.
  const fileId = await withMainAccount(() => upload(drive, file));

  const remove = async (): Promise<string> => {
    try {
      await drive.files.delete({ fileId });
      return '';
    } catch (error) {
      let link = '';
      if (openByLink) {
        link = await drive.permissions.delete({ fileId, permissionId: 'anyoneWithLink' }).then(
          () => ' It is not open by link any more.',
          (reason) =>
            ` It is STILL OPEN to anyone with its link, which could not be undone (${reasonOf(reason)}).`
        );
      }
      return (
        ` The copy of ${path.basename(file)} uploaded for this could not be deleted ` +
        `(${reasonOf(error)}) and is still in the Drive folder "${FOLDER_NAME}", file ID ${fileId}.` +
        `${link} Tell the user, and delete it with deleteFile.`
      );
    }
  };

  try {
    const url = openByLink ? await withMainAccount(() => openLink(drive, fileId)) : '';
    await use({ fileId, url });
  } catch (error) {
    const left = await withMainAccount(remove);
    if (!left) throw error;
    throw new UserError(
      `Failed to insert the image: ${reasonOf(error).replace(/\.$/, '')}.${left}`
    );
  }
  return withMainAccount(remove);
}

async function openLink(drive: drive_v3.Drive, fileId: string): Promise<string> {
  await drive.permissions.create({ fileId, requestBody: { role: 'reader', type: 'anyone' } });
  const { data } = await drive.files.get({ fileId, fields: 'webContentLink' });
  if (!data.webContentLink) throw new Error('Drive gave no link to the uploaded image.');
  return data.webContentLink;
}
