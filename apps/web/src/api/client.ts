import axios from 'axios'

export const api = axios.create({ baseURL: '/api/v1', withCredentials: true })
let accessToken = ''
const observers = new Set<(token: string) => void>()

export function watchAccessToken(observer: (token: string) => void) {
  observers.add(observer)
  observer(accessToken)
  return () => { observers.delete(observer) }
}

export function authorize(token: string) {
  if (token === accessToken) return
  accessToken = token
  for (const observer of observers) observer(token)
}

api.interceptors.request.use((request) => {
  if (accessToken) request.headers.Authorization = `Bearer ${accessToken}`
  return request
})

let refreshing: Promise<boolean> | undefined
export function refresh() {
  refreshing ??= api.post('/auth/refresh')
    .then(({ data }) => { authorize(data.accessToken); return true })
    .catch(() => { authorize(''); return false })
    .finally(() => { refreshing = undefined })
  return refreshing
}

api.interceptors.response.use(undefined, async (error) => {
  const request = error.config
  if (error.response?.status === 401 && request && !request.url?.startsWith('/auth/') && !request.obseraRetried) {
    request.obseraRetried = true
    if (await refresh()) return api(request)
    window.dispatchEvent(new Event('session-expired'))
  }
  throw error
})

export function message(error: unknown) {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.message
    if (Array.isArray(detail)) return detail.join(', ')
    if (typeof detail === 'string') return detail
  }
  return '요청을 처리하지 못했습니다. 다시 시도하세요.'
}
