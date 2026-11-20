import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    headers: { 'X-Frame-Options': 'DENY' },
    proxy: { '/api': { target: 'http://127.0.0.1:4317', changeOrigin: true } },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.cloudhand-data/**', '**/.cloudhand/**'] },
  },
  esbuild: { jsx: 'automatic' }
});
