import { Readable, Transform } from 'node:stream';
import { q } from './db.js';
import { driveClientFor, freshAccessToken } from './google.js';
import { listSessionMediaItems } from './routes/photos.js';
import { safeFolderName } from './rclone.js';
import { setLiveStatus, clearLiveStatus } from './queue.js';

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
  let refreshUrlPromise = null;
  const refreshBaseUrls = () => {
    if (sessionDead) return Promise.resolve(false);
    if (refreshUrlPromise) return refreshUrlPromise;
    refreshUrlPromise = (async () => {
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
      } finally {
        refreshUrlPromise = null;
      }
    })();
    return refreshUrlPromise;
  };

  let refreshTokenPromise = null;
  const ensureFreshToken = (force = false) => {
    if (!force && Date.now() - tokenFetchedAt <= 45 * 60 * 1000) return Promise.resolve();
    if (refreshTokenPromise) return refreshTokenPromise;
    refreshTokenPromise = (async () => {
      try {
        srcAccess = await freshAccessToken(srcRefresh);
        tokenFetchedAt = Date.now();
      } finally {
        refreshTokenPromise = null;
      }
    })();
    return refreshTokenPromise;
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

  const clampThreads = (n) => Math.max(1, Math.min(20, Math.round(Number(n) || 4)));
  let targetThreads = clampThreads(options.threads);
  let windowBytes = 0;
  let windowStart = Date.now();
  let lastWrite = 0;
  const activeThrottles = new Set();
  const activeControllers = new Set();
  const activeSlots = new Map();

  const allocSlot = () => {
    let n = 1;
    while (activeSlots.has(n)) n += 1;
    return n;
  };

  const syncThrottles = () => {
    const m = Number(options.maxSpeedMbps);
    const perThread = Number.isFinite(m) && m > 0 ? m / Math.max(1, activeThrottles.size) : null;
    for (const th of activeThrottles) th.setMbps(perThread);
  };

  entry.setSpeed = (mbps) => {
    options.maxSpeedMbps = mbps;
    syncThrottles();
  };

  entry.abort = () => {
    for (const ac of activeControllers) ac.abort();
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

    const upcoming = [];
    let remaining = 0;
    for (let i = nextIdx; i < items.length; i += 1) {
      if (!items[i].done) {
        remaining += 1;
        if (upcoming.length < 15) upcoming.push(items[i].filename);
      }
    }
    const threads = [...activeSlots.values()]
      .sort((a, b) => a.slot - b.slot)
      .map((s) => {
        const sec = Math.max(0.5, (now - s.startedAt) / 1000);
        return {
          slot: s.slot,
          filename: s.filename,
          bytes: s.bytes,
          totalBytes: s.totalBytes,
          percent: s.totalBytes > 0 ? Math.min(100, Math.round((s.bytes / s.totalBytes) * 100)) : null,
          speed: s.bytes / sec,
          stage: s.stage,
        };
      });

    await Promise.all([
      q(
        `UPDATE transfers
            SET bytes_done=?, bytes_total=?, files_done=?, files_total=?, speed=?, eta_seconds=?, errors_count=?
          WHERE id=? AND status='running'`,
        [bytesDone, bytesDone, filesDone, items.length, speed, eta, errorsCount, id],
      ),
      setLiveStatus(id, {
        threads,
        queue: {
          total: items.length,
          done: filesDone,
          active: activeSlots.size,
          failed: errorsCount,
          remaining,
          upcoming,
        },
      }),
    ]);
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
          await ensureFreshToken(true);
        } else if (status === 403 || status === 404 || status === 410) {
          // Do not hammer the session endpoint: refresh at most once every 20s.
          // If another worker just refreshed URLs while we waited, retry with the fresh URL too.
          const prevFetchedAt = urlsFetchedAt;
          if (urlsFetchedAt > prevFetchedAt) continue;
          if (Date.now() - prevFetchedAt > 20 * 1000 && (await refreshBaseUrls())) continue;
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

  let nextIdx = 0;
  let activeWorkers = 0;
  let processedCount = 0;
  let resolvePool;
  const poolDone = new Promise((r) => {
    resolvePool = r;
  });

  async function processItem(item) {
    item.failed = false;

    // Refresh OAuth access token every 45 minutes for long backups
    await ensureFreshToken(false);

    const prev = existing.get(item.filename);
    if (options.duplicateMode === 'skip' && prev) {
      item.done = true;
      filesDone += 1;
      await writeProgress();
      return;
    }

    const ac = new AbortController();
    activeControllers.add(ac);
    const slotNum = allocSlot();
    const slotState = {
      slot: slotNum,
      filename: item.filename,
      bytes: 0,
      totalBytes: 0,
      stage: 'connecting',
      startedAt: Date.now(),
    };
    activeSlots.set(slotNum, slotState);
    let itemBytes = 0;
    let throttle = null;

    try {
      const resp = await openDownload(item, ac.signal);
      slotState.totalBytes = Number(resp.headers.get('content-length')) || 0;
      slotState.stage = 'transferring';

      throttle = new ThrottleStream(null, (len) => {
        itemBytes += len;
        slotState.bytes += len;
        bytesDone += len;
        windowBytes += len;
        writeProgress().catch(() => {});
      });
      activeThrottles.add(throttle);
      syncThrottles();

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
      await writeProgress(true);
    } catch (err) {
      bytesDone -= itemBytes; // this file did not make it, do not count its bytes
      if (entry.action || ac.signal.aborted) return;
      item.failed = true;
      await logError(err?.message || `Failed to copy ${item.filename}`);
      await writeProgress(true);
    } finally {
      activeSlots.delete(slotNum);
      if (throttle) {
        activeThrottles.delete(throttle);
        syncThrottles();
      }
      activeControllers.delete(ac);
    }

    // Periodically persist item completion flags for resume safety
    processedCount += 1;
    if (processedCount % 10 === 0) {
      await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(options), id]).catch(() => {});
    }
  }

  const runWorker = async () => {
    activeWorkers += 1;
    try {
      while (!entry.action) {
        if (activeWorkers > targetThreads) break;
        const idx = nextIdx++;
        if (idx >= items.length) break;
        const item = items[idx];
        if (item.done) continue;
        await processItem(item);
      }
    } finally {
      activeWorkers -= 1;
      if (activeWorkers === 0 && (nextIdx >= items.length || entry.action)) {
        resolvePool();
      }
    }
  };

  const spawnWorkers = () => {
    while (!entry.action && activeWorkers < targetThreads && nextIdx < items.length) {
      runWorker();
    }
    if (activeWorkers === 0) resolvePool();
  };

  entry.setThreads = (n) => {
    targetThreads = clampThreads(n);
    options.threads = targetThreads;
    spawnWorkers();
  };

  spawnWorkers();
  await poolDone;
  entry.abort = null;

  await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(options), id]).catch(() => {});
  await writeProgress(true).catch(() => {});
  await clearLiveStatus(id);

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

