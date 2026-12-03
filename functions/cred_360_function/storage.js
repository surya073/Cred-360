'use strict';
// File storage on Catalyst Stratus (File Store is deprecated).
//
// Every stored file keeps a numeric id (route params such as :fileId must be digits, see
// shared-utils/security.js) and lives in one bucket under `<area>/<id>`. Files that were uploaded
// to File Store were copied (or are copied by `migrateLegacy`) to the same key using their old
// File Store id, so the ids already saved in the Data Store keep working without any row update.
// Reads fall back to the old File Store folder while it still exists.
//
// Always pass an admin-scoped app: ordinary roles have no Stratus permission.

const crypto = require('crypto');

const BUCKET = process.env.STRATUS_BUCKET || 'cred360-files';

// Old File Store folders per area (Development ids; used only for the read fallback / migration).
const LEGACY_FOLDERS = {
  profile: process.env.LEGACY_PROFILE_FOLDER_ID || '46135000000019444',
  chat:    process.env.LEGACY_CHAT_FOLDER_ID    || '46135000000442002',
  bug:     process.env.LEGACY_BUG_FOLDER_ID     || '46135000000567401',
};

const keyOf = (area, id) => {
  if (!LEGACY_FOLDERS[area]) throw new Error(`Unknown storage area: ${area}`);
  if (!/^\d{1,30}$/.test(String(id))) throw new Error('Invalid file id');
  return `${area}/${id}`;
};

// 13-digit timestamp + 6 random digits: unique, sortable, and never the same length as a
// 17-digit File Store id, so new ids cannot collide with migrated ones.
const newId = () => `${Date.now()}${String(crypto.randomInt(0, 1e6)).padStart(6, '0')}`;

const bucket = (app) => app.stratus().bucket(BUCKET);

const toBuffer = async (data) => {
  if (Buffer.isBuffer(data)) return data;
  if (data && typeof data[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const c of data) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    return Buffer.concat(chunks);
  }
  return Buffer.from((data && data.data) || data);
};

const isNotFound = (e) => {
  const s = `${e && (e.statusCode || e.status || '')} ${e && (e.code || '')} ${e && e.message}`;
  return /404|not.?found|no.?such|does not exist/i.test(s);
};

/** Store `body` (a Buffer) and return its new numeric id. */
async function put(app, area, body, contentType) {
  const id = newId();
  await bucket(app).putObject(keyOf(area, id), body, contentType ? { contentType } : undefined);
  return id;
}

/** Read a file as a Buffer. Throws an error with `notFound = true` when it exists nowhere. */
async function get(app, area, id) {
  const key = keyOf(area, id);
  try {
    return await toBuffer(await bucket(app).getObject(key));
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  try {
    // Not migrated yet: read it from File Store (while that still exists).
    return await toBuffer(await app.filestore().folder(LEGACY_FOLDERS[area]).downloadFile(String(id)));
  } catch (e) {
    const err = new Error('File not found');
    err.notFound = true;
    err.cause = e;
    throw err;
  }
}

/** Best-effort delete from Stratus and from the old File Store folder. */
async function remove(app, area, id) {
  const key = keyOf(area, id);
  await Promise.allSettled([
    bucket(app).deleteObject(key),
    app.filestore().folder(LEGACY_FOLDERS[area]).deleteFile(String(id)),
  ]);
}

/**
 * Copy every file of the old File Store folders into Stratus under `<area>/<fileId>`.
 * Idempotent: objects that already exist are skipped. Stops at `deadline` (ms timestamp) so a
 * request stays inside the function timeout; `complete: false` means call it again.
 */
async function migrateLegacy(app, { deadline = Infinity } = {}) {
  const report = { complete: true, areas: {} };
  for (const [area, folderId] of Object.entries(LEGACY_FOLDERS)) {
    if (Date.now() > deadline) { report.complete = false; break; }
    const r = report.areas[area] = { found: 0, copied: 0, skipped: 0, failed: [] };
    let files = [];
    try {
      const folder = await app.filestore().getFolderDetails(folderId);
      const details = (folder && (folder._folderDetails || folder)) || {};
      files = details.file_details || [];
    } catch (e) {
      r.error = `Could not read folder ${folderId}: ${e.message}`;
      continue;
    }
    r.found = files.length;
    for (const f of files) {
      if (Date.now() > deadline) { report.complete = false; break; }
      const id = String(f.id);
      try {
        const key = keyOf(area, id);
        if (await bucket(app).headObject(key, { throwErr: false })) { r.skipped++; continue; }
        const data = await toBuffer(await app.filestore().folder(folderId).downloadFile(id));
        await bucket(app).putObject(key, data);
        r.copied++;
      } catch (e) {
        r.failed.push({ id, error: e.message });
      }
    }
  }
  return report;
}

module.exports = { BUCKET, LEGACY_FOLDERS, newId, put, get, remove, migrateLegacy };
