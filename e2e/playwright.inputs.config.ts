import { defineConfig } from '@playwright/test';

// Used only by `npm run inputs:<cloud>`: prints the deploy form values, opens no browser.
export default defineConfig({ testDir: './tests-inputs', reporter: 'line', workers: 1 });
