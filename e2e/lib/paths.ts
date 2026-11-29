import path from 'node:path';
import { AUTH_DIR, SECRETS_DIR } from './env';

export { SECRETS_DIR };

/** Saved GitHub session (cookies), shared by all profiles. Gitignored - never commit it. */
export const GITHUB_AUTH_FILE = path.join(__dirname, '..', '.auth', 'github-user.json');

/** Saved Google Cloud Console session (cookies), per profile. Gitignored. */
export const GCP_AUTH_FILE = path.join(AUTH_DIR, 'gcp-user.json');

/** URL of the last successful deploy (read from the run summary). Used by the app checks that follow. */
export const DEPLOYED_URL_FILE = path.join(AUTH_DIR, 'deployed-url.txt');

/** Which key file the gcp-key step chose for this run (console key or the GCP_SA_KEY_FILE fallback). */
export const GCP_KEY_CHOICE_FILE = path.join(AUTH_DIR, 'gcp-key-in-use.txt');
