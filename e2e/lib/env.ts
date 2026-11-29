import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Settings files - same layout as the infra repo's e2e/:
 *
 *   .env          shared settings (GitHub repo, image tag, TLS, timeouts, link to the infra repo)
 *   .env.gcp      GKE settings       (read only by npm run deploy:gke / uninstall / test:gke)
 *   .env.aws      EKS settings       (read only by the eks commands)
 *   .env.azure    AKS settings       (read only by the aks commands)
 *   .env.do       DOKS settings      (read only by the do commands)
 *
 * Copy each from its .example. A cloud file may also override a shared setting for that cloud.
 *
 * Profiles keep several accounts side by side:  PROFILE=mahesh npm run deploy:gke
 * reads .env.mahesh + .env.mahesh.gcp instead, and keeps that profile's Google sign-in in .auth/mahesh/
 * and its keys in .secrets/mahesh/. The GitHub sign-in is shared by all profiles (same repo).
 *
 * Precedence: shell / npm command  >  cloud file  >  shared file.
 */

export type Provider = 'gke' | 'eks' | 'aks' | 'do';
export const PROVIDERS: Provider[] = ['gke', 'eks', 'aks', 'do'];
/** Settings file suffix per provider - the same cloud names the infra repo uses. */
export const CLOUD_OF: Record<Provider, 'gcp' | 'aws' | 'azure' | 'do'> = { gke: 'gcp', eks: 'aws', aks: 'azure', do: 'do' };

const ROOT = path.join(__dirname, '..');

export const PROFILE = (process.env.PROFILE ?? '').trim();
if (PROFILE && !/^[A-Za-z0-9_-]+$/.test(PROFILE)) {
  throw new Error(`PROFILE="${PROFILE}" - use only letters, digits, "-" and "_".`);
}

const BASE = PROFILE ? `.env.${PROFILE}` : '.env';
/** Shared settings file: .env or .env.<profile>. */
export const ENV_FILE = path.join(ROOT, BASE);
/** A cloud's settings file: .env.<cloud> or .env.<profile>.<cloud>. */
export const cloudEnvFile = (p: Provider) => path.join(ROOT, `${BASE}.${CLOUD_OF[p]}`);

/** Sign-ins (except GitHub) and keys are kept per profile. */
export const AUTH_DIR = path.join(ROOT, '.auth', PROFILE);
export const SECRETS_DIR = path.join(ROOT, '.secrets', PROFILE);

/** Set by the npm commands (or the shell) - not allowed inside the settings files. */
const COMMAND_ONLY = ['DEPLOY', 'PROFILE'];

function parse(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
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

let loaded = false;
/**
 * Loads shared + this run's cloud file into process.env (values already set by the shell / npm
 * command win). Idempotent: runs once per process.
 */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  if (PROFILE && !fs.existsSync(ENV_FILE)) {
    throw new Error(`PROFILE=${PROFILE}: ${path.basename(ENV_FILE)} not found. Create it with:  cp .env.example ${path.basename(ENV_FILE)}`);
  }
  const p = currentProvider();
  const merged = { ...readShared(), ...(p ? readCloud(p) : {}) };
  for (const [k, v] of Object.entries(merged)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
