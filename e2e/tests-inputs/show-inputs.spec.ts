import { test } from '@playwright/test';
import { loadProviderConfig, workflowInputs } from '../lib/config';
import { checkInputs } from '../lib/workflow';

// npm run inputs:<cloud> - show what `npm run deploy:<cloud>` would put in the "Run workflow" form,
// without opening GitHub or Chrome. Secrets are shown only as their length.
test('show the deploy form values', () => {
  const c = loadProviderConfig();
  const { inputs, secret } = workflowInputs(c);
  checkInputs(c.workflowFile, inputs);
  console.log(`\nForm values for ${c.workflowFile} (profile settings above):`);
  for (const [k, v] of Object.entries(inputs)) {
    const shown = secret.includes(k) ? (v ? `(hidden, ${v.length} characters)` : '(empty)') : v === '' ? '(empty)' : v;
    console.log(`  ${k.padEnd(24)} = ${shown}`);
  }
  if (!inputs.domain) {
    console.log(
      '\nThe domain is EMPTY, so the app would be served on <ip>.sslip.io. To set it, put DOMAIN=<your-domain> in the\n' +
        "profile's cloud file named in the Settings line above (e.g. .env.mahesh.azure), and check DOMAIN is not set\n" +
        'empty in your shell (echo "[$DOMAIN]").',
    );
  }
});
