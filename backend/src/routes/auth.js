import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { q } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../util.js';
import { setAuthCookie, clearAuthCookie, requireAuth } from '../auth.js';

const router = Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again later.' },
});

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Used to keep login timing similar when the email does not exist
const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5uJ0n3QY7K0p5k8m8Zl3E1b9tXr7m1G';

async function userCount() {
  const [{ c }] = await q('SELECT COUNT(*) AS c FROM users');
  return Number(c);
}

router.get('/config', async (_req, res) => {
  res.json({ allowRegistration: config.allowRegistration || (await userCount()) === 0 });
});

router.post('/register', limiter, async (req, res) => {
  const { email, password, name } = req.body || {};
  if (typeof email !== 'string' || !EMAIL_RE.test(email) || email.length > 255) {
    throw new HttpError(400, 'A valid email is required');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'Password must be 8-128 characters');
  }
  const count = await userCount();
  if (!config.allowRegistration && count > 0) throw new HttpError(403, 'Registration is disabled');

  const hash = await bcrypt.hash(password, 12);
  const role = count === 0 ? 'admin' : 'user'; // first user is the admin
  let result;
  try {
    result = await q('INSERT INTO users (email, password_hash, name, role) VALUES (?,?,?,?)', [
      email.trim().toLowerCase(),
      hash,
      typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : null,
      role,
    ]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'This email is already registered');
    throw e;
  }
  const user = { id: result.insertId, email: email.trim().toLowerCase(), name: name || null, role };
  setAuthCookie(res, user);
  res.status(201).json({ user: publicUser(user) });
});

router.post('/login', limiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new HttpError(400, 'Email and password are required');
  }
  const [user] = await q('SELECT * FROM users WHERE email=?', [email.trim().toLowerCase()]);
  const ok = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Invalid email or password');
  setAuthCookie(res, user);
  res.json({ user: publicUser(user) });
});

router.post('/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  const [user] = await q('SELECT id, email, name, role FROM users WHERE id=?', [req.user.id]);
  if (!user) throw new HttpError(401, 'Account no longer exists');
  res.json({ user: publicUser(user) });
});

export default router;
