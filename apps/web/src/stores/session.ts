import { defineStore } from 'pinia'
import { api, authorize, refresh } from '../api/client'

export const useSession = defineStore('session', {
  state: () => ({ user: null as { email: string } | null, initialized: false }),
  actions: {
    async restore() {
      if (this.initialized) return
      try {
        if (await refresh()) this.user = (await api.get('/auth/me')).data
      } finally {
        this.initialized = true
      }
    },
    async login(email: string, password: string) {
      const { data } = await api.post('/auth/login', { email, password })
      authorize(data.accessToken)
      this.user = (await api.get('/auth/me')).data
    },
    async logout() {
      await api.post('/auth/logout')
      authorize('')
      this.user = null
    },
  },
})
