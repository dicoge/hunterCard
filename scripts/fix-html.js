/**
 * Post-build script: injects PWA meta tags into Expo's generated index.html
 * and copies public assets to dist/
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { copyDatabaseFile, resolveStoreMvpFromEnv } from './lib/store-mvp-sanitize.mjs';
import { publishNativeCatalog } from './lib/native-catalog-publish.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '../dist');
const publicDir = path.join(__dirname, '../public');

// Store MVP web exports must fail closed: the shipped database.json is sanitized
// so forbidden advanced fields never reach the client (CR DIC-913 #1). Under
// DIC-1380 the fail-closed rule extends to Web Production — unset / blank /
// malformed EXPO_PUBLIC_STORE_MVP now resolves to ON so a deploy profile that
// forgets the define ships the sanitized dataset instead of leaking advanced
// fields. This matches the runtime resolver in `src/config/releaseFlags.ts`.
// Web Develop / Staging / local `expo start --web` must set
// `EXPO_PUBLIC_STORE_MVP=0` explicitly to keep the full dataset.
const STORE_MVP = resolveStoreMvpFromEnv();
console.log(`[fix-html] Store MVP: ${STORE_MVP ? 'ON (sanitized)' : 'OFF (full dataset)'} — EXPO_PUBLIC_STORE_MVP=${JSON.stringify(process.env.EXPO_PUBLIC_STORE_MVP ?? null)}`);

// Read the generated index.html
const htmlPath = path.join(distDir, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf-8');

// Copy manifest.json to dist
fs.copyFileSync(
  path.join(publicDir, 'manifest.json'),
  path.join(distDir, 'manifest.json')
);

// Add type="module" to all bundle script tags (fixes import.meta outside module error)
html = html.replace(
  /<script\s+src="(\/_expo\/static\/js\/web\/.*?)"\s+defer><\/script>/g,
  '<script type="module" src="$1" defer></script>'
);

// DIC-1140 blocker #3: the sanitizing database copy MUST run on every branch.
// Previously this call lived inside the "manifest already present" branch and
// wasn't reached when Expo's index.html lacked <manifest>. Even when it did
// run, scripts/copy-assets.js later byte-copied the RAW data/database.json on
// top of the sanitized artifact — so `_rawPricesArchive` leaked to every card
// and 28 cards carried errata labels in the shipped bytes. Hoisting the
// sanitize call above the branch AND deleting the database copy from
// copy-assets.js makes fix-html.js the SOLE producer of
// dist/data/database.json; copy-assets.js now fails closed if that file is
// missing at run time.
{
  const dbSource = path.join(__dirname, '..', 'data', 'database.json');
  const dbDest = path.join(distDir, 'data', 'database.json');
  if (fs.existsSync(dbSource)) {
    const { sanitized } = copyDatabaseFile(dbSource, dbDest, STORE_MVP);
    console.log(
      `  ✅ database.json → dist/data/database.json (${sanitized ? 'Store MVP sanitized' : 'internal-audit stripped'})`,
    );
  } else {
    console.log('  ⚠️ database.json not found, skipping');
  }
  const seriesDbSource = path.join(__dirname, '..', 'data', 'series-names.json');
  const seriesDbDest = path.join(distDir, 'data', 'series-names.json');
  if (fs.existsSync(seriesDbSource)) {
    fs.mkdirSync(path.dirname(seriesDbDest), { recursive: true });
    fs.copyFileSync(seriesDbSource, seriesDbDest);
    console.log('  ✅ series-names.json → dist/data/series-names.json');
  } else {
    console.log('  ⚠️ series-names.json not found, skipping');
  }
}

// Remote native catalog (2026-11-06): immutable sanitizeDatabase(canonical) +
// series-names assets, then the manifest LAST. Always sanitized, independent of
// the web Store MVP profile; a forbidden field fails the build. The stable legacy
// /data/database.json and /data/series-names.json above are unchanged.
{
  const dbSource = path.join(__dirname, '..', 'data', 'database.json');
  const namesSource = path.join(__dirname, '..', 'data', 'series-names.json');
  if (fs.existsSync(dbSource) && fs.existsSync(namesSource)) {
    const artSource=path.join(__dirname,'..','data','local-art-robust-index.json');
    const manifest = publishNativeCatalog({ canonicalPath: dbSource, seriesNamesPath: namesSource, artworkIndexPath:fs.existsSync(artSource)?artSource:undefined, distDir });
    console.log(
      `  ✅ native catalog ${manifest.revision} (${manifest.cardCount} cards, data observed ${manifest.dataObservedAt}) → dist/data/catalog/`,
    );
  } else {
    console.log('  ⚠️ native catalog not published: canonical database or series names missing');
  }
}

// If manifest link already exists (public/index.html has it), skip re-adding
if (html.includes('manifest')) {
  console.log('PWA meta tags already present, skipping injection.');
  // Save the HTML (type=module fix applied above)
  fs.writeFileSync(htmlPath, html, 'utf-8');
  console.log('Script tags fixed (type=module added).');
  process.exit(0);
}

// Inject PWA meta tags and Apple-specific tags before </head>
const pwaTags = `
    <!-- PWA -->
    <link rel="manifest" href="/manifest.json" />
    <meta name="theme-color" content="#ffffff" />
    
    <!-- iOS Safari PWA meta tags -->
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="HoloHunter" />
    <link rel="apple-touch-icon" href="/favicon.ico" />
  `;

html = html.replace('</head>', pwaTags + '\n  </head>');
fs.writeFileSync(htmlPath, html, 'utf-8');
console.log('PWA meta tags injected into dist/index.html');
