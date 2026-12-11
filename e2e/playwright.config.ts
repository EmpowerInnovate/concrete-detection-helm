import { defineConfig, devices, type PlaywrightTestProject } from '@playwright/test';
import fs from 'node:fs';
import { CLOUD_OF, cloudEnvFile, currentProvider, loadEnv, readCloud, type Provider } from './lib/env';
import { DEPLOYED_URL_FILE, GCP_AUTH_FILE, GITHUB_AUTH_FILE } from './lib/paths';

// Shared .env + this run's cloud file (.env.gcp / .env.aws / .env.azure / .env.do), see lib/env.ts.
loadEnv();

const deploying = process.env.DEPLOY === '1';
const tlsMode = (process.env.TLS_MODE ?? 'letsencrypt').trim();

// ---------------------------------------------------------------------------------------------
// App checks (tests/app.spec.ts) without deploying: one project per cloud, pointed at the DOMAIN
// in that cloud's file (.env.gcp, .env.aws, .env.azure, .env.do). Clouds without a domain are left
// out. The fallbacks are for CI, which has no settings files.
// BASE_URL overrides them all with a single target (e.g. https://161-35-245-143.sslip.io)
// and runs it as the "custom" project.
// ---------------------------------------------------------------------------------------------
const CI_DOMAINS: Record<Provider, string> = {
  gke: '',
  eks: 'crackdetectioneks.online',
  aks: 'crackdetectionaks.online',
  do: 'crackdetectiondo.online',
};
const domainOf = (p: Provider) => {
  // Only a real settings file counts here; with just the .example templates (CI) keep the CI domains.
  if (cloudEnvFile(p).endsWith('.example')) return CI_DOMAINS[p];
  const file = readCloud(p);
  return ('DOMAIN' in file ? file.DOMAIN : CI_DOMAINS[p]).trim();
};

const targets: Record<string, string> = process.env.BASE_URL
  ? { custom: process.env.BASE_URL }
  : Object.fromEntries(
      (Object.keys(CLOUD_OF) as Provider[])
        .map((p) => [p, domainOf(p)] as const)
        .filter(([, domain]) => domain)
        .map(([p, domain]) => [p, `https://${domain}`]),
    );

const appProjects: PlaywrightTestProject[] = Object.entries(targets).map(([name, baseURL]) => ({
  name,
  testMatch: /[\\/]app\.spec\.ts$/,
  use: { baseURL },
}));

// ---------------------------------------------------------------------------------------------
// Deploy (DEPLOY=1, `npm run deploy`):
//   setup   - sign in to GitHub (and, for GKE with GCP_SA_ID, Google Cloud) by hand
//   gcp-key - GKE + GCP_SA_ID only: get the app SA key from the Cloud Console
//   deploy  - run the deploy workflow for DEPLOY_PROVIDER
//   app     - run the app checks against the URL that deploy reported
// The "app" project reads that URL when its worker starts, i.e. after the deploy test wrote it.
// ---------------------------------------------------------------------------------------------
const deployedUrl = () => (fs.existsSync(DEPLOYED_URL_FILE) ? fs.readFileSync(DEPLOYED_URL_FILE, 'utf8').trim() : '');
const consoleKey = currentProvider() === 'gke' && !!(process.env.GCP_SA_ID ?? '').trim();

// Google sign-in rejects Playwright's bundled Chromium ("This browser may not be secure"),
// so the sign-in and Console steps use the installed Google Chrome.
const realChrome = {
  channel: 'chrome',
  launchOptions: {
    args: ['--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation'],
  },
};

// Visible browser by default (HEADLESS=false, same as the infra repo), so you can watch and act.
// The manual "Run workflow" form always needs a visible window - you click the button in it.
const manualForm = (process.env.GITHUB_FORM ?? 'manual').trim().toLowerCase() !== 'auto';
const headless = (process.env.HEADLESS ?? 'false').trim().toLowerCase() === 'true';

const deployProjects: PlaywrightTestProject[] = [
  {
    name: 'setup',
    testMatch: /auth\.setup\.ts/,
    // Signing in is done by hand, so this project always runs headed.
    use: { ...realChrome, headless: false },
  },
  ...(consoleKey
    ? [
        {
          name: 'gcp-key',
          testMatch: /gcp-sa-key\.spec\.ts/,
          dependencies: ['setup'],
          use: { ...realChrome, headless, storageState: GCP_AUTH_FILE, acceptDownloads: true },
        },
      ]
    : []),
  {
    name: 'deploy',
    testMatch: /deploy-app\.spec\.ts/,
    dependencies: [consoleKey ? 'gcp-key' : 'setup'],
    use: { ...realChrome, headless: headless && !manualForm, storageState: GITHUB_AUTH_FILE },
  },
  // App checks after a deploy (skipped for uninstall, and for tls_mode=none: they test HTTPS).
  ...((process.env.DEPLOY_ACTION ?? 'deploy') === 'deploy' && tlsMode !== 'none'
    ? [
        {
          name: 'app',
          testMatch: /[\\/]app\.spec\.ts$/,
          dependencies: ['deploy'],
          use: {
            baseURL: deployedUrl() || 'https://deploy-did-not-report-a-url.invalid',
            ignoreHTTPSErrors: tlsMode !== 'letsencrypt' || process.env.ALLOW_UNTRUSTED_TLS === '1',
          },
        },
      ]
    : []),
];

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  workers: deploying ? 1 : undefined,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI || deploying ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    // Left at false on purpose: an untrusted or wrong-name certificate fails the run.
    // Set ALLOW_UNTRUSTED_TLS=1 for letsencrypt-staging or mkcert deployments.
    ignoreHTTPSErrors: process.env.ALLOW_UNTRUSTED_TLS === '1',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: deploying ? deployProjects : appProjects,
});
