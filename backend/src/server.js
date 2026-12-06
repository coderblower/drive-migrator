import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { requireAuth } from './auth.js';
import { HttpError } from './util.js';
import authRoutes from './routes/auth.js';
import accountRoutes, { oauthCallback } from './routes/accounts.js';
import driveRoutes from './routes/drive.js';
import photosRoutes from './routes/photos.js';
import transferRoutes from './routes/transfers.js';

const app = express();
app.set('trust proxy', 1); // behind nginx
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Google redirects the browser here; identity comes from the signed `state`, not a cookie
app.get('/api/oauth/google/callback', oauthCallback);

app.use('/api/auth', authRoutes);
app.use('/api/accounts', requireAuth, accountRoutes);
app.use('/api/drive', requireAuth, driveRoutes);
app.use('/api/photos', requireAuth, photosRoutes);
app.use('/api/transfers', requireAuth, transferRoutes);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(config.port, () => console.log(`API listening on :${config.port}`));
