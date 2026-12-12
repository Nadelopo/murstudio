import { takeFragment } from './keys'

// Стираем приглашение до загрузки страницы и любых действий пользователя.
const fragment = takeFragment()
window.addEventListener('hashchange', () => {
  if (!location.hash) return
  // При замене ссылки внутри той же вкладки навигации может не быть.
  // Закрываем старый документ и читаем новые права тем же путём, что при входе.
  if (location.pathname === '/obs' || location.pathname === '/phone') location.reload()
  else takeFragment()
})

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
    const { default: Phone } = await import('./AdminPhone.vue')
    createApp(Phone, { fragment }).mount(host)
  } else {
    const { default: Admin } = await import('./Admin.vue')
    createApp(Admin).mount(host)
  }
}

void boot()
