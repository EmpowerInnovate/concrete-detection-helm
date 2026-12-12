import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { deployCfg, loadProviderConfig, workflowInputs } from '../lib/config';
import { GitHubActions } from '../lib/github';
import { DEPLOYED_URL_FILE } from '../lib/paths';

/**
 * Replaces the manual GitHub step: Actions → "<cloud>-deploy crack detection" → Run workflow
 * on the cluster you created (DEPLOY_PROVIDER = gke | eks | aks | do), then follows the run.
 * On success it reads the app URL from the run summary, waits until the app answers there,
 * and hands the URL to the app checks (tests/app.spec.ts) that run next.
 *
 * Every value comes from e2e/.env (see .env.example). Runs only with DEPLOY=1 (npm run deploy*).
 */

test.skip(!deployCfg.enabled, 'Deploy runs only with DEPLOY=1 (npm run deploy)');

// Close this step's Chrome window as soon as it succeeds (the run is followed to the end anyway).
// A failed step keeps its window open, so you can see where it stopped.
// Close the Chrome window when the test ends, passed or failed (a failure screenshot is kept first).
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
    const shot = await page.screenshot({ timeout: 10_000 }).catch(() => null);
    if (shot) await testInfo.attach('screenshot at failure', { body: shot, contentType: 'image/png' });
  }
  await page.close().catch(() => {});
});

test(`${deployCfg.action} crack-detection on ${deployCfg.provider || '?'}`, async ({ page, request }) => {
  test.setTimeout(deployCfg.timeoutMs + deployCfg.appWaitMs + (deployCfg.manualForm ? deployCfg.manualWaitMs : 0) + 10 * 60_000);

  const c = loadProviderConfig();
  if (deployCfg.action !== 'deploy' && !c.hasAction) {
    throw new Error(`DEPLOY_ACTION=${deployCfg.action} is not supported by ${c.workflowFile} (eks/aks: deploy | uninstall, do: deploy | remove-dns-record).`);
  }
  console.log(`Cluster "${c.clusterName}" on ${c.provider}, domain: ${c.domain || '(empty -> <ip>.sslip.io)'}`);

  fs.rmSync(DEPLOYED_URL_FILE, { force: true });
  const gh = new GitHubActions(page, c.repo);
  let runUrl = '';

  await test.step(`Start ${c.workflowFile} in ${c.repo}`, async () => {
    const { inputs, secret } = workflowInputs(c);
    console.log(`Starting ${c.workflowFile}:`);
    runUrl = await gh.startWorkflow(c.workflowFile, inputs, secret, {
      manual: deployCfg.manualForm,
      manualWaitMs: deployCfg.manualWaitMs,
    });
    console.log(`Run started: ${runUrl}`);
  });

  if (!deployCfg.waitForRun) return;

  await test.step('Wait for the run to finish', async () => {
    const status = await gh.waitForRun(runUrl, deployCfg.timeoutMs);
    if (!/^Success$/i.test(status)) {
      const steps = await gh.failedSteps(runUrl);
      throw new Error(
        `The ${c.provider.toUpperCase()} run ended with: ${status}\n` +
          (steps.length ? `Failed step${steps.length > 1 ? 's' : ''}:\n${steps.map((x) => `  - ${x}`).join('\n')}\n` : '') +
          `Logs: ${runUrl}`,
      );
    }
  });

  if (deployCfg.action !== 'deploy') return;

  const appUrl = await test.step('Read the app URL from the run summary', async () => {
    const url = (await gh.galleryUrlFromSummary()) || (c.domain ? `https://${c.domain}` : '');
    expect(url, 'app URL (run summary has no "Gallery:" line and the domain is empty)').not.toBe('');
    console.log(`App URL: ${url}/`);
    return url;
  });

  await test.step('App answers at that URL', async () => {
    // DNS and the load balancer can lag a little behind the workflow.
    const insecure = deployCfg.tlsMode !== 'letsencrypt';
    await expect
      .poll(
        async () => (await request.get(`${appUrl}/`, { ignoreHTTPSErrors: insecure, timeout: 15_000 }).catch(() => null))?.status() ?? 0,
        { timeout: deployCfg.appWaitMs, intervals: [10_000] },
      )
      .toBe(200);
  });

  // The app checks (project "app") read this file to know where to point.
  fs.mkdirSync(path.dirname(DEPLOYED_URL_FILE), { recursive: true });
  fs.writeFileSync(DEPLOYED_URL_FILE, appUrl);
});
