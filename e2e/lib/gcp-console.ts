import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Page object for the IAM & Admin → Service accounts pages of the Google Cloud Console.
 *
 * All Console selectors live here. Google changes this UI from time to time; when a locator
 * stops matching, run the failing step with `--debug` ("Pick locator") and update it here.
 */
export class GcpConsole {
  constructor(
    readonly page: Page,
    readonly projectId: string,
  ) {}

  private url(path: string) {
    return `https://console.cloud.google.com${path}?project=${encodeURIComponent(this.projectId)}`;
  }

  /** Navigate and fail fast with a clear message if the saved Google session has expired. */
  async goto(path: string): Promise<void> {
    await this.page.goto(this.url(path), { waitUntil: 'domcontentloaded' });
    if (new URL(this.page.url()).hostname === 'accounts.google.com') {
      throw new Error('Google session expired or missing. Run `npm run auth` in e2e/ and sign in again.');
    }
    await this.dismissPopups();
  }

  /** Close first-visit banners/tours that can cover the page. Best effort only. */
  private async dismissPopups(): Promise<void> {
    for (const name of ['Dismiss', 'Got it', 'OK, got it', 'No thanks']) {
      const button = this.page.getByRole('button', { name, exact: true }).first();
      if (await button.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await button.click().catch(() => {});
      }
    }
  }

  async openServiceAccountList(): Promise<void> {
    await this.goto('/iam-admin/serviceaccounts');
    await expect(this.page.getByRole('button', { name: /create service account/i }).first()).toBeVisible({
      timeout: 60_000,
    });
  }

  /** The row for `email` in the service account list. */
  serviceAccountRow(email: string): Locator {
    return this.page.getByRole('row').filter({ hasText: email });
  }

  /** True when the service account is listed in the project (i.e. you can see it in the console). */
  async serviceAccountVisible(email: string): Promise<boolean> {
    await this.openServiceAccountList();
    // The table renders after the page frame; give it a moment before deciding.
    return this.serviceAccountRow(email)
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
  }

  /** From the list: open the account and switch to its Keys tab. */
  async openKeysTab(email: string): Promise<void> {
    await this.page.getByRole('link', { name: email, exact: true }).click();
    await this.page.waitForURL(/\/iam-admin\/serviceaccounts\/details\//);
    await this.page.getByRole('tab', { name: 'Keys', exact: true }).click();
    await expect(this.page.getByRole('button', { name: 'Add key' })).toBeVisible();
  }

  /** Row in the Keys table for a key ID. */
  keyRow(keyId: string): Locator {
    return this.page.getByRole('row').filter({ hasText: keyId });
  }

  /** True when the key is listed on the Keys tab and not disabled. */
  async keyIsActive(keyId: string): Promise<boolean> {
    const row = this.keyRow(keyId).first();
    if (!(await row.isVisible({ timeout: 10_000 }).catch(() => false))) return false;
    return !/disabled/i.test(await row.innerText());
  }

  /** Keys tab: Add key → Create new key → JSON → Create; saves the downloaded file to `savePath`. */
  async createJsonKey(savePath: string): Promise<void> {
    await this.page.getByRole('button', { name: 'Add key' }).click();
    await this.page.getByRole('menuitem', { name: 'Create new key' }).click();

    const dialog = this.page.getByRole('dialog').filter({ hasText: /create private key/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('radio', { name: /JSON/ }).check();

    const download = this.page.waitForEvent('download', { timeout: 60_000 });
    const policyError = this.page
      .getByText(/key creation is disabled|iam\.disableServiceAccountKeyCreation/i)
      .first()
      .waitFor({ timeout: 60_000 })
      .then(() => 'blocked' as const);

    download.catch(() => {}); // if key creation is blocked, the download waiter times out; ignore it
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    const result = await Promise.race([download, policyError]);
    if (result === 'blocked') {
      throw new Error(
        'Key creation is blocked by the organization policy iam.disableServiceAccountKeyCreation. ' +
          'Allow it for this project, or set GCP_SA_KEY_FILE to an existing key.',
      );
    }
    policyError.catch(() => {}); // the losing waiter times out; ignore it
    await result.saveAs(savePath);

    // Confirmation dialog: "Private key saved to your computer".
    const saved = this.page.getByRole('dialog').filter({ hasText: /private key saved/i });
    await expect(saved).toBeVisible();
    await saved.getByRole('button', { name: 'Close' }).click();
    await expect(saved).toBeHidden();
  }
}
