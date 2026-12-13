import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Root is site/. The repo's data/ folder is served/copied as the public dir,
// so ./catalog.json, ./build.json, ./prices/latest.json etc. exist at runtime.
export default defineConfig({
  root: here('.'),
  base: './',
  publicDir: here('../data'),
  server: { fs: { allow: [here('..')] } },
  build: { outDir: here('./dist'), emptyOutDir: true, target: 'es2022' },
});
