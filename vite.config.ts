import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/web',
  base: '/',
  plugins: [react()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          reactflow: ['@xyflow/react'],
          elk: ['elkjs/lib/elk.bundled.js'],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      // Only the three real API routes (an optional query string is allowed; the key is tested
      // against the full request URL). Vite's root is src/web, so the source module
      // src/web/api/client.ts is served at /api/client.ts and must not be proxied
      // (a bare '/api' prefix sent it to the backend, which answered 404 and broke dev mode).
      '^/api/(snapshot|events|history)(\\?.*)?$': {
        target: 'http://127.0.0.1:3461',
        // Dev-only convenience: the loopback guard accepts only the listening port in Host.
        changeOrigin: true,
      },
    },
  },
});
