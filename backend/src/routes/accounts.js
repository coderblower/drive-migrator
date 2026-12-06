import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { q } from '../db.js';
import { config } from '../config.js';
import { encrypt, decrypt } from '../crypto.js';
import { HttpError } from '../util.js';
import { DRIVE_SCOPE, PHOTOS_PICKER_SCOPE, buildAuthUrl, newOAuthClient, revokeToken } from '../google.js';

const router = Router();

// GET /api/accounts - connected Google accounts of the current user
router.get('/', async (req, res) => {
  const rows = await q(
    'SELECT id, email, name, picture, scope, created_at FROM google_accounts WHERE user_id=? ORDER BY id',
    [req.user.id],
  );
  res.json({
    accounts: rows.map((r) => ({
      id: r.id,
      email: r.email,
      name: r.name,
      picture: r.picture,
      hasPhotosScope: (r.scope || '').split(' ').includes(PHOTOS_PICKER_SCOPE),
      createdAt: r.created_at,
    })),
  });
});

// POST /api/accounts/connect-url - start the Google OAuth flow
router.post('/connect-url', async (req, res) => {
  const state = jwt.sign({ uid: req.user.id, purpose: 'gdrive-connect' }, config.jwtSecret, {
    expiresIn: '10m',
  });
  res.json({ url: buildAuthUrl(state) });
});

// DELETE /api/accounts/:id - disconnect and revoke
router.delete('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const [acc] = await q('SELECT * FROM google_accounts WHERE id=? AND user_id=?', [id, req.user.id]);
  if (!acc) throw new HttpError(404, 'Account not found');

  const [{ c }] = await q(
    `SELECT COUNT(*) AS c FROM transfers
     WHERE (source_account_id=? OR dest_account_id=?) AND status IN ('queued','running','paused')`,
    [id, id],
  );
  if (Number(c) > 0) {
    throw new HttpError(409, 'This account has active transfers. Cancel or finish them first.');
  }

  await q('DELETE FROM google_accounts WHERE id=?', [id]);
  await revokeToken(decrypt(acc.refresh_token_enc));
  res.json({ ok: true });
});

// GET /api/oauth/google/callback - Google redirects here (no session cookie needed, state is signed)
export async function oauthCallback(req, res) {
  const back = (query) => res.redirect(`${config.publicUrl}/accounts?${query}`);
  const { code, state, error } = req.query;

  if (error) return back(`error=${encodeURIComponent(String(error))}`);

  let uid;
  try {
    const payload = jwt.verify(String(state), config.jwtSecret);
    if (payload.purpose !== 'gdrive-connect') throw new Error('bad purpose');
    uid = payload.uid;
  } catch {
    return back('error=invalid_state');
  }

  try {
    const client = newOAuthClient();
    const { tokens } = await client.getToken(String(code));
    if (!tokens.refresh_token) return back('error=no_refresh_token');
    if (!(tokens.scope || '').split(' ').includes(DRIVE_SCOPE)) return back('error=drive_scope_missing');

    const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }).then((r) => r.json());
    if (!info.sub || !info.email) return back('error=oauth_failed');

    await q(
      `INSERT INTO google_accounts (user_id, google_id, email, name, picture, refresh_token_enc, scope)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE email=VALUES(email), name=VALUES(name), picture=VALUES(picture),
         refresh_token_enc=VALUES(refresh_token_enc), scope=VALUES(scope)`,
      [uid, info.sub, info.email, info.name || null, info.picture || null, encrypt(tokens.refresh_token), tokens.scope || null],
    );
    back(`connected=${encodeURIComponent(info.email)}`);
  } catch (e) {
    console.error('OAuth callback failed:', e.message);
    back('error=oauth_failed');
  }
}

export default router;
