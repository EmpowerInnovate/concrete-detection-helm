import fs from 'node:fs';
import path from 'node:path';
import { CLOUD_OF, ENV_FILE, PROVIDERS, cloudEnvFile, currentProvider, loadEnv, profileBanner, requireProfile, IGNORED_ACCOUNT_KEYS, PROFILE, type Provider } from './env';
import { applyInfra } from './infra';
import { GCP_KEY_CHOICE_FILE } from './paths';

/**
 * Settings for the deploy tests (tests/deploy-app.spec.ts, tests/gcp-sa-key.spec.ts).
 *
 * Every deployment value comes from the settings files (see lib/env.ts): .env for shared values,
 * .env.<cloud> for the cloud you deploy to - nothing cluster-specific is hard-coded here.
 * With INFRA_E2E_DIR set, empty cluster/credential values are taken from the infra repo
 * (lib/infra.ts). Missing values are reported all at once before anything runs.
 *
 * No passwords: you sign in to GitHub (and Google Cloud) by hand. Credentials are never printed.
 */

export type { Provider };

loadEnv();

const val = (name: string) => (process.env[name] ?? '').trim();
const isSet = (name: string) => process.env[name] !== undefined;
const knob = (name: string, fallback: string) => val(name) || fallback;

const provider = currentProvider();
const action = knob('DEPLOY_ACTION', 'deploy');

// Fill empty values from the infra repo now, so every step of this run sees the same values.
// An error (e.g. no key there yet) is reported by the step that needs the values, not at import.
let infraLog: string[] = [];
let infraError: Error | null = null;
if (process.env.DEPLOY === '1' && provider) {
  try {
    infraLog = applyInfra(provider);
  } catch (e) {
    infraError = e as Error;
  }
}

export const deployCfg = {
  /** Set by `npm run deploy*`; without it only the normal app checks run. */
  enabled: process.env.DEPLOY === '1',
  provider,
  /** deploy | uninstall (eks, aks) | remove-dns-record (do). */
  action,
  tlsMode: knob('TLS_MODE', 'letsencrypt'),
  waitForRun: knob('WAIT_FOR_DEPLOY', 'true').toLowerCase() === 'true',
  timeoutMs: Number(knob('DEPLOY_TIMEOUT_MIN', '40')) * 60_000,
  /** How long to wait for the app to answer after the run succeeded. */
  appWaitMs: Number(knob('APP_WAIT_MIN', '10')) * 60_000,
  repo: val('GITHUB_REPO'),
  /**
   * manual (default, as in the infra repo): pre-fill the "Run workflow" form and wait for YOU to check
   * it and click "Run workflow". auto: fill and submit it by itself.
   */
  manualForm: knob('GITHUB_FORM', 'manual').toLowerCase() !== 'auto',
  /** How long to wait for your "Run workflow" click. */
  manualWaitMs: Number(knob('GITHUB_FORM_WAIT_MIN', '20')) * 60_000,
};

/** Cluster-name variable per cloud - the same names the infra repo uses. */
const CLUSTER_VAR: Record<Provider, string> = { gke: 'CLUSTER_NAME', eks: 'AWS_CLUSTER_NAME', aks: 'AZ_CLUSTER_NAME', do: 'DO_CLUSTER_NAME' };

/** Per cloud: `required` must have a value; `present` must be in the file but may be empty. */
const NEEDS: Record<Provider, { required: string[]; present: string[] }> = {
  // Key: GCP_SA_ID (key created in the console) and/or GCP_SA_KEY_FILE - checked below.
  gke: { required: ['GCP_PROJECT_ID', 'GCP_CLUSTER_ZONE'], present: [] },
  eks: { required: ['AWS_REGION', 'BUILD_IMAGES'], present: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] },
  aks: {
    required: ['AZ_SUBSCRIPTION_ID', 'AZ_TENANT_ID', 'BUILD_IMAGES'],
    present: ['AZ_CLIENT_ID', 'AZ_CLIENT_SECRET', 'AZ_RESOURCE_GROUP'],
  },
  do: { required: ['DO_TOKEN'], present: ['DNS_DO_TOKEN'] },
};

export const expandHome = (p: string) => p.replace(/^~(?=$|\/)/, process.env.HOME ?? '~');

/** Validates the settings for this run's cloud and returns them. */
export function loadProviderConfig() {
  if (!provider) {
    throw new Error(
      `No cloud chosen: use npm run deploy:gke | deploy:eks | deploy:aks | deploy:do, or set DEPLOY_PROVIDER=${PROVIDERS.join('|')} in ${path.basename(ENV_FILE)}.`,
    );
  }
  const bar = '='.repeat(72);
  console.log(`\n${bar}\n${profileBanner(provider).map((l) => `  ${l}`).join('\n')}\n${bar}`);
  requireProfile();
  if (IGNORED_ACCOUNT_KEYS.length) {
    console.log(
      `Ignored (account values come from profile "${PROFILE}"; set them in .env.${PROFILE}.${CLOUD_OF[provider]} to override):\n` +
        IGNORED_ACCOUNT_KEYS.map((k) => `  ${k}`).join('\n'),
    );
  }
  if (infraError) throw infraError;
  if (infraLog.length) console.log(infraLog.join('\n'));

  const cloudFile = path.basename(cloudEnvFile(provider)) || `.env.${CLOUD_OF[provider]}`;
  if (!cloudEnvFile(provider)) {
    throw new Error(`No ${CLOUD_OF[provider]} settings: .env.${CLOUD_OF[provider]}.example is missing too. Restore it from git.`);
  }

  // GCP_SA_KEY_FILE must be a file path; an account ID there is a common mix-up with GCP_SA_ID.
  const keyFile = expandHome(val('GCP_SA_KEY_FILE'));
  if (provider === 'gke' && keyFile && !fs.existsSync(keyFile)) {
    const looksLikeAccount = !keyFile.includes('/') && !/\.(json|b64)$/i.test(keyFile);
    throw new Error(
      looksLikeAccount
        ? `GCP_SA_KEY_FILE=${keyFile} looks like a service account, not a key file.\n` +
            `Put the account in GCP_SA_ID=${keyFile} and leave GCP_SA_KEY_FILE empty (the key is then created in the Cloud Console).`
        : `GCP_SA_KEY_FILE not found: ${keyFile}. Fix the path, or leave it empty and set GCP_SA_ID (or INFRA_E2E_DIR).`,
    );
  }

  const missing = [
    ...['GITHUB_REPO', 'IMAGE_TAG'].filter((n) => !val(n)).map((n) => `${n}  (${path.basename(ENV_FILE)})`),
    ...['DEPLOY_WORKFLOW_FILE', CLUSTER_VAR[provider], ...NEEDS[provider].required].filter((n) => !val(n)).map((n) => `${n}  (${cloudFile})`),
    // The domain may be empty (= serve on <ip>.sslip.io), but it must be stated.
    ...['DOMAIN', ...NEEDS[provider].present].filter((n) => !isSet(n)).map((n) => `${n}  (${cloudFile}, may be empty)`),
    ...(provider === 'gke' && !val('GCP_SA_ID') && !val('GCP_SA_KEY_FILE')
      ? [`GCP_SA_ID or GCP_SA_KEY_FILE, or INFRA_E2E_DIR in ${path.basename(ENV_FILE)}  (${cloudFile})`]
      : []),
  ];
  if (missing.length) {
    throw new Error(
      `Missing settings for ${provider}:\n  ${missing.join('\n  ')}\n` +
        `Copy the matching lines from .env.example / .env.${CLOUD_OF[provider]}.example and fill them in` +
        ' (or set INFRA_E2E_DIR to take cluster values and credentials from the infra repo).',
    );
  }

  return {
    provider,
    repo: val('GITHUB_REPO'),
    workflowFile: val('DEPLOY_WORKFLOW_FILE'),
    clusterName: val(CLUSTER_VAR[provider]),
    domain: val('DOMAIN'),
    imageTag: val('IMAGE_TAG'),
    /** eks and aks: action deploy | uninstall; do: deploy | remove-dns-record. */
    hasAction: provider === 'eks' || provider === 'aks' || provider === 'do',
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

/**
 * Single-line base64 GCP key for the deploy. Uses the key the gcp-key step picked this run
 * (created in the console for GCP_SA_ID), else GCP_SA_KEY_FILE (set by you or by the infra link).
 * Either file may be the key JSON or its .b64 copy.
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
  console.log(`Deploying as ${key.client_email}`);
  return b64;
}

/** The value .env.azure.example used to ship; it is taken in one Azure account, so it counts as "auto". */
const OLD_DEFAULT_DNS_LABEL = 'crack-detection-mahesh';

/**
 * Azure DNS label for the ingress IP (<label>.<region>.cloudapp.azure.com). These names are unique across
 * ALL of Azure per region and stay reserved for a while after deletion, so a fixed label works in only one
 * account. Empty / "auto" (or the old fixed default) = <cluster>-<first 8 of the subscription ID>: the same
 * label on every redeploy in one account, a different one in every other account. Any other value is used as is.
 */
export function azureDnsLabel(clusterName: string): string {
  const set = val('AZ_DNS_LABEL').toLowerCase();
  if (set && set !== 'auto' && set !== OLD_DEFAULT_DNS_LABEL) return set;
  const sub = val('AZ_SUBSCRIPTION_ID').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
  const base = clusterName.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  let label = `${base.slice(0, 63 - sub.length - 1)}-${sub}`.replace(/-+$/, '');
  if (!/^[a-z]/.test(label)) label = `c${label}`.slice(0, 63);
  console.log(`Azure DNS label: ${label} (from the cluster name and subscription - unique per account)`);
  return label;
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
          build_images: val('BUILD_IMAGES'),
          ...common,
        },
        secret: ['aws_access_key_id', 'aws_secret_access_key'],
      };
    case 'aks':
      return {
        inputs: {
          action,
          azure_subscription_id: val('AZ_SUBSCRIPTION_ID'),
          azure_tenant_id: val('AZ_TENANT_ID'),
          // Empty = the workflow uses the repository secrets AZURE_CLIENT_ID / AZURE_CLIENT_SECRET.
          azure_client_id: val('AZ_CLIENT_ID'),
          azure_client_secret: val('AZ_CLIENT_SECRET'),
          aks_cluster_name: c.clusterName,
          aks_resource_group: val('AZ_RESOURCE_GROUP'),
          build_images: val('BUILD_IMAGES'),
          dns_label: azureDnsLabel(c.clusterName),
          ...common,
        },
        secret: ['azure_client_secret'],
      };
    case 'do':
      return {
        inputs: {
          action,
          do_token: val('DO_TOKEN'),
          // The account that keeps the domain; empty = the workflow uses do_token for DNS too.
          dns_do_token: val('DNS_DO_TOKEN'),
          do_cluster_name: c.clusterName,
          ...common,
        },
        secret: ['do_token', 'dns_do_token'],
      };
  }
}
