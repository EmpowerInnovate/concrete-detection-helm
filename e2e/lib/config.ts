import fs from 'node:fs';
import path from 'node:path';
import { GCP_KEY_CHOICE_FILE } from './paths';

/**
 * Settings for the deploy tests (tests/deploy-app.spec.ts).
 *
 * Every deployment value (cluster name, project, zone, region, domain, workflow file, ...) comes
 * from e2e/.env - nothing about a specific cluster is hard-coded here. Copy .env.example and fill
 * in the block for your cloud. Missing values are reported all at once before anything runs.
 *
 * No passwords: you sign in to GitHub by hand. Credentials the workflows need (GCP key, DO token,
 * ...) come from .env or files on your machine and are never printed.
 */

export type Provider = 'gke' | 'eks' | 'aks' | 'do';
const PROVIDERS: Provider[] = ['gke', 'eks', 'aks', 'do'];

/** Value of an env var; '' when unset. */
const val = (name: string) => (process.env[name] ?? '').trim();
/** True when the variable is present in .env / the shell, even if empty. */
const isSet = (name: string) => process.env[name] !== undefined;

// Tuning knobs keep a default; they don't describe a cluster.
const knob = (name: string, fallback: string) => val(name) || fallback;

const provider = val('DEPLOY_PROVIDER').toLowerCase() as Provider;
const action = knob('DEPLOY_ACTION', 'deploy');

export const deployCfg = {
  /** Set by `npm run deploy*`; without it only the normal app checks run. */
  enabled: process.env.DEPLOY === '1',
  provider,
  /** deploy | uninstall (uninstall exists only for eks and aks). */
  action,
  tlsMode: knob('TLS_MODE', 'letsencrypt'),
  waitForRun: knob('WAIT_FOR_DEPLOY', 'true').toLowerCase() === 'true',
  timeoutMs: Number(knob('DEPLOY_TIMEOUT_MIN', '40')) * 60_000,
  /** How long to wait for the app to answer after the run succeeded. */
  appWaitMs: Number(knob('APP_WAIT_MIN', '10')) * 60_000,
  /** Repo shown in messages before the full config is validated. */
  repo: val('GITHUB_REPO'),
};

/** Per-cloud variable names. `<P>_CLUSTER_NAME` falls back to CLUSTER_NAME (same name as the infra repo). */
const PREFIX: Record<Provider, string> = { gke: 'GKE', eks: 'EKS', aks: 'AKS', do: 'DO' };

/** Which variables each cloud needs. `required`: must have a value; `present`: must be in .env but may be empty. */
const NEEDS: Record<Provider, { required: string[]; present: string[] }> = {
  // Key: GCP_SA_ID (key created in the console) and/or GCP_SA_KEY_FILE (fallback) - checked below.
  gke: { required: ['GCP_PROJECT_ID', 'GCP_CLUSTER_ZONE'], present: [] },
  eks: { required: ['AWS_REGION', 'EKS_BUILD_IMAGES'], present: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] },
  aks: {
    required: ['AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID', 'AKS_DNS_LABEL', 'AKS_BUILD_IMAGES'],
    present: ['AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AKS_RESOURCE_GROUP'],
  },
  do: { required: ['DO_TOKEN'], present: [] },
};

/** Validates .env for the chosen cloud and returns the resolved settings. */
export function loadProviderConfig() {
  if (!PROVIDERS.includes(provider)) {
    throw new Error(`Set DEPLOY_PROVIDER in e2e/.env to the cloud whose cluster you created: ${PROVIDERS.join(' | ')}`);
  }
  const P = PREFIX[provider];
  const clusterVar = isSet(`${P}_CLUSTER_NAME`) && val(`${P}_CLUSTER_NAME`) ? `${P}_CLUSTER_NAME` : 'CLUSTER_NAME';

  const missing = [
    ...['GITHUB_REPO', 'IMAGE_TAG', `${P}_WORKFLOW_FILE`, clusterVar, ...NEEDS[provider].required].filter((n) => !val(n)),
    // The domain may be empty (= serve on <ip>.sslip.io), but it must be stated.
    ...[`${P}_DOMAIN`, ...NEEDS[provider].present].filter((n) => !isSet(n)),
    ...(provider === 'gke' && !val('GCP_SA_ID') && !val('GCP_SA_KEY_FILE')
      ? ['GCP_SA_ID (app service account to create a key for in the console) or GCP_SA_KEY_FILE']
      : []),
  ];
  // GCP_SA_KEY_FILE must be a file path; an account ID there is a common mix-up with GCP_SA_ID.
  const keyFile = expandHome(val('GCP_SA_KEY_FILE'));
  if (provider === 'gke' && keyFile && !fs.existsSync(keyFile)) {
    const looksLikeAccount = !keyFile.includes('/') && !/\.(json|b64)$/i.test(keyFile);
    throw new Error(
      looksLikeAccount
        ? `GCP_SA_KEY_FILE=${keyFile} looks like a service account, not a key file.\n` +
            `Put the account in GCP_SA_ID=${keyFile} and leave GCP_SA_KEY_FILE empty ` +
            '(the key is then created in the Cloud Console).'
        : `GCP_SA_KEY_FILE not found: ${keyFile}. Fix the path, or leave it empty and set GCP_SA_ID.`,
    );
  }
  if (missing.length) {
    throw new Error(
      `Missing in e2e/.env for DEPLOY_PROVIDER=${provider}:\n  ${missing.join('\n  ')}\n` +
        'Copy the matching block from .env.example and fill it in.',
    );
  }

  return {
    provider,
    repo: val('GITHUB_REPO'),
    workflowFile: val(`${P}_WORKFLOW_FILE`),
    clusterName: val(clusterVar),
    domain: val(`${P}_DOMAIN`),
    imageTag: val('IMAGE_TAG'),
    /** Only eks and aks have an action input (deploy | uninstall). */
    hasAction: provider === 'eks' || provider === 'aks',
  };
}

/** App service account for GKE deploys: GCP_SA_ID may be the account ID or the full email. */
export function gcpSaEmail(): string {
  const id = val('GCP_SA_ID');
  if (!id) return '';
  return id.includes('@') ? id : `${id}@${val('GCP_PROJECT_ID')}.iam.gserviceaccount.com`;
}

/** True when the gcp-key step should look for the app SA in the console and use its key. */
export const consoleKeyWanted = () => provider === 'gke' && !!val('GCP_SA_ID');

/** Expands a leading ~ to the home folder. */
export const expandHome = (p: string) => p.replace(/^~(?=\/)/, process.env.HOME ?? '~');

/**
 * Single-line base64 GCP key for the deploy. Uses the key the gcp-key step picked this run
 * (created in the console for GCP_SA_ID), else GCP_SA_KEY_FILE. Either file may be the key
 * JSON or its .b64 copy.
 */
function gcpKeyBase64(): string {
  const chosen = consoleKeyWanted() && fs.existsSync(GCP_KEY_CHOICE_FILE) ? fs.readFileSync(GCP_KEY_CHOICE_FILE, 'utf8').trim() : '';
  const file = chosen || expandHome(val('GCP_SA_KEY_FILE'));
  if (!file) throw new Error('No GCP key: the console step found no key for GCP_SA_ID and GCP_SA_KEY_FILE is empty.');
  if (!fs.existsSync(file)) throw new Error(`GCP key file not found: ${file}`);
  console.log(`GCP key: ${file}`);
  const raw = fs.readFileSync(file, 'utf8').trim();
  const b64 = raw.startsWith('{') ? Buffer.from(raw).toString('base64') : raw.replace(/\s+/g, '');
  const key = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  if (key.type !== 'service_account') throw new Error(`${path.basename(file)} is not a service account key.`);
  if (key.project_id && key.project_id !== val('GCP_PROJECT_ID')) {
    console.warn(`Note: the key belongs to project ${key.project_id}, GCP_PROJECT_ID is ${val('GCP_PROJECT_ID')}.`);
  }
  return b64;
}

/**
 * Inputs for the "Run workflow" form, by input id (from .github/workflows/MAHESH_DEPLOY-*.yaml),
 * and which of them are secret (only their length is ever logged).
 */
export function workflowInputs(c: ReturnType<typeof loadProviderConfig>): { inputs: Record<string, string>; secret: string[] } {
  const common = { image_tag: c.imageTag, domain: c.domain, tls_mode: deployCfg.tlsMode };

  switch (c.provider) {
    case 'gke':
      return {
        inputs: {
          gcp_sa_key_base64: gcpKeyBase64(),
          gcp_cluster_name: c.clusterName,
          gcp_cluster_zone: val('GCP_CLUSTER_ZONE'),
          gcp_project_id: val('GCP_PROJECT_ID'),
          ...common,
        },
        secret: ['gcp_sa_key_base64'],
      };
    case 'eks':
      return {
        inputs: {
          action,
          // Empty = the workflow uses the repository secrets AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.
          aws_access_key_id: val('AWS_ACCESS_KEY_ID'),
          aws_secret_access_key: val('AWS_SECRET_ACCESS_KEY'),
          aws_region: val('AWS_REGION'),
          eks_cluster_name: c.clusterName,
          build_images: val('EKS_BUILD_IMAGES'),
          ...common,
        },
        secret: ['aws_access_key_id', 'aws_secret_access_key'],
      };
    case 'aks':
      return {
        inputs: {
          action,
          azure_subscription_id: val('AZURE_SUBSCRIPTION_ID'),
          azure_tenant_id: val('AZURE_TENANT_ID'),
          // Empty = the workflow uses the repository secrets AZURE_CLIENT_ID / AZURE_CLIENT_SECRET.
          azure_client_id: val('AZURE_CLIENT_ID'),
          azure_client_secret: val('AZURE_CLIENT_SECRET'),
          aks_cluster_name: c.clusterName,
          aks_resource_group: val('AKS_RESOURCE_GROUP'),
          build_images: val('AKS_BUILD_IMAGES'),
          dns_label: val('AKS_DNS_LABEL'),
          ...common,
        },
        secret: ['azure_client_secret'],
      };
    case 'do':
      return {
        inputs: {
          do_token: val('DO_TOKEN'),
          do_cluster_name: c.clusterName,
          ...common,
        },
        secret: ['do_token'],
      };
  }
}
