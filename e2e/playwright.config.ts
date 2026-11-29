import { defineConfig, devices, type PlaywrightTestProject } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { DEPLOYED_URL_FILE, GCP_AUTH_FILE, GITHUB_AUTH_FILE } from './lib/paths';

dotenv.config({ path: path.join(__dirname, '.env') });

const deploying = process.env.DEPLOY === '1';
const tlsMode = (process.env.TLS_MODE ?? 'letsencrypt').trim();

// ---------------------------------------------------------------------------------------------
// App checks (tests/app.spec.ts) without deploying: one project per cloud, pointed at that
// cloud's domain from .env (EKS_DOMAIN, AKS_DOMAIN, DO_DOMAIN, GKE_DOMAIN). Clouds without a
// domain are left out. The fallbacks are for CI, which has no .env.
// BASE_URL overrides them all with a single target (e.g. https://161-35-245-143.sslip.io)
// and runs it as the "custom" project.
// ---------------------------------------------------------------------------------------------
const domainOf = (name: string, ciFallback: string) =>
  (process.env[name] !== undefined ? process.env[name]! : ciFallback).trim();

const targets: Record<string, string> = process.env.BASE_URL
  ? { custom: process.env.BASE_URL }
  : Object.fromEntries(
      [
        ['gke', domainOf('GKE_DOMAIN', '')],
        ['eks', domainOf('EKS_DOMAIN', 'crackdetectioneks.online')],
        ['aks', domainOf('AKS_DOMAIN', 'crackdetectionaks.online')],
        ['do', domainOf('DO_DOMAIN', 'crackdetectiondo.online')],
      ]
        .filter(([, domain]) => domain)
        .map(([name, domain]) => [name, `https://${domain}`]),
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
const consoleKey =
  (process.env.DEPLOY_PROVIDER ?? '').trim().toLowerCase() === 'gke' && !!(process.env.GCP_SA_ID ?? '').trim();

// Google sign-in rejects Playwright's bundled Chromium ("This browser may not be secure"),
// so the sign-in and Console steps use the installed Google Chrome.
const realChrome = {
  channel: 'chrome',
  launchOptions: {
    args: ['--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation'],
  },
};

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
          use: { ...realChrome, storageState: GCP_AUTH_FILE, acceptDownloads: true },
        },
      ]
    : []),
  {
    name: 'deploy',
    testMatch: /deploy-app\.spec\.ts/,
    dependencies: [consoleKey ? 'gcp-key' : 'setup'],
    use: { storageState: GITHUB_AUTH_FILE },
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
