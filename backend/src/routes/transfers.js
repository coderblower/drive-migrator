import { Router } from 'express';
import { q, parseJson } from '../db.js';
import { decrypt } from '../crypto.js';
import { PHOTOS_PICKER_SCOPE, freshAccessToken } from '../google.js';
import { listSessionMediaItems } from './photos.js';
import { enqueueTransfer, publishControl, getLiveStatus } from '../queue.js';
import { HttpError, ID_RE } from '../util.js';

const router = Router();
const ACTIVE = ['queued', 'running', 'paused'];
const MAX_ACTIVE_PER_USER = 10;
const DEFAULT_THREADS = 4;
const MIN_THREADS = 1;
const MAX_THREADS = 20;

function parseThreads(v) {
  if (v === null || v === undefined || v === '') return DEFAULT_THREADS;
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_THREADS || n > MAX_THREADS) {
    throw new HttpError(400, `Threads must be a whole number between ${MIN_THREADS} and ${MAX_THREADS}`);
  }
  return n;
}

function parseMaxSpeed(v) {
  if (v === null || v === undefined || v === '' || Number(v) === 0) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0.1 || n > 10000) {
    throw new HttpError(400, 'Max speed must be between 0.1 and 10000 Mbps');
  }
  return Math.round(n * 100) / 100;
}

const publicOptions = (raw) => {
  const o = parseJson(raw) || {};
  return {
    sourceType: o.sourceType || 'drive',
    createSubfolder: o.createSubfolder !== false,
    duplicateMode: o.duplicateMode === 'update' ? 'update' : 'skip',
    convertGoogleDocs: !!o.convertGoogleDocs,
    maxSpeedMbps: o.maxSpeedMbps || null,
    threads: o.threads || DEFAULT_THREADS,
    photosCount: Array.isArray(o.photosItems) ? o.photosItems.length : undefined,
  };
};

// Failed/cancelled transfers can always be retried. A Google Photos transfer that "completed" with some
// files missing (e.g. expired download links) can be retried too: only the missing files are copied again.
const isRetryable = (r) => {
  if (['failed', 'cancelled'].includes(r.status)) return true;
  const o = parseJson(r.options) || {};
  return r.status === 'completed' && o.sourceType === 'photos' && Number(r.files_done) < Number(r.files_total);
};

const dto = (r) => ({
  id: r.id,
  retryable: isRetryable(r),
  status: r.status,
  sourceEmail: r.source_email,
  sourceName: r.source_folder_name,
  sourcePath: r.source_path,
  destEmail: r.dest_email,
  destName: r.dest_folder_name,
  destPath: r.dest_path,
  options: publicOptions(r.options),
  bytesDone: Number(r.bytes_done),
  bytesTotal: Number(r.bytes_total),
  filesDone: r.files_done,
  filesTotal: r.files_total,
  speed: Number(r.speed),
  etaSeconds: r.eta_seconds,
  errorsCount: r.errors_count,
  lastError: r.last_error,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  createdAt: r.created_at,
});

function parseFolder(f, label) {
  if (!f || typeof f !== 'object') throw new HttpError(400, `${label} folder is required`);
  if (typeof f.id !== 'string' || !ID_RE.test(f.id) || f.id === 'shared-with-me') {
    throw new HttpError(400, `${label}: please select a real folder`);
  }
  if (f.driveId && !ID_RE.test(f.driveId)) throw new HttpError(400, `${label}: invalid shared drive`);
  const name = String(f.name || '').trim().slice(0, 255) || 'Folder';
  return { id: f.id, name, path: String(f.path || name).slice(0, 1000), driveId: f.driveId || null };
}

async function getOwned(req) {
  const [t] = await q('SELECT * FROM transfers WHERE id=? AND user_id=?', [Number(req.params.id), req.user.id]);
  if (!t) throw new HttpError(404, 'Transfer not found');
  return t;
}

// GET /api/transfers
router.get('/', async (req, res) => {
  const rows = await q('SELECT * FROM transfers WHERE user_id=? ORDER BY id DESC LIMIT 100', [req.user.id]);
  res.json({ transfers: rows.map(dto) });
});

// POST /api/transfers
router.post('/', async (req, res) => {
  const {
    sourceType = 'drive',
    sourceAccountId,
    destAccountId,
    sourceFolder,
    photosSession,
    destFolder,
    options = {},
  } = req.body || {};
  const sid = Number(sourceAccountId);
  const did = Number(destAccountId);
  if (!sid || !did) throw new HttpError(400, 'Source and destination accounts are required');

  const isPhotos = sourceType === 'photos';
  const dst = parseFolder(destFolder, 'Destination');
  let src;
  if (!isPhotos) {
    src = parseFolder(sourceFolder, 'Source');
    if (sid === did && src.id === dst.id) throw new HttpError(400, 'Source and destination are the same folder');
  }

  const accounts = await q('SELECT id, email, scope, refresh_token_enc FROM google_accounts WHERE id IN (?,?) AND user_id=?', [
    sid,
    did,
    req.user.id,
  ]);
  const srcAcc = accounts.find((a) => a.id === sid);
  const dstAcc = accounts.find((a) => a.id === did);
  if (!srcAcc || !dstAcc) throw new HttpError(404, 'Account not found');

  const [{ c }] = await q(`SELECT COUNT(*) AS c FROM transfers WHERE user_id=? AND status IN (?)`, [
    req.user.id,
    ACTIVE,
  ]);
  if (Number(c) >= MAX_ACTIVE_PER_USER) {
    throw new HttpError(429, `You already have ${MAX_ACTIVE_PER_USER} active transfers`);
  }

  const maxSpeedMbps = parseMaxSpeed(options.maxSpeedMbps);
  const threads = parseThreads(options.threads);
  const opts = {
    sourceType: isPhotos ? 'photos' : 'drive',
    createSubfolder: options.createSubfolder !== false,
    duplicateMode: options.duplicateMode === 'update' ? 'update' : 'skip',
    convertGoogleDocs: isPhotos ? false : !!options.convertGoogleDocs,
    maxSpeedMbps,
    threads,
  };

  if (isPhotos) {
    if (!photosSession?.sessionId) throw new HttpError(400, 'Please select photos from Google Photos first');
    if (!(srcAcc.scope || '').split(' ').includes(PHOTOS_PICKER_SCOPE)) {
      throw new HttpError(403, 'Source account does not have Google Photos permission. Reconnect it on the Accounts page.');
    }
    const { accessToken } = await freshAccessToken(decrypt(srcAcc.refresh_token_enc));
    const items = await listSessionMediaItems(String(photosSession.sessionId), accessToken);
    if (items.length === 0) throw new HttpError(400, 'No photos or videos were selected');
    const folderName = String(photosSession.folderName || '').trim().slice(0, 255) || 'Google Photos Backup';
    src = {
      id: 'photos-picker',
      name: folderName,
      path: `Google Photos (${items.length} item${items.length === 1 ? '' : 's'})`,
      driveId: null,
    };
    opts.photosSessionId = String(photosSession.sessionId);
    opts.photosItems = items;
  }

  const result = await q(
    `INSERT INTO transfers
      (user_id, source_account_id, source_email, source_folder_id, source_folder_name, source_path, source_drive_id,
    dest_account_id, dest_email, dest_folder_id, dest_folder_name, dest_path, dest_drive_id, options, files_total)
  VALUES(?,?,?,?,?,?,?, ?,?,?,?,?,?, ?, ?)`,
    [
      req.user.id, sid, srcAcc.email, src.id, src.name, src.path, src.driveId,
      did, dstAcc.email, dst.id, dst.name, dst.path, dst.driveId, JSON.stringify(opts),
      isPhotos ? opts.photosItems.length : 0,
    ],
  );
  await enqueueTransfer(result.insertId);

  const [row] = await q('SELECT * FROM transfers WHERE id=?', [result.insertId]);
  res.status(201).json({ transfer: dto(row) });
});

// GET /api/transfers/:id  (with recent error log + live thread/queue status)
router.get('/:id', async (req, res) => {
  const t = await getOwned(req);
  const [logs, live] = await Promise.all([
    q(
      'SELECT id, level, message, created_at FROM transfer_logs WHERE transfer_id=? ORDER BY id DESC LIMIT 200',
      [t.id],
    ),
    t.status === 'running' ? getLiveStatus(t.id) : Promise.resolve(null),
  ]);
  res.json({
    transfer: dto(t),
    logs: logs.map((l) => ({ id: l.id, level: l.level, message: l.message, createdAt: l.created_at })),
    live,
  });
});

// POST /api/transfers/:id/pause
router.post('/:id/pause', async (req, res) => {
  const t = await getOwned(req);
  if (t.status === 'queued') {
    await q("UPDATE transfers SET status='paused' WHERE id=? AND status='queued'", [t.id]);
  } else if (t.status === 'running') {
    await publishControl(t.id, 'pause');
  } else {
    throw new HttpError(409, `Cannot pause a ${ t.status } transfer`);
  }
  res.json({ ok: true });
});

// POST /api/transfers/:id/cancel
router.post('/:id/cancel', async (req, res) => {
  const t = await getOwned(req);
  if (t.status === 'queued' || t.status === 'paused') {
    await q("UPDATE transfers SET status='cancelled', finished_at=NOW() WHERE id=? AND status IN ('queued','paused')", [t.id]);
  } else if (t.status === 'running') {
    await publishControl(t.id, 'cancel');
  } else {
    throw new HttpError(409, `Cannot cancel a ${ t.status } transfer`);
  }
  res.json({ ok: true });
});

// POST /api/transfers/:id/resume  (paused -> queued)
router.post('/:id/resume', async (req, res) => {
  const t = await getOwned(req);
  if (t.status !== 'paused') throw new HttpError(409, 'Only paused transfers can be resumed');
  await q("UPDATE transfers SET status='queued' WHERE id=? AND status='paused'", [t.id]);
  await enqueueTransfer(t.id);
  res.json({ ok: true });
});

// POST /api/transfers/:id/retry  (failed/cancelled, or a Photos transfer that finished with missing files -> queued).
// Files already copied are skipped; only the failed/missing ones are transferred again.
router.post('/:id/retry', async (req, res) => {
  const t = await getOwned(req);
  if (!isRetryable(t)) throw new HttpError(409, 'Nothing to retry for this transfer');
  const r = await q(
    "UPDATE transfers SET status='queued', finished_at=NULL, last_error=NULL, errors_count=0 WHERE id=? AND status=?",
    [t.id, t.status],
  );
  if (r.affectedRows === 0) throw new HttpError(409, 'Transfer state changed, please refresh');
  await enqueueTransfer(t.id);
  res.json({ ok: true });
});

// PATCH /api/transfers/:id/speed  (update bandwidth limit in Mbps)
router.patch('/:id/speed', async (req, res) => {
  const t = await getOwned(req);
  if (!ACTIVE.includes(t.status)) throw new HttpError(409, `Cannot change speed on a ${ t.status } transfer`);
  const maxSpeedMbps = parseMaxSpeed(req.body?.maxSpeedMbps);
  const opts = parseJson(t.options) || {};
  opts.maxSpeedMbps = maxSpeedMbps;
  await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(opts), t.id]);
  if (t.status === 'running') {
    await publishControl(t.id, 'reload-speed', { maxSpeedMbps });
  }
  res.json({ ok: true, maxSpeedMbps });
});

// PATCH /api/transfers/:id/threads  (update parallel upload thread count)
router.patch('/:id/threads', async (req, res) => {
  const t = await getOwned(req);
  const threads = parseThreads(req.body?.threads);
  const opts = parseJson(t.options) || {};
  opts.threads = threads;
  await q('UPDATE transfers SET options=? WHERE id=?', [JSON.stringify(opts), t.id]);
  if (t.status === 'running') {
    await publishControl(t.id, 'reload-threads', { threads });
  }
  res.json({ ok: true, threads });
});

// DELETE /api/transfers/:id  (history cleanup, finished transfers only)
router.delete('/:id', async (req, res) => {
  const t = await getOwned(req);
  if (ACTIVE.includes(t.status)) throw new HttpError(409, 'Cancel the transfer before deleting it');
  await q('DELETE FROM transfers WHERE id=?', [t.id]);
  res.json({ ok: true });
});

export default router;
