import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the app from /<repo-name>/ ; the deploy workflow sets VITE_BASE.
  base: process.env.VITE_BASE || '/',
  resolve: {
    alias: {
      // The order state machine + pricing are PURE modules shared with the backend:
      // one source of truth for business rules (the UI only uses them for display / demo mode).
      '@domain': fileURLToPath(new URL('../server/src/modules/orders/domain', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    fs: { allow: ['..'] },
    // Same-origin in development: the refresh cookie and CORS just work.
    proxy: { '/api': 'http://localhost:4000' },
  },
  test: { environment: 'node' },
});
