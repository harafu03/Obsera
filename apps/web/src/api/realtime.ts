import { io } from 'socket.io-client'
import { refresh, watchAccessToken } from './client'

const events = ['monitor.check.completed', 'monitor.status.changed', 'incident.created', 'incident.resolved', 'notification.sent']

export function observeWorkspace(update: () => void, connection: (online: boolean) => void = () => {}) {
  const socket = io({ autoConnect: false })
  let queued: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (queued) clearTimeout(queued)
    queued = setTimeout(update, 150)
  }
  for (const event of events) socket.on(event, schedule)
  socket.on('connect', () => { connection(true); schedule() })
  socket.on('disconnect', (reason) => {
    connection(false)
    if (reason === 'io server disconnect') void refresh()
  })
  socket.on('connect_error', () => connection(false))
  const unwatch = watchAccessToken((token) => {
    socket.disconnect()
    if (token) {
      socket.auth = { token }
      socket.connect()
    }
  })
  return () => {
    unwatch()
    if (queued) clearTimeout(queued)
    socket.disconnect()
  }
}
