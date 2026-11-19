import { createRouter, createWebHistory } from 'vue-router'
import { useSession } from '../stores/session'
import AuthView from '../views/AuthView.vue'

const workspace = () => import('../views/WorkspaceView.vue')
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: AuthView, meta: { public: true } },
    { path: '/register', name: 'register', component: AuthView, meta: { public: true } },
    { path: '/', name: 'dashboard', component: workspace },
    { path: '/domains', name: 'domains', component: workspace },
    { path: '/domains/:id(\\d+)', name: 'detail', component: workspace },
    { path: '/incidents', name: 'incidents', component: workspace },
    { path: '/notifications', name: 'notifications', component: workspace },
    { path: '/account', name: 'account', component: workspace },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  const session = useSession()
  await session.restore()
  if (!to.meta.public && !session.user) return '/login'
  if (to.meta.public && session.user) return '/'
})
