// npm run profile:create            - create the settings files of EVERY profile the infra repo has
// npm run profile:create <name>     - create them for one profile (all four clouds)
// npm run profile:create <name> gcp [aws ...] - only those clouds (e.g. a GCP-only profile like staging)
//
// Same layout as the infra repo (see PROFILES.md):
//   .env.<profile>           shared Helm settings (GitHub repo, image tag, TLS, ...)
//   .env.<profile>.<cloud>   one cloud's Helm settings, for all four clouds (domain, build images, ...)   cloud = gcp | aws | azure | do
//
// Existing files are never overwritten. Values are never printed.
// Account values (project, cluster, region, subscription, keys, tokens) stay EMPTY on purpose: they come
// from the infra repo's profile, so they can never point at another account. DOMAIN starts empty
// (= <ip>.sslip.io); set it per profile, because a domain belongs to one account's DNS.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUDS = ['gcp', 'aws', 'azure', 'do'];
// Per account: filled from the infra repo, or set per profile by hand (DOMAIN, DNS_DO_TOKEN).
const ACCOUNT_KEYS = new Set([
  'GCP_PROJECT_ID', 'CLUSTER_NAME', 'GCP_CLUSTER_ZONE', 'GCP_SA_ID', 'GCP_SA_KEY_FILE',
  'AWS_CLUSTER_NAME', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
  'AZ_CLUSTER_NAME', 'AZ_SUBSCRIPTION_ID', 'AZ_TENANT_ID', 'AZ_CLIENT_ID', 'AZ_CLIENT_SECRET', 'AZ_RESOURCE_GROUP',
  'DO_CLUSTER_NAME', 'DO_TOKEN', 'DOMAIN', 'DNS_DO_TOKEN',
]);
// Never copied: set by the npm commands, or old values the templates replace.
const SKIP_KEYS = new Set(['DEPLOY', 'PROFILE', 'DEPLOY_WORKFLOW_FILE', 'AZ_DNS_LABEL']);

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const pairs = (text) => {
  const out = new Map();
  for (const l of text.split('\n')) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m) out.set(m[1], m[2]);
  }
  return out;
};
const line = (text, key) => pairs(text).get(key)?.trim() ?? '';

// Infra repo: which profiles exist, and which clouds each one has.
const shared = read(path.join(root, '.env')) || read(path.join(root, '.env.example'));
const rawInfra = (process.env.INFRA_E2E_DIR ?? line(shared, 'INFRA_E2E_DIR')).replace(/^["']|["']$/g, '');
const infra = rawInfra ? path.resolve(rawInfra.replace(/^~(?=$|\/)/, process.env.HOME ?? '~')) : '';
const infraProfiles = {};
if (infra && fs.existsSync(infra)) {
  for (const f of fs.readdirSync(infra)) {
    const m = f.match(/^\.env\.([A-Za-z0-9_-]+)(?:\.(gcp|digitalocean|do|azure|aws))?$/);
    if (!m || m[1] === 'example' || CLOUDS.includes(m[1]) || m[1] === 'digitalocean') continue;
    (infraProfiles[m[1]] ??= new Set());
    if (m[2]) infraProfiles[m[1]].add(m[2]);
  }
}

const wanted = (process.argv[2] ?? '').trim();
const ALIASES = { digitalocean: 'do', gke: 'gcp', eks: 'aws', aks: 'azure' };
const onlyClouds = process.argv.slice(3).map((c) => ALIASES[c.toLowerCase()] ?? c.toLowerCase());
const badCloud = onlyClouds.find((c) => !CLOUDS.includes(c));
if (badCloud) {
  console.error(`"${badCloud}" is not a cloud. Use: gcp, aws, azure, do.`);
  process.exit(1);
}
if (wanted && !/^[A-Za-z0-9_-]+$/.test(wanted)) {
  console.error(`"${wanted}": use only letters, digits, "-" and "_".`);
  process.exit(1);
}
const names = wanted ? [wanted] : Object.keys(infraProfiles).sort();
if (!names.length) {
  console.error(
    `No profiles found in the infra repo (${infra || 'INFRA_E2E_DIR is not set'}).\n` +
      'Name one: npm run profile:create <name>',
  );
  process.exit(1);
}
if (wanted && infra && !infraProfiles[wanted]) {
  console.warn(`Note: the infra repo has no profile "${wanted}" yet - deploys stop until it does (PROFILE=${wanted} npm run <cloud>:all there).`);
}

/**
 * The template, with the values of `source` filled in for every key the template has
 * (except account keys and skipped keys, which keep the template's empty value).
 */
function build(template, source, header) {
  const from = pairs(source);
  const body = template
    .split('\n')
    .map((l) => {
      const m = l.match(/^(\s*)([A-Z0-9_]+)(\s*)=(.*)$/);
      if (!m) return l;
      const [, lead, key, sp] = m;
      if (ACCOUNT_KEYS.has(key) || SKIP_KEYS.has(key) || !from.has(key)) return l;
      return `${lead}${key}${sp}=${from.get(key)}`;
    })
    .join('\n');
  return `${header}\n${body}`;
}

let created = 0;
for (const p of names) {
  // Every profile gets all four clouds, unless clouds were named on the command line.
  const clouds = onlyClouds.length ? onlyClouds : CLOUDS;
  console.log(`\nProfile ${p}  (clouds: ${clouds.join(', ')})`);

  const sharedFile = path.join(root, `.env.${p}`);
  if (fs.existsSync(sharedFile)) {
    console.log(`  kept     .env.${p}  (exists)`);
  } else {
    const header = `# Profile ${p}: shared Helm settings. Created by npm run profile:create - edit freely.`;
    fs.writeFileSync(sharedFile, build(read(path.join(root, '.env.example')), read(path.join(root, '.env')), header), { mode: 0o600 });
    console.log(`  created  .env.${p}${fs.existsSync(path.join(root, '.env')) ? '  (your settings from .env, template layout)' : '  (from .env.example)'}`);
    created++;
  }

  for (const c of clouds) {
    const file = path.join(root, `.env.${p}.${c}`);
    if (fs.existsSync(file)) {
      console.log(`  kept     .env.${p}.${c}  (exists)`);
      continue;
    }
    const template = read(path.join(root, `.env.${c}.example`));
    if (!template) {
      console.log(`  skipped  .env.${p}.${c}  (no .env.${c}.example)`);
      continue;
    }
    const header =
      `# Profile ${p}, cloud ${c}: Helm settings. Created by npm run profile:create - edit freely.\n` +
      `# Account values stay empty: they come from the infra repo's profile ${p}. DOMAIN empty = <ip>.sslip.io.`;
    fs.writeFileSync(file, build(template, read(path.join(root, `.env.${c}`)), header), { mode: 0o600 });
    console.log(`  created  .env.${p}.${c}  (DOMAIN empty = <ip>.sslip.io)`);
    created++;
  }
}

console.log(
  `\n${created} file(s) created. Next:\n` +
    '  - to serve on your own domain, set DOMAIN= in .env.<profile>.<cloud> (e.g. .env.mahesh.aws)\n' +
    '  - npm run use <profile>, then npm run deploy:gke | deploy:eks | deploy:aks | deploy:do\n' +
    'The old shared files (.env, .env.gcp, .env.aws, .env.azure, .env.do) are no longer needed once every profile has its own.',
);
