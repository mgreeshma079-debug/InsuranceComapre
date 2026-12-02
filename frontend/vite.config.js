import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The SPA only ever talks to the gateway (same-origin via this proxy, so the refresh cookie stays first-party).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } },
  },
});
