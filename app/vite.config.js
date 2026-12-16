import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Production target: webOS 6.0 (Chromium 87) through webOS 24/25.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'chrome87',
    minify: 'esbuild',
    sourcemap: false,
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
  esbuild: {
    target: 'chrome87',
  },
});
