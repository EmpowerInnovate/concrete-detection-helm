// npm run use <profile>   - make <profile> the active account profile for BOTH repos
// npm run use             - show the active profile and the ones that exist
//
// The active profile lives in the infra repo (its e2e/.profile), so the cluster and the app deploy
// always use the same account. This runs the infra repo's own `npm run use` script.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const line = (text, key) => text.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim() ?? '';
const shared = read(path.join(root, '.env')) || read(path.join(root, '.env.example'));
const raw = (process.env.INFRA_E2E_DIR ?? line(shared, 'INFRA_E2E_DIR')).replace(/^["']|["']$/g, '');
const dir = raw ? path.resolve(raw.replace(/^~(?=$|\/)/, process.env.HOME ?? '~')) : '';
const script = dir && path.join(dir, 'scripts', 'use-profile.mjs');

if (!script || !fs.existsSync(script)) {
  console.error(
    `Can't find the infra repo's profile switcher (${script || 'INFRA_E2E_DIR is not set'}).\n` +
      'Set INFRA_E2E_DIR in e2e/.env to the infra repo\'s e2e folder, or run the command there.',
  );
  process.exit(1);
}
const r = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: 'inherit', cwd: dir });
if (r.status === 0 && process.argv[2]) console.log('npm run deploy:gke / deploy:eks / deploy:aks / deploy:do in this repo now use it too.');
process.exit(r.status ?? 1);
