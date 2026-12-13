import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { PROFILE, infraProfiles, requireProfile, type Provider } from './env';

/**
 * Link to the infra repo (EmpowerInnovate/concrete-detection-infra), so the app is deployed on the
 * cluster that repo's Playwright tests created - without copying its values by hand.
 *
 * Set in e2e/.env (shared settings; .env.example already has it):
 *   INFRA_E2E_DIR=~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
 *   INFRA_PROFILE=          # empty = the same profile as this run (normally the right thing)
 *
 * It reads that repo's profile exactly as the infra tests do - .env.<profile> + .env.<profile>.<cloud> -
 * and the credentials those tests saved in output/<profile>/:
 *
 *   gke  .env.<p>.gcp     GCP_PROJECT_ID, GCP_CLUSTER_NAME, GCP_CLUSTER_ZONE, GCP_SERVICE_ACCOUNT_ID
 *                         output/<p>/<service account>-key.json.b64   (npm run gcp:credentials / gcp:all)
 *   eks  .env.<p>.aws     AWS_CLUSTER_NAME, AWS_REGION      output/<p>/aws-credentials.json
 *   aks  .env.<p>.azure   AZURE_CLUSTER_NAME, AZURE_SUBSCRIPTION_ID, AZURE_TENANT_ID, AZURE_RESOURCE_GROUP
 *                                                           output/<p>/azure-credentials.json
 *   do   .env.<p>.digitalocean  DIGITALOCEAN_CLUSTER_NAME      output/<p>/digitalocean-credentials.json
 *
 * The variable names are the same in both repos. A value is only taken when the same variable is
 * empty (or missing) in this repo's settings, so anything you set here wins. Secrets are never printed.
 */

// The infra repo names its files and commands with full cloud names (.env.<p>.digitalocean, digitalocean:all).
const CLOUD_FILE: Record<Provider, string> = { gke: 'gcp', eks: 'aws', aks: 'azure', do: 'digitalocean' };

const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, process.env.HOME ?? '~');

function readEnv(file: string): Record<string, string> {
  return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
}

function readJson(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON - run the infra credentials step again.`);
  }
}

export interface InfraLink {
  dir: string;
  outputDir: string;
  /** Infra profile read. */
  profile: string;
  /** Helm-repo variable -> value taken from the infra repo. */
  values: Record<string, string>;
  /** Helm-repo variables whose values are secret (never printed). */
  secret: Set<string>;
  /** Where each value came from, for the log. */
  source: Record<string, string>;
}

/** Reads the infra repo for `provider`. Returns null when INFRA_E2E_DIR is not set. */
export function readInfra(provider: Provider): InfraLink | null {
  const raw = (process.env.INFRA_E2E_DIR ?? '').trim();
  if (!raw) return null;
  const dir = path.resolve(expandHome(raw));
  if (!fs.existsSync(path.join(dir, 'package.json'))) {
    throw new Error(`INFRA_E2E_DIR=${raw}: not the infra repo's e2e folder (no package.json in ${dir}).`);
  }

  // Same account on both sides: the infra profile is this run's profile (PROFILE= or the infra repo's
  // npm run use). INFRA_PROFILE only links differently named profiles.
  const profile = ((process.env.INFRA_PROFILE ?? '').trim() || PROFILE).trim();
  if (!profile) {
    requireProfile(); // throws with the list of profiles
  }
  const cloud = CLOUD_FILE[provider];
  const cloudCmd = cloud === 'gcp' ? 'gcp' : cloud;
  const base = `.env.${profile}`;
  // Older infra checkouts used .env.<p>.do for DigitalOcean.
  const newFile = path.join(dir, `${base}.${cloud}`);
  const oldFile = cloud === 'digitalocean' ? path.join(dir, `${base}.do`) : '';
  const envFile = !fs.existsSync(newFile) && oldFile && fs.existsSync(oldFile) ? oldFile : newFile;
  const env = { ...readEnv(path.join(dir, base)), ...readEnv(envFile) };
  const outputDir = path.join(dir, 'output', profile);
  const infraCmd = (cmd: string) => `PROFILE=${profile} npm run ${cmd}`;
  if (!infraProfiles(dir).includes(profile)) {
    const known = infraProfiles(dir);
    throw new Error(
      `The infra repo has no profile "${profile}" (${dir}).` +
        (known.length ? ` Its profiles: ${known.join(', ')}.` : '') +
        ` Create it there first (see its e2e/PROFILES.md), then: ${infraCmd(`${cloudCmd}:all`)}`,
    );
  }
  if (!fs.existsSync(envFile)) {
    throw new Error(
      `Profile "${profile}" has no ${cloud.toUpperCase()} cluster in the infra repo yet (${base}.${cloud} is missing there). ` +
        `Create the account's credentials and cluster first, in the infra repo: ${infraCmd(`${cloudCmd}:all`)}`,
    );
  }
  /** Credentials file the infra repo saved for this account; a missing one would deploy with another account's secrets. */
  const creds = (file: string, cmd: string) => {
    const full = path.join(outputDir, file);
    if (!fs.existsSync(full)) {
      throw new Error(`No ${file} in ${outputDir}. Create the credentials in the infra repo first: ${infraCmd(cmd)}`);
    }
    return readJson(full);
  };
  const e = (k: string, fallback = '') => (env[k] ?? '').trim() || fallback;
  /** Infra setting by its full name, or its older short name. */
  const e2 = (k: string, old: string, fallback = '') => e(k) || e(old) || fallback;

  const values: Record<string, string> = {};
  const source: Record<string, string> = {};
  const secret = new Set<string>();
  const set = (name: string, value: string | undefined, from: string, isSecret = false) => {
    if (!value) return;
    values[name] = value;
    source[name] = from;
    if (isSecret) secret.add(name);
  };
  const envName = path.basename(envFile);

  switch (provider) {
    case 'gke': {
      set('GCP_PROJECT_ID', e('GCP_PROJECT_ID'), envName);
      set('CLUSTER_NAME', e2('GCP_CLUSTER_NAME', 'CLUSTER_NAME', 'crack-detection-cluster'), envName);
      set('GCP_CLUSTER_ZONE', e('GCP_CLUSTER_ZONE', 'us-central1-a'), envName);
      // The infra repo's cluster service account (GCP_SERVICE_ACCOUNT_ID, e.g. crack-detection-deployer) - the same one the
      // cluster pipeline uses. Its roles (Kubernetes Engine Admin, Compute Admin, DNS Administrator, ...)
      // cover the app deploy too. npm run gcp:credentials there writes output/<SA_ID>-key.json(.b64).
      const account = e2('GCP_SERVICE_ACCOUNT_ID', 'SA_ID');
      if (!account) throw new Error(`GCP_SERVICE_ACCOUNT_ID is empty in ${envName}. Set it there (e.g. crack-detection-deployer) and run ${infraCmd('gcp:credentials')}.`);
      const b64 = path.join(outputDir, `${account}-key.json.b64`);
      const json = path.join(outputDir, `${account}-key.json`);
      const keyFile = fs.existsSync(b64) ? b64 : fs.existsSync(json) ? json : '';
      if (!keyFile) {
        throw new Error(
          `No key for ${account} in ${outputDir}. Create it in the infra repo first: ${infraCmd('gcp:credentials')}`,
        );
      }
      set('GCP_SA_KEY_FILE', keyFile, `output/${profile}/ (service account ${account})`);
      break;
    }
    case 'eks': {
      set('AWS_CLUSTER_NAME', e('AWS_CLUSTER_NAME', 'crack-detection-cluster'), envName);
      const c = creds('aws-credentials.json', 'aws:credentials');
      set('AWS_REGION', e('AWS_REGION') || c.region || 'us-east-1', envName);
      set('AWS_ACCESS_KEY_ID', c.accessKeyId,
        `output/${profile}/aws-credentials.json (IAM user ${c.userName ?? '?'}${c.accountId ? `, account ${c.accountId}` : ''})`, true);
      set('AWS_SECRET_ACCESS_KEY', c.secretAccessKey, `output/${profile}/aws-credentials.json`, true);
      break;
    }
    case 'aks': {
      const c = creds('azure-credentials.json', 'azure:credentials');
      const cluster = e2('AZURE_CLUSTER_NAME', 'AZ_CLUSTER_NAME', 'crack-detection-cluster');
      set('AZ_CLUSTER_NAME', cluster, envName);
      set('AZ_SUBSCRIPTION_ID', e2('AZURE_SUBSCRIPTION_ID', 'AZ_SUBSCRIPTION_ID') || c.subscriptionId, envName);
      set('AZ_TENANT_ID', e2('AZURE_TENANT_ID', 'AZ_TENANT_ID') || c.tenantId, envName);
      set('AZ_CLIENT_ID', c.clientId, `output/${profile}/azure-credentials.json (${c.appName ?? 'service principal'}, subscription ${c.subscriptionId ?? '?'})`, true);
      set('AZ_CLIENT_SECRET', c.clientSecret, `output/${profile}/azure-credentials.json`, true);
      // The infra pipeline creates "<cluster>-rg" when AZ_RESOURCE_GROUP is empty.
      set('AZ_RESOURCE_GROUP', e2('AZURE_RESOURCE_GROUP', 'AZ_RESOURCE_GROUP', `${cluster}-rg`), envName);
      break;
    }
    case 'do': {
      set('DO_CLUSTER_NAME', e2('DIGITALOCEAN_CLUSTER_NAME', 'DO_CLUSTER_NAME', 'crack-detection-cluster'), envName);
      const credFile = fs.existsSync(path.join(outputDir, 'digitalocean-credentials.json')) || !fs.existsSync(path.join(outputDir, 'do-credentials.json'))
        ? 'digitalocean-credentials.json' : 'do-credentials.json';
      const c = creds(credFile, 'digitalocean:credentials');
      set('DO_TOKEN', c.token, `output/${profile}/${credFile} (${c.tokenName ?? 'API token'})`, true);
      break;
    }
  }
  return { dir, outputDir, profile, values, secret, source };
}

/**
 * Fills empty or missing variables of this repo's .env from the infra repo. Returns a log line per
 * value taken (secrets as "(hidden)").
 */
export function applyInfra(provider: Provider): string[] {
  const link = readInfra(provider);
  if (!link) return [];
  // Playwright loads the settings in its main process and again in each worker (which inherits the
  // main process's environment) - remember which values came from the infra repo for the log.
  const filled = new Set((process.env.INFRA_FILLED ?? '').split(',').filter(Boolean));
  const lines = [`Infra repo: ${link.dir}  (profile ${link.profile}: .env.${link.profile}.*, output/${link.profile}/)`];
  for (const [name, value] of Object.entries(link.values)) {
    if ((process.env[name] ?? '').trim() && !filled.has(name)) {
      lines.push(`  ${name}: set in this repo's settings (infra value not used)`);
      continue;
    }
    process.env[name] = value;
    filled.add(name);
    lines.push(`  ${name} = ${link.secret.has(name) ? '(hidden)' : value}   <- infra ${link.source[name]}`);
  }
  process.env.INFRA_FILLED = [...filled].join(',');
  return lines;
}
