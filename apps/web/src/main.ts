import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { router } from './router'
import { useSession } from './stores/session'
import './style.css'
import App from './App.vue'

const pinia = createPinia()
window.addEventListener('session-expired', () => {
  useSession(pinia).user = null
  void router.replace('/login')
})
createApp(App).use(pinia).use(router).mount('#app')
