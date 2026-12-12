import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const channel = process.env.BROWSER_CHANNEL ??
  (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined)
const baseURL = 'https://localhost:4743'

export default defineConfig({
  testDir: './tests/web',
  outputDir: './test-results-web',
  workers: 1,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel,
    baseURL,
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
  webServer: {
    env: {
      MUR_WEB_HOST: '127.0.0.1', MUR_WEB_ORIGIN: baseURL, MUR_WEB_STATE: ':memory:',
      MUR_TLS_KEY: '', MUR_TLS_CERT: '',
    },
    command: 'node dist-service/main.js',
    url: baseURL,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
  },
})
