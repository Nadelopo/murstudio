import { createApp } from 'vue'
import { takeFragment } from './keys'
import './common.css'
import Phone from './Phone.vue'

const fragment = takeFragment()
window.addEventListener('hashchange', () => {
  if (location.hash) {
    location.reload()
  }
})

createApp(Phone, { fragment }).mount('#app')
