import path from 'node:path';

const E2E = path.join(__dirname, '..');

/** Saved GitHub session (cookies). Gitignored - never commit it. */
export const GITHUB_AUTH_FILE = path.join(E2E, '.auth', 'github-user.json');

/** Saved Google Cloud Console session (cookies), used to create the app SA key. Gitignored. */
export const GCP_AUTH_FILE = path.join(E2E, '.auth', 'gcp-user.json');

/** URL of the last successful deploy (read from the run summary). Used by the app checks that follow. */
export const DEPLOYED_URL_FILE = path.join(E2E, '.auth', 'deployed-url.txt');

/** Which key file the gcp-key step chose for this run (console key or the GCP_SA_KEY_FILE fallback). */
export const GCP_KEY_CHOICE_FILE = path.join(E2E, '.auth', 'gcp-key-in-use.txt');

/** Service account keys created in the console. Gitignored - never commit it. */
export const SECRETS_DIR = path.join(E2E, '.secrets');
