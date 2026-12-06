import { OAuth2Client } from 'google-auth-library';
import { drive } from '@googleapis/drive';
import { config } from './config.js';
import { decrypt } from './crypto.js';
import { HttpError } from './util.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const PHOTOS_PICKER_SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
export const SCOPES = ['openid', 'email', 'profile', DRIVE_SCOPE, PHOTOS_PICKER_SCOPE];

export function newOAuthClient() {
  const { clientId, clientSecret } = config.google;
  if (!clientId || !clientSecret) {
    throw new HttpError(500, 'Google OAuth is not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).');
  }
  return new OAuth2Client(clientId, clientSecret, `${config.publicUrl}/api/oauth/google/callback`);
}

export function buildAuthUrl(state) {
  return newOAuthClient().generateAuthUrl({
    access_type: 'offline', // we need a refresh token
    prompt: 'select_account consent', // let the user pick account B, and always return a refresh token
    scope: SCOPES,
    state,
  });
}

export function driveClientFor(account) {
  const auth = newOAuthClient();
  auth.setCredentials({ refresh_token: decrypt(account.refresh_token_enc) });
  return drive({ version: 'v3', auth });
}

// Fetch a real short-lived access token before spawning rclone (rclone 1.76+ drops refresh_token if access_token is empty)
export async function freshAccessToken(refreshToken) {
  const auth = newOAuthClient();
  auth.setCredentials({ refresh_token: refreshToken });
  const { token } = await auth.getAccessToken();
  if (!token) throw new Error('Could not obtain Google access token');
  const expiryMs = auth.credentials.expiry_date || Date.now() + 55 * 60 * 1000;
  return {
    accessToken: token,
    expiry: new Date(expiryMs).toISOString(),
  };
}

export async function revokeToken(refreshToken) {
  try {
    await newOAuthClient().revokeToken(refreshToken);
  } catch {
    // best effort: token may already be revoked
  }
}
