import { Readable, Transform } from 'node:stream';
import { q } from './db.js';
import { driveClientFor, freshAccessToken } from './google.js';
import { listSessionMediaItems } from './routes/photos.js';
import { safeFolderName } from './rclone.js';

const MAX_LOGS_PER_RUN = 500;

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

  // Try refreshing baseUrls from the Picker session if it hasn't expired
  if (options.photosSessionId) {
    try {
      const freshItems = await listSessionMediaItems(options.photosSessionId, srcAccess.accessToken);
      const byId = new Map(freshItems.map((m) => [m.id, m.baseUrl]));
      for (const item of items) {
        if (byId.has(item.id)) item.baseUrl = byId.get(item.id);
      }
    } catch {
      // Session may have expired; fall back to stored baseUrls
    }
  }

  let targetFolderId = t.dest_folder_id === 'root' && t.dest_drive_id ? t.dest_drive_id : t.dest_folder_id;
  if (options.createSubfolder) {
    targetFolderId = await resolveDestFolder(dstDrive, targetFolderId, t.dest_drive_id, safeFolderName(t.source_folder_name));
  }

  const existing = await listExistingFiles(dstDrive, targetFolderId);

  let bytesDone = Number(t.bytes_done) || 0;
  let filesDone = items.filter((i) => i.done).length;
  let errorsCount = Number(t.errors_count) || 0;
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

  for (let idx = 0; idx < items.length; idx += 1) {
    if (entry.action) break;
    const item = items[idx];
    if (item.done) continue;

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

    try {
      const suffix = item.type === 'VIDEO' ? '=dv' : '=d';
      const resp = await fetch(`${item.baseUrl}${suffix}`, {
        headers: { Authorization: `Bearer ${srcAccess.accessToken}` },
        signal: ac.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`${item.filename}: Google Photos download failed (HTTP ${resp.status})`);
      }

      const throttle = new ThrottleStream(options.maxSpeedMbps, (len) => {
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
      filesDone += 1;
      activeThrottle = null;
      await writeProgress(true);
    } catch (err) {
      activeThrottle = null;
      if (entry.action || ac.signal.aborted) break;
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
  } else {
    await setFinal(id, 'completed');
  }
}

