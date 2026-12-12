async function boot() {
  const host = document.getElementById('app')!
  if (location.pathname === '/obs' || location.pathname === '/obs/') {
    document.title = 'Мурстудия · Прозрачная сцена'
    const { showViewer } = await import('./obs/viewer')
    showViewer(host)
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
