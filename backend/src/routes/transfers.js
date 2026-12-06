import { Router } from 'express';
import { q, parseJson } from '../db.js';
import { enqueueTransfer, publishControl } from '../queue.js';
import { HttpError, ID_RE } from '../util.js';

const router = Router();
const ACTIVE = ['queued', 'running', 'paused'];
const MAX_ACTIVE_PER_USER = 10;

const dto = (r) => ({
  id: r.id,
  status: r.status,
  sourceEmail: r.source_email,
  sourceName: r.source_folder_name,
  sourcePath: r.source_path,
  destEmail: r.dest_email,
  destName: r.dest_folder_name,
  destPath: r.dest_path,
  options: parseJson(r.options),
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
  const { sourceAccountId, destAccountId, sourceFolder, destFolder, options = {} } = req.body || {};
  const sid = Number(sourceAccountId);
  const did = Number(destAccountId);
  if (!sid || !did) throw new HttpError(400, 'Source and destination accounts are required');

  const src = parseFolder(sourceFolder, 'Source');
  const dst = parseFolder(destFolder, 'Destination');
  if (sid === did && src.id === dst.id) throw new HttpError(400, 'Source and destination are the same folder');

  const accounts = await q('SELECT id, email FROM google_accounts WHERE id IN (?,?) AND user_id=?', [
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

  const opts = {
    createSubfolder: options.createSubfolder !== false,
    duplicateMode: options.duplicateMode === 'update' ? 'update' : 'skip',
    convertGoogleDocs: !!options.convertGoogleDocs,
  };

  const result = await q(
    `INSERT INTO transfers
      (user_id, source_account_id, source_email, source_folder_id, source_folder_name, source_path, source_drive_id,
       dest_account_id, dest_email, dest_folder_id, dest_folder_name, dest_path, dest_drive_id, options)
     VALUES (?,?,?,?,?,?,?, ?,?,?,?,?,?, ?)`,
    [
      req.user.id, sid, srcAcc.email, src.id, src.name, src.path, src.driveId,
      did, dstAcc.email, dst.id, dst.name, dst.path, dst.driveId, JSON.stringify(opts),
    ],
  );
  await enqueueTransfer(result.insertId);

  const [row] = await q('SELECT * FROM transfers WHERE id=?', [result.insertId]);
  res.status(201).json({ transfer: dto(row) });
});

// GET /api/transfers/:id  (with recent error log)
router.get('/:id', async (req, res) => {
  const t = await getOwned(req);
  const logs = await q(
    'SELECT id, level, message, created_at FROM transfer_logs WHERE transfer_id=? ORDER BY id DESC LIMIT 200',
    [t.id],
  );
  res.json({
    transfer: dto(t),
    logs: logs.map((l) => ({ id: l.id, level: l.level, message: l.message, createdAt: l.created_at })),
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
    throw new HttpError(409, `Cannot pause a ${t.status} transfer`);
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
    throw new HttpError(409, `Cannot cancel a ${t.status} transfer`);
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

// POST /api/transfers/:id/retry  (failed/cancelled -> queued). Files already copied are skipped.
router.post('/:id/retry', async (req, res) => {
  const t = await getOwned(req);
  if (!['failed', 'cancelled'].includes(t.status)) throw new HttpError(409, 'Only failed or cancelled transfers can be retried');
  await q("UPDATE transfers SET status='queued', finished_at=NULL, last_error=NULL, errors_count=0 WHERE id=? AND status IN ('failed','cancelled')", [t.id]);
  await enqueueTransfer(t.id);
  res.json({ ok: true });
});

// DELETE /api/transfers/:id  (history cleanup, finished transfers only)
router.delete('/:id', async (req, res) => {
  const t = await getOwned(req);
  if (ACTIVE.includes(t.status)) throw new HttpError(409, 'Cancel the transfer before deleting it');
  await q('DELETE FROM transfers WHERE id=?', [t.id]);
  res.json({ ok: true });
});

export default router;
