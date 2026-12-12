import { takeFragment } from '../web/client/keys'

async function boot() {
  const host = document.getElementById('app')!
  if (location.pathname === '/obs' || location.pathname === '/obs/') {
    document.title = 'Мурстудия · Прозрачная сцена'
    const fragment = takeFragment()
    const reload = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'reload'
    const restored = reload && history.state?.privateOutput === true
    if (fragment || restored) {
      history.replaceState({ privateOutput: true }, '', location.pathname)
    }
    window.addEventListener('hashchange', () => location.reload())
    const { showViewer } = await import('./obs/viewer')
    showViewer(host, fragment || restored ? fragment : null)
  } else if (location.pathname === '/_engine') {
    if (!window.murPublish) return

    const { createOwner } = await import('./obs/owner')
    window.murOwner = createOwner()
    window.addEventListener('pagehide', () => window.murOwner?.close())
  } else {
    const [{ createApp }, { default: App }] = await Promise.all([import('vue'), import('./App.vue')])
    createApp(App).mount(host)
  }
}

boot()
