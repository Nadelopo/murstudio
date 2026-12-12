import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const channel = process.env.BROWSER_CHANNEL ??
  (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined)
const soak = !!process.env.MUR_SOAK_SECONDS
const soakTests = '**/soak.spec.ts'
const accessTests = /(?:^|[\\/])(?:approval|boundaries|rights)\.spec\.ts$/

// У каждого процесса свои сцены и штатный лимит WSS для одного IP.
// Быстрый прогон всех сценариев с одного ПК не должен исчерпывать чужую квоту.
const projects = soak
  ? [{ name: 'soak', testMatch: soakTests, use: { baseURL: 'https://localhost:4744' } }]
  : [
      { name: 'access', testMatch: accessTests, use: { baseURL: 'https://localhost:4743' } },
      {
        name: 'motion', testMatch: '**/*.spec.ts', testIgnore: [accessTests, soakTests],
        use: { baseURL: 'https://localhost:4745' },
      },
    ]

export default defineConfig({
  testDir: './tests/web',
  projects,
  outputDir: soak ? './test-results-web-soak' : './test-results-web',
  workers: 1,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel,
    ignoreHTTPSErrors: true,
    headless: true,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    permissions: [],
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--disable-background-networking'],
    },
  },
  webServer: projects.map(({ use: { baseURL } }) => ({
    env: {
      MUR_WEB_HOST: '127.0.0.1', MUR_WEB_ORIGIN: baseURL, MUR_WEB_STATE: ':memory:',
      MUR_TLS_KEY: '', MUR_TLS_CERT: '',
    },
    command: 'node dist-service/main.js',
    url: baseURL,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
  })),
})
