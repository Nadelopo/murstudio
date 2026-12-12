import { takeFragment } from './keys'

// Стираем приглашение до загрузки страницы и любых действий пользователя.
const fragment = takeFragment()

async function boot() {
  const host = document.getElementById('app')!
  if (location.pathname === '/obs') {
    document.title = 'Мурстудия · Вывод'
    const { showOutput } = await import('./output')
    showOutput(host, fragment)
    return
  }

  const { createApp } = await import('vue')
  await import('./common.css')
  if (location.pathname === '/phone') {
    document.title = 'Мурстудия · Мимика'
    const { default: Phone } = await import('./Phone.vue')
    createApp(Phone, { fragment }).mount(host)
  } else {
    const { default: Panel } = await import('./Panel.vue')
    createApp(Panel).mount(host)
  }
}

void boot()
