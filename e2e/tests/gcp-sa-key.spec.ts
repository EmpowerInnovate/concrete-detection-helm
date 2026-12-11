import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { consoleKeyWanted, expandHome, gcpSaEmail } from '../lib/config';
import { GcpConsole } from '../lib/gcp-console';
import { GCP_KEY_CHOICE_FILE, SECRETS_DIR } from '../lib/paths';

/**
 * GKE only, when GCP_SA_ID is set: get the app service account's key from the Cloud Console
 * instead of relying on a key file from the infra repo.
 *
 *   1. Look for the account in IAM & Admin → Service accounts of GCP_PROJECT_ID.
 *   2. Found → open its Keys tab. Reuse the key saved in .secrets/ from an earlier run if that key
 *      is still active there; otherwise Add key → Create new key → JSON, and save it plus its
 *      single-line base64 copy (same as `base64 -w 0 key.json`) in .secrets/.
 *   3. Not found → fall back to GCP_SA_KEY_FILE, or fail if that is empty too.
 *
 * The deploy step then sends that key as the gcp_sa_key_base64 workflow input.
 * GCP_NEW_KEY=1 always creates a fresh key.
 */

test.skip(process.env.DEPLOY !== '1' || !consoleKeyWanted(), 'Only for GKE deploys with GCP_SA_ID set');

// Close this step's Chrome window as soon as it succeeds (the run is followed to the end anyway).
// A failed step keeps its window open, so you can see where it stopped.
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) await page.close().catch(() => {});
});

test('get the app service account key from the Cloud Console', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const projectId = (process.env.GCP_PROJECT_ID ?? '').trim();
  const email = gcpSaEmail();
  const fallback = expandHome((process.env.GCP_SA_KEY_FILE ?? '').trim());
  fs.rmSync(GCP_KEY_CHOICE_FILE, { force: true });

  const choose = (file: string) => {
    fs.mkdirSync(path.dirname(GCP_KEY_CHOICE_FILE), { recursive: true });
    fs.writeFileSync(GCP_KEY_CHOICE_FILE, file);
  };

  const gcp = new GcpConsole(page, projectId);

  const visible = await test.step(`Find ${email} in project ${projectId}`, () => gcp.serviceAccountVisible(email));
  if (!visible) {
    if (!fallback) {
      throw new Error(
        `Service account ${email} is not visible in project ${projectId} (check GCP_SA_ID / GCP_PROJECT_ID, ` +
          'and that your Google account can see it), and GCP_SA_KEY_FILE is empty.',
      );
    }
    console.log(`${email} not found in the console - using GCP_SA_KEY_FILE instead.`);
    choose(fallback);
    return;
  }
  console.log(`Found ${email} in the console.`);

  const id = email.split('@')[0];
  const jsonPath = path.join(SECRETS_DIR, `${id}-key.json`);
  const b64Path = `${jsonPath}.b64`;
  fs.mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });

  await gcp.openKeysTab(email);

  // Reuse the saved key while it is still active in the console - avoids piling up keys (max 10 per account).
  if (fs.existsSync(jsonPath) && process.env.GCP_NEW_KEY !== '1') {
    const saved = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, string>;
    if (saved.client_email === email && (await gcp.keyIsActive(saved.private_key_id))) {
      console.log(`Reusing key ${saved.private_key_id} (still active in the console). GCP_NEW_KEY=1 creates a new one.`);
      fs.writeFileSync(b64Path, Buffer.from(fs.readFileSync(jsonPath)).toString('base64'), { mode: 0o600 });
      choose(b64Path);
      return;
    }
    console.log('Saved key is gone or disabled in the console - creating a new one.');
  }

  await test.step('Keys tab: Add key → Create new key → JSON → Create', async () => {
    await gcp.createJsonKey(jsonPath);
    fs.chmodSync(jsonPath, 0o600);
  });

  const raw = fs.readFileSync(jsonPath, 'utf8');
  const key = JSON.parse(raw) as Record<string, string>;
  expect(key, 'downloaded key').toMatchObject({ type: 'service_account', client_email: email });
  await expect(gcp.keyRow(key.private_key_id).first(), 'new key listed on the Keys tab').toBeVisible();

  // Same as `base64 -w 0 key.json`: one line, no wrapping.
  fs.writeFileSync(b64Path, Buffer.from(raw).toString('base64'), { mode: 0o600 });
  console.log(`New key ${key.private_key_id} saved: ${jsonPath} (+ .b64)`);
  choose(b64Path);
});
