import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import type { Provider } from './env';

/**
 * Link to the infra repo (EmpowerInnovate/concrete-detection-infra), so the app is deployed on the
 * cluster that repo's Playwright tests created - without copying its values by hand.
 *
 * Set in e2e/.env (shared settings):
 *   INFRA_E2E_DIR=~/ClaudeProjects/ConcreteDetectionInfraProject/concrete-detection-infra/e2e
 *   INFRA_PROFILE=          # the PROFILE you used there (empty = default)
 *   INFRA_GKE_KEY=admin     # GKE: whose key to deploy with - admin (SA_ID) | app (APP_SA_NAME)
 *
 * It reads that repo's settings (.env + .env.<cloud>, or .env.<profile> + .env.<profile>.<cloud>)
 * and the credentials its tests saved in output/ (or output/<profile>/):
 *
 *   gke  .env.gcp     GCP_PROJECT_ID, CLUSTER_NAME, GCP_CLUSTER_ZONE, SA_ID / APP_SA_NAME
 *                     output/<account>-key.json.b64
 *   eks  .env.aws     AWS_CLUSTER_NAME, AWS_REGION          output/aws-credentials.json
 *   aks  .env.azure   AZ_CLUSTER_NAME, AZ_SUBSCRIPTION_ID, AZ_TENANT_ID, AZ_RESOURCE_GROUP
 *                                                           output/azure-credentials.json
 *   do   .env.do      DO_CLUSTER_NAME                       output/do-credentials.json
 *
 * The variable names are the same in both repos. A value is only taken when the same variable is
 * empty (or missing) in this repo's settings, so anything you set here wins. Secrets are never printed.
 */

const CLOUD_FILE: Record<Provider, string> = { gke: 'gcp', eks: 'aws', aks: 'azure', do: 'do' };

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

  const profile = (process.env.INFRA_PROFILE ?? '').trim();
  const base = profile ? `.env.${profile}` : '.env';
  const envFile = path.join(dir, `${base}.${CLOUD_FILE[provider]}`);
  const env = { ...readEnv(path.join(dir, base)), ...readEnv(envFile) };
  const outputDir = path.join(dir, 'output', profile);
  const e = (k: string, fallback = '') => (env[k] ?? '').trim() || fallback;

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
      set('CLUSTER_NAME', e('CLUSTER_NAME', 'crack-detection-cluster'), envName);
      set('GCP_CLUSTER_ZONE', e('GCP_CLUSTER_ZONE', 'us-central1-a'), envName);
      // Which key: the admin account (Owner - covers DNS, static IP, cluster RBAC) or the app account.
      const which = (process.env.INFRA_GKE_KEY ?? 'admin').trim().toLowerCase();
      if (which !== 'admin' && which !== 'app') throw new Error(`INFRA_GKE_KEY=${which} - use admin or app.`);
      const account = which === 'app' ? e('APP_SA_NAME', 'crack-detection-1') : e('SA_ID');
      if (!account) {
        throw new Error(`INFRA_GKE_KEY=admin but SA_ID is empty in ${envName}. Set SA_ID there, or INFRA_GKE_KEY=app.`);
      }
      const b64 = path.join(outputDir, `${account}-key.json.b64`);
      const json = path.join(outputDir, `${account}-key.json`);
      const keyFile = fs.existsSync(b64) ? b64 : fs.existsSync(json) ? json : '';
      if (!keyFile) {
        throw new Error(
          `No key for ${account} in ${outputDir}. Create it in the infra repo first ` +
            `(${which === 'app' ? 'npm run all / app-sa' : 'npm run main-sa'}${profile ? ` with PROFILE=${profile}` : ''}).`,
        );
      }
      set('GCP_SA_KEY_FILE', keyFile, `output/ (${which} account ${account})`);
      break;
    }
    case 'eks': {
      set('AWS_CLUSTER_NAME', e('AWS_CLUSTER_NAME', 'crack-detection-cluster'), envName);
      set('AWS_REGION', e('AWS_REGION', 'us-east-1'), envName);
      const c = readJson(path.join(outputDir, 'aws-credentials.json'));
      set('AWS_ACCESS_KEY_ID', c.accessKeyId, `output/aws-credentials.json (IAM user ${c.userName ?? '?'})`, true);
      set('AWS_SECRET_ACCESS_KEY', c.secretAccessKey, 'output/aws-credentials.json', true);
      break;
    }
    case 'aks': {
      const c = readJson(path.join(outputDir, 'azure-credentials.json'));
      const cluster = e('AZ_CLUSTER_NAME', 'crack-detection-cluster');
      set('AZ_CLUSTER_NAME', cluster, envName);
      set('AZ_SUBSCRIPTION_ID', e('AZ_SUBSCRIPTION_ID') || c.subscriptionId, envName);
      set('AZ_TENANT_ID', e('AZ_TENANT_ID') || c.tenantId, envName);
      set('AZ_CLIENT_ID', c.clientId, `output/azure-credentials.json (${c.appName ?? 'service principal'})`, true);
      set('AZ_CLIENT_SECRET', c.clientSecret, 'output/azure-credentials.json', true);
      // The infra pipeline creates "<cluster>-rg" when AZ_RESOURCE_GROUP is empty.
      set('AZ_RESOURCE_GROUP', e('AZ_RESOURCE_GROUP', `${cluster}-rg`), envName);
      break;
    }
    case 'do': {
      set('DO_CLUSTER_NAME', e('DO_CLUSTER_NAME', 'crack-detection-cluster'), envName);
      const c = readJson(path.join(outputDir, 'do-credentials.json'));
      set('DO_TOKEN', c.token, `output/do-credentials.json (${c.tokenName ?? 'API token'})`, true);
      break;
    }
  }
  return { dir, outputDir, values, secret, source };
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
  const lines = [`Infra repo: ${link.dir}${process.env.INFRA_PROFILE ? ` (profile ${process.env.INFRA_PROFILE})` : ''}`];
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
