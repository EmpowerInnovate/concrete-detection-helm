import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Settings and account profile - the same model as the infra repo's e2e/ (see its PROFILES.md).
 *
 * ACCOUNT PROFILE (which cloud accounts to deploy to)
 *   One profile = one set of cloud accounts (piyush, mahesh, ...). It is chosen exactly like in the
 *   infra repo, and by default it IS the infra repo's choice, so both repos always use the same account:
 *     1. PROFILE=<name> in front of the command        (this command only)
 *     2. the infra repo's active profile, e2e/.profile  (npm run use <name> - in either repo)
 *   With the infra link set (INFRA_E2E_DIR), a profile is required: a run never guesses the account.
 *
 * SETTINGS FILES (what to deploy and how; first file that exists wins, per layer)
 *   shared:  .env.<profile>  ->  .env  ->  .env.example
 *   cloud:   .env.<profile>.<cloud>  ->  .env.<cloud>  ->  .env.<cloud>.example
 *   Cluster names, regions and credentials are NOT kept here: they come from the infra repo's profile
 *   (lib/infra.ts). So a new account needs no files in this repo - the templates are enough.
 *
 * Precedence: shell / npm command  >  cloud file  >  shared file  >  infra repo (empty values only).
 * Sign-ins (except GitHub, which is shared) and keys are kept per profile in .auth/<profile>/, .secrets/<profile>/.
 */

export type Provider = 'gke' | 'eks' | 'aks' | 'do';
export const PROVIDERS: Provider[] = ['gke', 'eks', 'aks', 'do'];
/** Settings file suffix per provider - the same cloud names the infra repo uses. */
export const CLOUD_OF: Record<Provider, 'gcp' | 'aws' | 'azure' | 'do'> = { gke: 'gcp', eks: 'aws', aks: 'azure', do: 'do' };

const ROOT = path.join(__dirname, '..');
const NAME_RE = /^[A-Za-z0-9_-]+$/;
const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, process.env.HOME ?? '~');
const firstExisting = (...names: string[]) => names.map((n) => path.join(ROOT, n)).find((f) => fs.existsSync(f)) ?? '';
const rawRead = (file: string) => (file && fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {});

/** The infra repo's e2e folder (INFRA_E2E_DIR from the shell or the base shared file), or ''. */
function infraDirFor(base: Record<string, string>): string {
  const raw = (process.env.INFRA_E2E_DIR ?? base.INFRA_E2E_DIR ?? '').trim();
  return raw ? path.resolve(expandHome(raw)) : '';
}

/** Profiles the infra repo has settings for (.env.<name> or .env.<name>.<cloud>). */
export function infraProfiles(dir: string): string[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const names = new Set<string>();
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(/^\.env\.([A-Za-z0-9_-]+)(?:\.(gcp|digitalocean|do|azure|aws))?$/);
    if (m && m[1] !== 'example' && !['gcp', 'digitalocean', 'do', 'azure', 'aws'].includes(m[1])) names.add(m[1]);
  }
  return [...names].sort();
}

// ------------------------------------------------------------------ active profile
const baseShared = rawRead(firstExisting('.env', '.env.example'));
export const INFRA_DIR = infraDirFor(baseShared);
const INFRA_PROFILE_FILE = INFRA_DIR ? path.join(INFRA_DIR, '.profile') : '';

function activeProfile(): { name: string; from: string } {
  const fromEnv = (process.env.PROFILE ?? '').trim();
  if (fromEnv) return { name: fromEnv, from: 'PROFILE=' };
  const fromInfra = INFRA_PROFILE_FILE && fs.existsSync(INFRA_PROFILE_FILE) ? fs.readFileSync(INFRA_PROFILE_FILE, 'utf8').trim() : '';
  return fromInfra ? { name: fromInfra, from: 'infra e2e/.profile (npm run use)' } : { name: '', from: '' };
}

const active = activeProfile();
export const PROFILE = active.name;
/** Where the profile came from, for the banner. */
export const PROFILE_SOURCE = active.from;
if (PROFILE && !NAME_RE.test(PROFILE)) {
  throw new Error(`Profile "${PROFILE}" - use only letters, digits, "-" and "_".`);
}

/** Throws when the infra link is set but no profile is chosen (the infra repo has no default account). */
export function requireProfile(): void {
  if (PROFILE || !INFRA_DIR) return;
  const known = infraProfiles(INFRA_DIR);
  throw new Error(
    'No account profile chosen, so this run would not know which account to deploy to.\n' +
      (known.length ? `  Your profiles: ${known.join(', ')}\n  Choose one:    npm run use ${known[0]}\n` : '  Create one in the infra repo first - see its e2e/PROFILES.md\n') +
      '  Or for one command only: PROFILE=<name> npm run deploy:...',
  );
}

// ------------------------------------------------------------------ settings files
/** Shared settings file in use: .env.<profile>, else .env, else .env.example. */
export const ENV_FILE = firstExisting(...(PROFILE ? [`.env.${PROFILE}`] : []), '.env', '.env.example');
/** A cloud's settings file in use: .env.<profile>.<cloud>, else .env.<cloud>, else .env.<cloud>.example. */
export const cloudEnvFile = (p: Provider) =>
  firstExisting(...(PROFILE ? [`.env.${PROFILE}.${CLOUD_OF[p]}`] : []), `.env.${CLOUD_OF[p]}`, `.env.${CLOUD_OF[p]}.example`);

/** Sign-ins (except GitHub) and keys are kept per profile. */
export const AUTH_DIR = path.join(ROOT, '.auth', PROFILE);
export const SECRETS_DIR = path.join(ROOT, '.secrets', PROFILE);

/** Set by the npm commands (or the shell) - not allowed inside the settings files. */
const COMMAND_ONLY = ['DEPLOY', 'PROFILE'];

function parse(file: string): Record<string, string> {
  if (!file || !fs.existsSync(file)) return {};
  const vars = dotenv.parse(fs.readFileSync(file));
  const bad = COMMAND_ONLY.filter((k) => k in vars);
  if (bad.length) {
    throw new Error(`${path.basename(file)} sets ${bad.join(', ')} - remove it: the npm commands set that themselves.`);
  }
  return vars;
}

/** Shared settings, without touching process.env. */
export const readShared = () => parse(ENV_FILE);
/** A cloud's own settings, without touching process.env. */
export const readCloud = (p: Provider) => parse(cloudEnvFile(p));

/** The provider of this run: DEPLOY_PROVIDER from the command, else from the shared file. */
export function currentProvider(): Provider | '' {
  const p = (process.env.DEPLOY_PROVIDER ?? readShared().DEPLOY_PROVIDER ?? '').trim().toLowerCase();
  return (PROVIDERS as string[]).includes(p) ? (p as Provider) : '';
}

/** Banner lines, same idea as the infra repo's: which account and which files this run uses. */
export function profileBanner(p: Provider | ''): string[] {
  const rel = (f: string) => (f ? path.basename(f) : '(none)');
  return [
    `ACCOUNT PROFILE: ${PROFILE || '(none)'}${PROFILE_SOURCE ? `   (chosen by ${PROFILE_SOURCE})` : ''}`,
    `Settings: ${rel(ENV_FILE)}${p ? ` + ${rel(cloudEnvFile(p))}` : ''}`,
  ];
}

/**
 * Values that identify an ACCOUNT (and so must come from the active profile). In a plain .env.<cloud>
 * (shared by every profile) they are ignored when a profile is active: that file may still hold an old
 * account's project or key and would silently deploy there. Put them in .env.<profile>.<cloud> to override.
 */
const ACCOUNT_KEYS = [
  'GCP_PROJECT_ID', 'CLUSTER_NAME', 'GCP_CLUSTER_ZONE', 'GCP_SA_ID', 'GCP_SA_KEY_FILE',
  'AWS_CLUSTER_NAME', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
  'AZ_CLUSTER_NAME', 'AZ_SUBSCRIPTION_ID', 'AZ_TENANT_ID', 'AZ_CLIENT_ID', 'AZ_CLIENT_SECRET', 'AZ_RESOURCE_GROUP',
  'DO_CLUSTER_NAME', 'DO_TOKEN',
  // A domain lives in one account's DNS, so it is per account too: no domain = <ip>.sslip.io.
  'DOMAIN', 'DNS_DO_TOKEN',
];
/** Account values dropped from a shared .env.<cloud> this run (for the log). */
export const IGNORED_ACCOUNT_KEYS: string[] = [];

let loaded = false;
/**
 * Loads shared + this run's cloud file into process.env (values already set by the shell / npm
 * command win). Idempotent: runs once per process.
 */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const p = currentProvider();
  const cloud = p ? readCloud(p) : {};
  const cloudFile = p ? path.basename(cloudEnvFile(p)) : '';
  const profileFile = PROFILE && p ? `.env.${PROFILE}.${CLOUD_OF[p]}` : '';
  if (PROFILE && INFRA_DIR && cloudFile && cloudFile !== profileFile) {
    for (const k of ACCOUNT_KEYS) {
      if ((cloud[k] ?? '').trim()) {
        IGNORED_ACCOUNT_KEYS.push(`${k} (${cloudFile})`);
        delete cloud[k];
      }
    }
  }
  const merged = { ...readShared(), ...cloud };
  for (const [k, v] of Object.entries(merged)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
