import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ isSsrBuild }) => ({
  root: path.join(project, 'src/web'),
  plugins: [react()],
  appType: 'custom',
  publicDir: false,
  build: {
    outDir: path.join(project, isSsrBuild ? 'dist/web/server' : 'dist/web/client'),
    // 各自仅清理自己的子目录；后端 CommonJS 产物不能被 Vite 删除。
    emptyOutDir: true,
    manifest: !isSsrBuild,
    ssr: isSsrBuild ? path.join(project, 'src/web/entry-server.tsx') : undefined,
    rollupOptions: isSsrBuild ? { input: path.join(project, 'src/web/entry-server.tsx'), output: { format: 'es', entryFileNames: 'entry-server.mjs' } } : undefined,
  },
}));
