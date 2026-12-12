import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const channel = process.env.BROWSER_CHANNEL ??
  (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined)
const baseURL = 'http://localhost:4713'

export default defineConfig({
  testDir: './tests/browser',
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
    env: { MUR_E2E: '1' },
    command: 'pnpm exec vite preview --host localhost --port 4713 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
})
