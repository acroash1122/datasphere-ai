import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.DATASPHERE_API_PROXY || 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
  // ── Vitest ──────────────────────────────────────────────
  test: {
    // Bound concurrent jsdom/Recharts imports on development and CI machines.
    minWorkers: 1,
    maxWorkers: 2,
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.js'],
    include: ['src/**/*.test.{js,jsx}'],
    css: false,
  },
});
