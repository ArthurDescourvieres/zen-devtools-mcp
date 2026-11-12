// Signs the extension on addons.mozilla.org (unlisted channel) so Zen can
// install it permanently. Stages extension/ plus the snapshot bundle, the same
// files build-extension.mjs packs, then runs `web-ext sign`.
//
// Credentials come from WEB_EXT_API_KEY (JWT issuer) and WEB_EXT_API_SECRET
// (JWT secret), read from the environment or from a .env file at the repo root.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const WEB_EXT = 'web-ext@10.8.0';
// web-ext keeps this file to resume an upload; it must survive restaging.
const KEEP = new Set(['.amo-upload-uuid']);
const SKIP = new Set(['.amo-upload-uuid', 'web-ext-artifacts']);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(root, 'extension');
const bundle = join(root, 'dist', 'snapshot.injected.global.js');
const stageDir = join(root, 'dist', 'extension-signing');
const artifactsDir = join(root, 'dist', 'signed');

const envFile = join(root, '.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const missing = ['WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'].filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Missing ${missing.join(' and ')}.`);
  console.error('Put them in .env at the repo root (JWT issuer and JWT secret from');
  console.error('https://addons.mozilla.org/developers/addon/api/key/), for example:');
  console.error('  WEB_EXT_API_KEY=user:12345678:123');
  console.error('  WEB_EXT_API_SECRET=...');
  process.exit(1);
}

if (!existsSync(bundle)) {
  console.error(`Missing ${relative(root, bundle)}. Run \`npm run build\` first.`);
  process.exit(1);
}

mkdirSync(stageDir, { recursive: true });
for (const name of readdirSync(stageDir)) {
  if (!KEEP.has(name)) {
    rmSync(join(stageDir, name), { recursive: true, force: true });
  }
}
for (const name of readdirSync(sourceDir)) {
  if (!SKIP.has(name)) {
    cpSync(join(sourceDir, name), join(stageDir, name), { recursive: true });
  }
}
cpSync(bundle, join(stageDir, 'snapshot.injected.global.js'));

const { version } = JSON.parse(readFileSync(join(stageDir, 'manifest.json'), 'utf8'));
console.log(`Signing Claude Bridge for Zen ${version} (unlisted).`);
console.log('AMO accepts each version only once: bump extension/manifest.json for a new upload.');

const result = spawnSync(
  'npx',
  [
    '--yes',
    WEB_EXT,
    'sign',
    '--channel=unlisted',
    `--source-dir=${stageDir}`,
    `--artifacts-dir=${artifactsDir}`,
  ],
  { stdio: 'inherit', shell: process.platform === 'win32', env: process.env }
);

if (result.status === 0) {
  console.log(`Signed file in ${relative(root, artifactsDir)} — drag it into Zen to install it.`);
}
process.exit(result.status ?? 1);
