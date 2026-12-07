// Builds the PWA into dist/:
//   dist/assets/app-[hash].js|css (+ .map), dist/index.html, dist/manifest.webmanifest,
//   dist/sw.js (versioned, with precache list), web/public/** copied (icons, ...).
// Usage: node scripts/build.ts [--watch]
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { iconsMissing, makeIcons } from './make-icons.ts';

const ROOT = resolve(import.meta.dirname, '..');
const WEB = join(ROOT, 'web');
const PUBLIC = join(WEB, 'public');
// DIST_DIR (dev only) builds elsewhere, so parallel checks do not overwrite each other's dist/.
const DIST = process.env.DIST_DIR ? resolve(process.env.DIST_DIR) : join(ROOT, 'dist');
const ASSETS = join(DIST, 'assets');
const watchMode = process.argv.includes('--watch');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };

// Must match --bg (light/dark) and --accent in web/src/styles/tokens.css.
export const THEME = { light: '#F3F1EC', dark: '#161514', accent: '#3E5C86' };

function manifest(): Record<string, unknown> {
  return {
    name: 'Financiën',
    short_name: 'Financiën',
    description: 'Persoonlijk financieel overzicht',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: THEME.light,
    theme_color: THEME.light,
    lang: 'nl',
    dir: 'ltr',
    categories: ['finance'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

/**
 * Content hash of everything that goes into the bundle. Used as the build id instead of a timestamp,
 * so rebuilding unchanged sources yields byte-identical assets (same hashes, same SW version) and
 * installed apps are not told about a "new version" that is not new.
 */
function sourceHash(): string {
  const hash = createHash('sha256');
  const inputs = [...listFiles(join(WEB, 'src')), ...listFiles(join(ROOT, 'shared')), join(ROOT, 'package-lock.json')]
    .filter((p) => existsSync(p))
    .sort();
  for (const p of inputs) hash.update(relative(ROOT, p)).update('\0').update(readFileSync(p)).update('\0');
  return hash.digest('hex').slice(0, 10);
}

function buildOptions(): esbuild.BuildOptions {
  return {
    entryPoints: [
      { in: join(WEB, 'src', 'main.tsx'), out: 'app' },
      { in: join(WEB, 'src', 'styles', 'index.css'), out: 'app' },
    ],
    absWorkingDir: ROOT,
    outdir: ASSETS,
    entryNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    bundle: true,
    minify: true,
    sourcemap: 'linked',
    target: ['safari16'],
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    metafile: true,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
    define: {
      'process.env.NODE_ENV': '"production"',
      __APP_VERSION__: JSON.stringify(pkg.version),
      __APP_BUILD__: JSON.stringify(sourceHash()),
    },
  };
}

/** Find the hashed JS and CSS outputs (paths relative to dist/, with a leading slash). */
function outputsFrom(meta: esbuild.Metafile): { js: string; css: string; files: string[] } {
  let js = '';
  let css = '';
  const files: string[] = [];
  for (const [out, info] of Object.entries(meta.outputs)) {
    const rel = '/' + relative(DIST, resolve(ROOT, out)).split(sep).join('/');
    files.push(rel);
    if (out.endsWith('.map')) continue;
    if (info.entryPoint?.endsWith('main.tsx') && out.endsWith('.js')) js = rel;
    if (out.endsWith('.css') && (info.entryPoint?.endsWith('index.css') || !css)) css = rel;
  }
  if (!js || !css) throw new Error(`build: could not find app outputs in metafile (js=${js} css=${css})`);
  return { js, css, files };
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

/** Everything after esbuild: html, manifest, public files, service worker, cleanup. */
function finish(meta: esbuild.Metafile): void {
  const { js, css, files } = outputsFrom(meta);

  // index.html with hashed asset references
  const template = readFileSync(join(WEB, 'index.html'), 'utf8');
  if (!template.includes('<!--APP_CSS-->') || !template.includes('<!--APP_JS-->')) {
    throw new Error('web/index.html must contain <!--APP_CSS--> and <!--APP_JS--> placeholders');
  }
  const html = template
    .replace('<!--APP_CSS-->', `<link rel="stylesheet" href="${css}">`)
    .replace('<!--APP_JS-->', `<script type="module" src="${js}"></script>`)
    .replaceAll('%THEME_LIGHT%', THEME.light)
    .replaceAll('%THEME_DARK%', THEME.dark);
  writeFileSync(join(DIST, 'index.html'), html);

  const manifestJson = JSON.stringify(manifest(), null, 2);
  writeFileSync(join(DIST, 'manifest.webmanifest'), manifestJson);

  // Static files (icons, robots.txt, ...)
  if (existsSync(PUBLIC)) cpSync(PUBLIC, DIST, { recursive: true });
  const publicFiles = listFiles(PUBLIC).map((p) => '/' + relative(PUBLIC, p).split(sep).join('/'));

  // Service worker: precache shell + hashed assets + manifest + icons (no source maps)
  const precache = [
    '/index.html',
    '/manifest.webmanifest',
    js,
    css,
    ...publicFiles.filter((f) => f.startsWith('/icons/')),
  ];
  const swTemplate = readFileSync(join(WEB, 'sw.js'), 'utf8');
  const hash = createHash('sha256');
  hash.update(html).update(manifestJson).update(swTemplate);
  for (const f of precache) hash.update(f);
  for (const f of publicFiles) hash.update(readFileSync(join(PUBLIC, f)));
  const version = hash.digest('hex').slice(0, 12);
  if (!swTemplate.includes("'__VERSION__'") || !swTemplate.includes('/*__PRECACHE__*/[]')) {
    throw new Error("web/sw.js must contain '__VERSION__' and /*__PRECACHE__*/[] placeholders");
  }
  const sw = swTemplate
    .replace("'__VERSION__'", JSON.stringify(version))
    .replace('/*__PRECACHE__*/[]', JSON.stringify(precache));
  writeFileSync(join(DIST, 'sw.js'), sw);

  // Remove hashed assets from previous builds (after the new ones exist, so nothing is ever missing)
  const keep = new Set(files.map((f) => join(DIST, f.slice(1))));
  for (const f of listFiles(ASSETS)) if (!keep.has(f)) rmSync(f);

  console.log(`[build] ${js} ${css} sw=${version} (${precache.length} precached)`);
}

async function main(): Promise<void> {
  if (iconsMissing()) {
    makeIcons();
    console.log('[build] generated icons');
  }
  mkdirSync(ASSETS, { recursive: true });

  if (!watchMode) {
    const result = await esbuild.build(buildOptions());
    finish(result.metafile!);
    return;
  }

  let lastMeta: esbuild.Metafile | null = null;
  const ctx = await esbuild.context({
    ...buildOptions(),
    plugins: [{
      name: 'finish',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length > 0 || !result.metafile) return;
          lastMeta = result.metafile;
          try { finish(result.metafile); } catch (err) { console.error('[build]', err); }
        });
      },
    }],
  });
  await ctx.watch();
  // esbuild only watches the bundle graph; re-run the post steps when the shell files change.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const rerun = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastMeta) {
        try { finish(lastMeta); } catch (err) { console.error('[build]', err); }
      }
    }, 100);
  };
  watch(join(WEB, 'index.html'), rerun);
  watch(join(WEB, 'sw.js'), rerun);
  if (existsSync(PUBLIC)) watch(PUBLIC, { recursive: true }, rerun);
  console.log('[build] watching for changes…');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
