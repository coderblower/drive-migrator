import { Readable, Transform } from 'node:stream';
import { q } from './db.js';
import { driveClientFor, freshAccessToken } from './google.js';
import { listSessionMediaItems } from './routes/photos.js';
import { safeFolderName } from './rclone.js';

const MAX_LOGS_PER_RUN = 500;
const MAX_ATTEMPTS = 4; // per file, per run
const URL_MAX_AGE_MS = 40 * 60 * 1000; // Picker baseUrls live only 60 min; refresh well before that
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ThrottleStream extends Transform {
  constructor(mbps, onChunk) {
    super();
    this.onChunk = onChunk;
    this.setMbps(mbps);
    this.tokens = this.bytesPerSec ? Math.min(this.bytesPerSec, 65536) : 0;
    this.lastTime = Date.now();
  }

  setMbps(mbps) {
    const n = Number(mbps);
    this.bytesPerSec = Number.isFinite(n) && n > 0 ? (n * 1000 * 1000) / 8 : 0;
  }

  _transform(chunk, _enc, cb) {
    this.onChunk(chunk.length);
    if (!this.bytesPerSec) {
      this.push(chunk);
      return cb();
    }

    const now = Date.now();
    const elapsed = (now - this.lastTime) / 1000;
    this.lastTime = now;
    this.tokens = Math.min(this.bytesPerSec, this.tokens + elapsed * this.bytesPerSec);

    if (this.tokens >= chunk.length) {
      this.tokens -= chunk.length;
      this.push(chunk);
      return cb();
    }

    const deficit = chunk.length - this.tokens;
    const waitMs = Math.ceil((deficit / this.bytesPerSec) * 1000);
    this.tokens = 0;
    setTimeout(() => {
      this.lastTime = Date.now();
      this.push(chunk);
      cb();
    }, waitMs).unref();
  }
}

async function resolveDestFolder(drive, parentId, driveId, subfolderName) {
  const escaped = subfolderName.replace(/'/g, "\\'");
  const qStr = `'${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false`;
  const existing = await drive.files.list({
    q: qStr,
    fields: 'files(id,name)',
    pageSize: 5,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  if (existing.data.files?.length) return existing.data.files[0].id;

  const created = await drive.files.create({
    requestBody: {
      name: subfolderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    },
    fields: 'id',
    supportsAllDrives: true,
  });
  return created.data.id;
}

async function listExistingFiles(drive, folderId) {
  const map = new Map();
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and mimeType!='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'nextPageToken,files(id,name,size)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    for (const f of res.data.files || []) {
      map.set(f.name, { id: f.id, size: Number(f.size || 0) });
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return map;
}

export async function runPhotosTransfer({ id, transfer: t, options, entry, setFinal }) {
  const srcRefresh = entry.srcRefresh;
  const dstAccount = entry.dstAccount;

  let srcAccess = await freshAccessToken(srcRefresh);
  let tokenFetchedAt = Date.now();
  const dstDrive = driveClientFor(dstAccount);

  const items = Array.isArray(options.photosItems) ? options.photosItems : [];
  if (items.length === 0) {
    await setFinal(id, 'failed', 'No Google Photos items found in this transfer.');
    return;
  }

  // Picker baseUrls are valid for 60 minutes only, so they must be re-fetched from the Picker session
  // at the start of every run and again whenever they get old (or Google answers 403 for a file).
  let urlsFetchedAt = 0;
  let sessionDead = !options.photosSessionId;
  const refreshBaseUrls = async () => {
    if (sessionDead) return false;
    try {
      const freshItems = await listSessionMediaItems(options.photosSessionId, srcAccess.accessToken);
      const byId = new Map(freshItems.map((m) => [m.id, m.baseUrl]));
      for (const item of items) {
        if (byId.has(item.id)) item.baseUrl = byId.get(item.id);
      }
      urlsFetchedAt = Date.now();
      return true;
    } catch (err) {
      // Picker session expired / deleted: nothing more we can do for this run
      sessionDead = true;
      await q('INSERT INTO transfer_logs (transfer_id, level, message) VALUES (?,?,?)', [
        id,
        'error',
        `Could not refresh Google Photos links (${String(err?.message || err).slice(0, 300)}). If files keep failing, create a new transfer and pick the missing photos again.`,
      ]).catch(() => {});
      return false;
    }
  };
  await refreshBaseUrls();

  let targetFolderId = t.dest_folder_id === 'root' && t.dest_drive_id ? t.dest_drive_id : t.dest_folder_id;
  if (options.createSubfolder) {
    targetFolderId = await resolveDestFolder(dstDrive, targetFolderId, t.dest_drive_id, safeFolderName(t.source_folder_name));
  }

  const existing = await listExistingFiles(dstDrive, targetFolderId);

  let bytesDone = Number(t.bytes_done) || 0;
  let filesDone = items.filter((i) => i.done).length;
  let errorsCount = 0; // counted per run: every run retries all files that are not done yet
  let lastErrorMsg = null;
  let logged = 0;

  let windowBytes = 0;
  let windowStart = Date.now();
  let lastWrite = 0;
  let activeThrottle = null;

  entry.setSpeed = (mbps) => {
    options.maxSpeedMbps = mbps;
    if (activeThrottle) activeThrottle.setMbps(mbps);
  };

  const writeProgress = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastWrite < 1500) return;
    lastWrite = now;
    const elapsedSec = Math.max(0.5, (now - windowStart) / 1000);
    const speed = windowBytes / elapsedSec;
    if (now - windowStart > 6000) {
      windowBytes = 0;
      windowStart = now;
    }
    const remainingFiles = Math.max(0, items.length - filesDone);
    const avgBytesPerFile = filesDone > 0 ? bytesDone / filesDone : 0;
    const eta = speed > 0 && avgBytesPerFile > 0 ? Math.round((remainingFiles * avgBytesPerFile) / speed) : null;

    await q(
      `UPDATE transfers
          SET bytes_done=?, bytes_total=?, files_done=?, files_total=?, speed=?, eta_seconds=?, errors_count=?
        WHERE id=? AND status='running'`,
      [bytesDone, bytesDone, filesDone, items.length, speed, eta, errorsCount, id],
    );
  };

  const logError = async (msg) => {
    const clean = String(msg).slice(0, 1000);
    lastErrorMsg = clean;
    errorsCount += 1;
    if (logged < MAX_LOGS_PER_RUN) {
      logged += 1;
      await q('INSERT INTO transfer_logs (transfer_id, level, message) VALUES (?,?,?)', [id, 'error', clean]).catch(() => {});
    }
  };

  // Download one item. Handles the errors that are NOT permanent:
  //  401 -> OAuth access token expired: get a new one
  //  403/404/410 -> baseUrl expired (60 min): re-list the Picker session for fresh URLs
  //  429/5xx/network -> back off and try again
  async function openDownload(item, signal) {
    let lastErr;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (signal.aborted || entry.action) throw new Error('aborted');
      if (Date.now() - urlsFetchedAt > URL_MAX_AGE_MS) await refreshBaseUrls();
      try {
        const suffix = item.type === 'VIDEO' ? '=dv' : '=d';
        const resp = await fetch(`${item.baseUrl}${suffix}`, {
          headers: { Authorization: `Bearer ${srcAccess.accessToken}` },
          signal,
        });
        if (resp.ok && resp.body) return resp;

        const status = resp.status;
        await resp.body?.cancel().catch(() => {});
        lastErr = new Error(`${item.filename}: Google Photos download failed (HTTP ${status})`);
        if (status === 401) {
          srcAccess = await freshAccessToken(srcRefresh);
          tokenFetchedAt = Date.now();
        } else if (status === 403 || status === 404 || status === 410) {
          // Do not hammer the session endpoint: refresh at most once every 20s.
          // If the URLs are already fresh (or the session is gone) and Google still says 403, this file is
          // really not downloadable right now: give up on it for this run (a later "Retry failed files" tries again).
          if (Date.now() - urlsFetchedAt > 20 * 1000 && (await refreshBaseUrls())) continue;
          break;
        } else if (status === 429 || status >= 500) {
          await sleep(2000 * 2 ** (attempt - 1));
        } else {
          break; // other 4xx: permanent
        }
      } catch (err) {
        if (signal.aborted || entry.action) throw err;
        lastErr = err;
        await sleep(1500 * attempt);
      }
    }
    throw lastErr || new Error(`${item.filename}: Google Photos download failed`);
  }

  for (let idx = 0; idx < items.length; idx += 1) {
    if (entry.action) break;
    const item = items[idx];
    if (item.done) continue;
    item.failed = false;

    // Refresh OAuth access token every 45 minutes for long backups
    if (Date.now() - tokenFetchedAt > 45 * 60 * 1000) {
      srcAccess = await freshAccessToken(srcRefresh);
      tokenFetchedAt = Date.now();
    }

    const prev = existing.get(item.filename);
    if (options.duplicateMode === 'skip' && prev) {
      item.done = true;
      filesDone += 1;
      await writeProgress();
      continue;
    }

    const ac = new AbortController();
    entry.abort = () => ac.abort();
    let itemBytes = 0;

    try {
      const resp = await openDownload(item, ac.signal);

      const throttle = new ThrottleStream(options.maxSpeedMbps, (len) => {
        itemBytes += len;
        bytesDone += len;
        windowBytes += len;
        writeProgress().catch(() => {});
      });
      activeThrottle = throttle;

      const bodyStream = Readable.fromWeb(resp.body).pipe(throttle);

      if (options.duplicateMode === 'update' && prev) {
        await dstDrive.files.update(
          { fileId: prev.id, media: { mimeType: item.mimeType, body: bodyStream }, supportsAllDrives: true },
          { signal: ac.signal },
        );
      } else {
        const created = await dstDrive.files.create(
          {
            requestBody: { name: item.filename, parents: [targetFolderId] },
            media: { mimeType: item.mimeType, body: bodyStream },
            fields: 'id',
            supportsAllDrives: true,
          },
          { signal: ac.signal },
        );
        existing.set(item.filename, { id: created.data.id, size: 0 });
      }

      item.done = true;
      delete item.failed;
      filesDone += 1;
      activeThrottle = null;
      await writeProgress(true);
    } catch (err) {
      activeThrottle = null;
      bytesDone -= itemBytes; // this file did not make it, do not count its bytes
      if (entry.action || ac.signal.aborted) break;
      item.failed = true;
      await logError(err?.message || `Failed to copy ${item.filename}`);
      await writeProgress(true);
    } finally {
      entry.abort = null;
    }

    // Periodically persist item completion flags for resume safety
    if (idx % 10 === 9) {
      await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(options), id]).catch(() => {});
    }
  }

  await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(options), id]).catch(() => {});
  await writeProgress(true).catch(() => {});

  if (entry.action === 'pause') {
    await setFinal(id, 'paused');
  } else if (entry.action === 'cancel') {
    await setFinal(id, 'cancelled');
  } else if (entry.action === 'requeue') {
    await setFinal(id, 'queued');
  } else if (filesDone === 0 && errorsCount > 0) {
    await setFinal(id, 'failed', lastErrorMsg || 'All Google Photos items failed to transfer.');
  } else if (errorsCount > 0) {
    // Partial success: finished, but some files still need a retry (button: "Retry failed files")
    await setFinal(
      id,
      'completed',
      `${errorsCount} file(s) failed. Press "Retry failed files" - files that were already copied are skipped.`,
    );
  } else {
    await setFinal(id, 'completed');
  }
}

