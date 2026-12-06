import { Router } from 'express';
import { q } from '../db.js';
import { decrypt } from '../crypto.js';
import { PHOTOS_PICKER_SCOPE, freshAccessToken } from '../google.js';
import { HttpError } from '../util.js';

const router = Router();
const PICKER_BASE = 'https://photospicker.googleapis.com/v1';

async function getPhotosAccess(req) {
  const accountId = Number(req.params.accountId);
  const [acc] = await q('SELECT * FROM google_accounts WHERE id=? AND user_id=?', [accountId, req.user.id]);
  if (!acc) throw new HttpError(404, 'Google account not found');
  if (!(acc.scope || '').split(' ').includes(PHOTOS_PICKER_SCOPE)) {
    throw new HttpError(403, 'This Google account does not have Google Photos permission. Reconnect it on the Accounts page.');
  }
  const { accessToken } = await freshAccessToken(decrypt(acc.refresh_token_enc));
  return { acc, accessToken };
}

async function pickerFetch(url, accessToken, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Google Photos Picker API error (${res.status})`;
    if (res.status === 403 && msg.toLowerCase().includes('disabled')) {
      throw new HttpError(403, 'Google Photos Picker API is not enabled in Google Cloud Console. Enable "Google Photos Picker API" and try again.');
    }
    throw new HttpError(res.status >= 400 && res.status < 500 ? res.status : 502, msg);
  }
  return data;
}

export async function listSessionMediaItems(sessionId, accessToken, maxItems = 5000) {
  const items = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ sessionId, pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await pickerFetch(`${PICKER_BASE}/mediaItems?${params}`, accessToken);
    for (const m of data.mediaItems || []) {
      const mf = m.mediaFile || {};
      if (!mf.baseUrl) continue;
      items.push({
        id: m.id,
        type: m.type || 'PHOTO',
        filename: mf.filename || `${m.id}${m.type === 'VIDEO' ? '.mp4' : '.jpg'}`,
        mimeType: mf.mimeType || (m.type === 'VIDEO' ? 'video/mp4' : 'image/jpeg'),
        baseUrl: mf.baseUrl,
        done: false,
      });
      if (items.length >= maxItems) return items;
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return items;
}

// POST /api/photos/:accountId/sessions - create a Google Photos Picker session
router.post('/:accountId/sessions', async (req, res) => {
  const { accessToken } = await getPhotosAccess(req);
  const data = await pickerFetch(`${PICKER_BASE}/sessions`, accessToken, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  res.json({
    sessionId: data.id,
    pickerUri: data.pickerUri,
    pollingConfig: data.pollingConfig || null,
    expireTime: data.expireTime || null,
  });
});

// GET /api/photos/:accountId/sessions/:sessionId - poll selection status & list items when ready
router.get('/:accountId/sessions/:sessionId', async (req, res) => {
  const { accessToken } = await getPhotosAccess(req);
  const sessionId = String(req.params.sessionId);
  const data = await pickerFetch(`${PICKER_BASE}/sessions/${encodeURIComponent(sessionId)}`, accessToken);

  if (!data.mediaItemsSet) {
    return res.json({
      mediaItemsSet: false,
      pollingConfig: data.pollingConfig || null,
    });
  }

  const items = await listSessionMediaItems(sessionId, accessToken);
  res.json({
    mediaItemsSet: true,
    count: items.length,
    items,
  });
});

// DELETE /api/photos/:accountId/sessions/:sessionId - clean up session
router.delete('/:accountId/sessions/:sessionId', async (req, res) => {
  const { accessToken } = await getPhotosAccess(req);
  const sessionId = String(req.params.sessionId);
  await pickerFetch(`${PICKER_BASE}/sessions/${encodeURIComponent(sessionId)}`, accessToken, { method: 'DELETE' }).catch(() => {});
  res.json({ ok: true });
});

export default router;

