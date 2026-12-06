import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev the browser talks to :5173 only; /api is proxied to the Node API on :4000,
// so cookies and the Google OAuth redirect URI work the same way as in production.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:4000' },
  },
});
