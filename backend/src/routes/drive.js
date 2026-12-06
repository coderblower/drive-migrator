import { Router } from 'express';
import { q } from '../db.js';
import { driveClientFor } from '../google.js';
import { HttpError, ID_RE } from '../util.js';

const router = Router();
const FOLDER_MIME = 'application/vnd.google-apps.folder';

async function getDrive(req) {
  const id = Number(req.params.accountId);
  const [acc] = await q('SELECT * FROM google_accounts WHERE id=? AND user_id=?', [id, req.user.id]);
  if (!acc) throw new HttpError(404, 'Account not found');
  return driveClientFor(acc);
}

function mapGoogleError(e) {
  if (e instanceof HttpError) return e;
  const msg = String(e?.message || '');
  if (msg.includes('invalid_grant')) {
    return new HttpError(409, 'Google authorization expired or was revoked. Please reconnect this account.', 'reauth');
  }
  if (e?.code === 404) return new HttpError(404, 'Folder not found, or this account has no access to it');
  if (e?.code === 403) return new HttpError(403, 'Google denied access to this folder');
  if (e?.code === 429) return new HttpError(429, 'Google API rate limit reached. Try again in a moment.');
  return e;
}

const guard = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    throw mapGoogleError(e);
  }
};

// GET /api/drive/:accountId/shared-drives
router.get(
  '/:accountId/shared-drives',
  guard(async (req, res) => {
    const drive = await getDrive(req);
    const out = [];
    let pageToken;
    do {
      const r = await drive.drives.list({ pageSize: 100, pageToken, fields: 'nextPageToken, drives(id,name)' });
      out.push(...(r.data.drives || []));
      pageToken = r.data.nextPageToken;
    } while (pageToken && out.length < 500);
    res.json({ drives: out.map((d) => ({ id: d.id, name: d.name })) });
  }),
);

// GET /api/drive/:accountId/folders?parent=root|shared-with-me|<id>&driveId=<id>&pageToken=
router.get(
  '/:accountId/folders',
  guard(async (req, res) => {
    const parent = String(req.query.parent || 'root');
    const driveId = req.query.driveId ? String(req.query.driveId) : null;
    const pageToken = req.query.pageToken ? String(req.query.pageToken) : undefined;

    if (parent !== 'shared-with-me' && !ID_RE.test(parent)) throw new HttpError(400, 'Invalid parent');
    if (driveId && !ID_RE.test(driveId)) throw new HttpError(400, 'Invalid driveId');

    let query = `mimeType='${FOLDER_MIME}' and trashed=false`;
    query += parent === 'shared-with-me' ? ' and sharedWithMe=true' : ` and '${parent}' in parents`;

    const params = {
      q: query,
      pageSize: 200,
      pageToken,
      orderBy: 'name_natural',
      fields: 'nextPageToken, files(id,name,driveId)',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    };
    if (driveId) {
      params.corpora = 'drive';
      params.driveId = driveId;
    }

    const drive = await getDrive(req);
    const r = await drive.files.list(params);
    res.json({
      folders: (r.data.files || []).map((f) => ({ id: f.id, name: f.name, driveId: f.driveId || driveId || null })),
      nextPageToken: r.data.nextPageToken || null,
    });
  }),
);

// POST /api/drive/:accountId/folders  { name, parent, driveId }
router.post(
  '/:accountId/folders',
  guard(async (req, res) => {
    const { name, parent = 'root', driveId = null } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.length > 255) throw new HttpError(400, 'Folder name is required');
    if (!ID_RE.test(parent)) throw new HttpError(400, 'Choose a real folder to create it in');
    if (driveId && !ID_RE.test(driveId)) throw new HttpError(400, 'Invalid driveId');

    const drive = await getDrive(req);
    const r = await drive.files.create({
      requestBody: { name: name.trim(), mimeType: FOLDER_MIME, parents: [parent] },
      supportsAllDrives: true,
      fields: 'id,name,driveId',
    });
    res.status(201).json({
      folder: { id: r.data.id, name: r.data.name, driveId: r.data.driveId || driveId || null },
    });
  }),
);

export default router;
