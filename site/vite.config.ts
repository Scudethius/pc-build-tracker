import { defineConfig, type Plugin } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The public dir is the repo's data/ folder, so app icons and the web manifest live in site/public-icons/
// and are copied to the site root by this tiny plugin (served from memory in dev).
const ICON_DIR = here('./public-icons');
const TYPES: Record<string, string> = { png: 'image/png', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
function appIcons(): Plugin {
  const files = () => readdirSync(ICON_DIR).filter(f => /\.(png|svg|webmanifest)$/.test(f));
  return {
    name: 'optirig-app-icons',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = (req.url ?? '').split('?')[0]!.split('/').pop() ?? '';
        if (!files().includes(name)) return next();
        res.setHeader('Content-Type', TYPES[name.split('.').pop()!] ?? 'application/octet-stream');
        res.end(readFileSync(`${ICON_DIR}/${name}`));
      });
    },
    generateBundle() {
      for (const f of files()) this.emitFile({ type: 'asset', fileName: f, source: readFileSync(`${ICON_DIR}/${f}`) });
    },
  };
}

// Root is site/. The repo's data/ folder is served/copied as the public dir,
// so ./catalog.json, ./build.json, ./prices/latest.json etc. exist at runtime.
export default defineConfig({
  root: here('.'),
  base: './',
  publicDir: here('../data'),
  plugins: [appIcons()],
  server: { fs: { allow: [here('..')] } },
  build: { outDir: here('./dist'), emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 700 },
});
