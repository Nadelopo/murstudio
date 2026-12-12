import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { extended, studioPort, studio as baseURL, mobile } from './tests/support/addresses'

const channel = process.env.BROWSER_CHANNEL ??
  (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined)
const soak = Boolean(process.env.MUR_STUDIO_SOAK_SECONDS)
const recording = '**/studio-soak.spec.ts'

export default defineConfig({
  testDir: './tests/browser',
  testMatch: soak ? recording : '**/*.spec.ts',
  testIgnore: soak ? [] : recording,
  outputDir: extended ? '.qa/extended' : 'test-results',
  workers: 1,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    channel,
    baseURL,
    headless: true,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    permissions: [],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--disable-background-networking'],
    },
  },
  webServer: {
    env: {
      MUR_E2E: '1', MUR_STUDIO_PORT: String(studioPort),
      MUR_WEB_HOST: '127.0.0.1', MUR_WEB_ORIGIN: mobile,
      MUR_TLS_KEY: '', MUR_TLS_CERT: '',
    },
    command: 'node dist-studio/main.js',
    url: baseURL,
    reuseExistingServer: false,
  },
})
