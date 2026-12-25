import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  forbidOnly: !!process.env.CI,
  // On GitHub, "github" puts each failure next to the check that found it.
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  projects: [
    // WebKit is the engine inside iPhone Safari.
    { name: 'webkit', use: devices['iPhone 15'] },
    { name: 'chromium', use: { ...devices['iPhone 15'], browserName: 'chromium' } },
  ],
});
