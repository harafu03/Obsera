<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, message } from '../api/client'
import { useSession } from '../stores/session'
import { formatResponseMs, formatUptime, responsePeriods, responsePeriodLabel, type HttpHistory, type ResponsePeriod } from '../components/http-metrics'
import MetricInfo from '../components/MetricInfo.vue'
import { observeWorkspace } from '../api/realtime'

const DashboardView = defineAsyncComponent(() => import('../components/DashboardView.vue'))
const ResponseChart = defineAsyncComponent(() => import('../components/ResponseChart.vue'))

type Row = Record<string, any>
const route = useRoute()
const router = useRouter()
const session = useSession()
const rows = ref<Row[]>([])
const history = ref<Row[]>([])
const checks = ref<Row[]>([])
const responseHistory = ref<HttpHistory>()
const period = ref<ResponsePeriod>('24h')
const detail = ref<Row>({})
const summary = ref<Row>({})
const usage = ref<Row>({})
const incident = ref<Row | null>(null)
const input = ref('')
const webhook = ref('')
const channelName = ref('Discord')
const label = ref('')
const currentPassword = ref('')
const password = ref('')
const monitors = ref<Row[]>([])
const dnsChanges = ref<Row[]>([])
const error = ref('')
const notice = ref('')
const busy = ref(false)
const loading = ref(true)
const tab = ref('Overview')
const page = computed(() => String(route.name))
const tabs = ['Overview', 'HTTP', 'SSL', 'DNS', 'Incidents', 'Settings']
const title = computed(() => ({ dashboard: '대시보드', domains: '도메인', incidents: '장애 이력',
  notifications: '알림 설정', account: '계정 설정' }[page.value] ?? detail.value.hostname ?? '도메인 상세'))
const selectedCheck = computed(() => checks.value.find(({ type }) => type === tab.value))
let sequence = 0

const get = async (path: string) => (await api.get(path)).data
const formatDate = (value?: string) => value ? new Date(value).toLocaleString('ko-KR') : '—'
const formatNumber = (value: unknown, suffix = '', digits = 0) =>
  value == null ? '—' : `${Number(value).toLocaleString('ko-KR', { maximumFractionDigits: digits })}${suffix}`

async function load() {
  const run = ++sequence
  const pageName = page.value
  try {
    if (pageName === 'domains') {
      const result = await Promise.all([get('/domains'), get('/plans/usage')])
      if (run === sequence) [rows.value, usage.value] = result
    } else if (pageName === 'detail') {
      const id = String(route.params.id)
      const base = `/domains/${id}`
      const result = await Promise.all([get(base), get(`${base}/checks`), get(`${base}/metrics`),
        get(`/dashboard/http-history?domainId=${encodeURIComponent(id)}&period=${period.value}`), get(`/incidents?domainId=${encodeURIComponent(id)}`), get(`${base}/monitors`), get(`${base}/dns-changes`)])
      if (run === sequence) {
        [detail.value, checks.value, summary.value, responseHistory.value, rows.value, monitors.value, dnsChanges.value] = result
        if (loading.value) label.value = detail.value.label ?? ''
      }
    } else if (pageName === 'incidents') {
      const result = await get('/incidents')
      if (run === sequence) rows.value = result
      const id = route.query.incident
      if (typeof id === 'string' && /^\d+$/.test(id) && !incident.value) {
        const selected = await get(`/incidents/${id}`)
        if (run === sequence && !incident.value) incident.value = selected
      }
    } else if (pageName === 'notifications') {
      const result = await Promise.all([get('/notification-channels'), get('/notification-channels/deliveries')])
      if (run === sequence) [rows.value, history.value] = result
    } else if (pageName === 'account') {
      const result = await Promise.all([get('/plans/current'), get('/plans/usage')])
      if (run === sequence) [summary.value, usage.value] = result
    }
  } catch (cause) {
    if (run === sequence) error.value = message(cause)
  } finally {
    if (run === sequence) loading.value = false
  }
}

async function act(work: () => Promise<unknown>, confirmation = '') {
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    await work()
    notice.value = confirmation
    await load()
  } catch (cause) {
    error.value = message(cause)
  } finally {
    busy.value = false
  }
}

async function addDomain() {
  await act(async () => {
    const { data } = await api.post('/domains', { domain: input.value })
    input.value = ''
    await router.push(`/domains/${data.id}`)
  })
}
async function removeDomain() {
  if (!window.confirm(`${detail.value.hostname} 도메인과 검사 기록을 삭제할까요?`)) return
  await act(async () => {
    await api.delete(`/domains/${detail.value.id}`)
    await router.push('/domains')
  })
}
async function addChannel() {
  await act(async () => {
    await api.post('/notification-channels', { name: channelName.value, webhook: webhook.value })
    webhook.value = ''
  }, '채널을 저장했습니다. 등록한 채널에서 테스트 알림을 보낼 수 있습니다.')
}
async function showIncident(id: string) {
  await act(async () => { incident.value = await get(`/incidents/${id}`) })
}

async function changePassword() {
  await act(async () => {
    await api.patch('/auth/password', { currentPassword: currentPassword.value, password: password.value })
    currentPassword.value = ''
    password.value = ''
    await session.logout()
    await router.replace('/login')
  })
}
async function removeChannel(id: string) {
  if (window.confirm('Discord 채널과 발송 기록을 삭제할까요?')) {
    await act(() => api.delete(`/notification-channels/${id}`), '채널을 삭제했습니다.')
  }
}

watch(() => route.fullPath, () => {
  loading.value = true
  error.value = ''
  notice.value = ''
  incident.value = null
  detail.value = {}
  tab.value = 'Overview'
  void load()
}, { immediate: true })
watch(period, () => {
  responseHistory.value = undefined
  void load()
})
let timer: ReturnType<typeof setInterval>
let stopRealtime: (() => void) | undefined
onMounted(() => {
  const reload = () => { if (page.value !== 'dashboard' && !busy.value && !loading.value) void load() }
  timer = setInterval(reload, 10000)
  watch(page, (value) => {
    stopRealtime?.()
    stopRealtime = value === 'dashboard' ? undefined : observeWorkspace(reload)
  }, { immediate: true })
})
onUnmounted(() => { clearInterval(timer); stopRealtime?.(); sequence++ })
</script>

<template>
  <div class="workspace">
    <aside class="sidebar">
      <RouterLink class="brand" to="/"><span class="brand-mark">O</span> Obsera</RouterLink>
      <nav aria-label="워크스페이스">
        <RouterLink to="/">대시보드</RouterLink>
        <RouterLink to="/domains">도메인</RouterLink>
        <RouterLink to="/incidents">장애 이력</RouterLink>
        <RouterLink to="/notifications">알림 설정</RouterLink>
        <RouterLink to="/account">계정 설정</RouterLink>
      </nav>
      <button class="logout" :disabled="busy" @click="act(async () => { await session.logout(); await router.push('/login') })">로그아웃</button>
    </aside>
    <main class="content">
      <DashboardView v-if="page === 'dashboard'" />
      <template v-else>
      <header class="page-header">
        <div><RouterLink v-if="page === 'detail'" to="/domains">도메인 목록</RouterLink><h1>{{ title }}</h1></div>
      </header>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="loading" role="status" class="muted">불러오는 중…</p>

      <template v-else-if="page === 'domains'">
        <section class="panel">
          <h2>도메인 등록</h2>
          <p class="muted">등록 도메인 {{ usage.domains ?? '—' }} / {{ usage.limits?.domains ?? '—' }}</p>
          <form class="inline" @submit.prevent="addDomain">
            <input v-model="input" class="domain-input" aria-label="도메인" placeholder="example.com" required maxlength="2048" />
            <button class="primary" :disabled="busy">관제 시작</button>
          </form>
        </section>
        <section class="panel"><h2>등록 도메인</h2>
          <p v-if="!rows.length" class="muted">등록된 도메인이 없습니다.</p>
          <div v-for="domain in rows" :key="domain.id" class="list-row domain-row">
            <RouterLink :to="`/domains/${domain.id}`" :title="domain.label || domain.hostname">{{ domain.label || domain.hostname }}</RouterLink>
            <span class="status" :data-status="domain.status">{{ domain.status }}</span>
            <span>최근 {{ domain.windowDays }}일 가동률 · 관측된 검사 기준 {{ formatUptime(domain.uptime) }}<br /><small>성공 {{ domain.successes }} / 검사 {{ domain.eligibleSamples }}</small></span>
            <span>최근 {{ domain.windowDays }}일 평균 HTTP 응답 {{ formatResponseMs(domain.average_ms) }}</span>
            <span>SSL {{ formatNumber(domain.ssl_days, '일') }}</span>
            <span class="muted">{{ formatDate(domain.last_checked_at) }}</span>
          </div>
        </section>
      </template>

      <template v-else-if="page === 'detail'">
        <nav class="tabs" aria-label="도메인 상세">
          <button v-for="name in tabs" :key="name" :aria-pressed="name === tab" @click="tab = name">{{ name }}</button>
        </nav>
        <template v-if="tab === 'Overview'">
          <div class="cards">
            <div class="panel stat stat-with-info"><span>최근 {{ summary.windowDays }}일 HTTP 가동률 · 관측된 검사 기준</span>
              <MetricInfo label="HTTP 가동률" explanation="보관 기간에 성공 또는 실패로 판정한 HTTP 검사 중 성공한 비율이에요. 결과를 확인할 수 없었거나 관제를 쉬는 동안은 계산에서 제외해요." />
              <strong>{{ formatUptime(summary.uptime) }}</strong><small>성공 {{ summary.successes }} / 검사 {{ summary.eligibleSamples }}</small>
            </div>
            <div class="panel stat stat-with-info"><span>최근 {{ summary.windowDays }}일 평균 HTTP 응답</span>
              <MetricInfo label="평균 응답" explanation="보관 기간에 성공한 HTTP 검사가 응답을 받기까지 걸린 평균 시간이에요. ms는 1초의 1,000분의 1이고, 값이 작을수록 빨라요." />
              <strong>{{ formatResponseMs(summary.averageMs) }}</strong>
            </div>
            <div class="panel stat" v-for="check in checks" :key="check.type"><span>{{ check.type === 'DOMAIN_EXPIRY' ? 'RDAP 진단' : check.type }}</span><strong class="status" :data-status="check.status">{{ check.status === 'UNKNOWN' ? '확인 불가' : check.status }}</strong></div>
          </div>
          <section class="panel"><h2>HTTP 응답시간</h2>
            <div class="tabs" aria-label="응답시간 기간">
              <button v-for="{ value, label: name } in responsePeriods" :key="value" :aria-pressed="value === period" @click="period = value">{{ name }}</button>
            </div>
            <template v-if="responseHistory">
              <p class="muted">최근 {{ responsePeriodLabel(period) }} 평균 HTTP 응답 {{ formatResponseMs(responseHistory.averageMs) }}</p>
              <ResponseChart v-if="responseHistory.points.length" :points="responseHistory.points" :start="responseHistory.start" :end="responseHistory.end" :gap-ms="responseHistory.gapMs" />
              <p v-else class="muted">선택 기간에 수집된 HTTP 검사 결과가 없습니다.</p>
            </template>
          </section>
          <section class="panel"><h2>도메인 만료</h2>
            <p v-for="check in checks.filter(({ type }) => type === 'DOMAIN_EXPIRY')" :key="check.type">{{ check.details?.registrar ?? '등록기관 미확인' }} · {{ formatDate(check.details?.expiresAt) }} · {{ check.status }}</p>
          </section>
        </template>
        <section v-else-if="tab === 'Settings'" class="panel">
          <h2>도메인 설정</h2>
          <form class="inline" @submit.prevent="act(() => api.patch(`/domains/${detail.id}`, { label }), '이름을 저장했습니다.')">
            <input v-model="label" aria-label="표시 이름" placeholder="표시 이름" maxlength="120" /><button :disabled="busy">저장</button>
          </form>
          <div v-for="monitor in monitors" :key="monitor.id" class="list-row">
            <strong>{{ monitor.type }}</strong><span>{{ monitor.status }}</span>
            <button :disabled="busy" @click="act(() => api.post(`/monitors/${monitor.id}/${monitor.enabled ? 'pause' : 'resume'}`))">{{ monitor.enabled ? '일시정지' : '재개' }}</button>
          </div>
          <button class="danger" :disabled="busy" @click="removeDomain">도메인 삭제</button>
        </section>
        <section v-else-if="tab !== 'Incidents'" class="panel">
          <h2>{{ tab }} 최근 검사</h2>
          <p v-if="selectedCheck?.checked_at">{{ selectedCheck.status }} · {{ formatDate(selectedCheck.checked_at) }} · {{ formatNumber(selectedCheck.duration_ms, ' ms') }}</p>
          <pre v-if="selectedCheck?.details">{{ JSON.stringify(selectedCheck.details, null, 2) }}</pre>
          <p v-else class="muted">저장된 검사 결과가 없습니다.</p>
          <template v-if="tab === 'DNS'">
            <h3>레코드 변경 이력</h3>
            <p v-if="!dnsChanges.length" class="muted">기록된 DNS 변경이 없습니다.</p>
            <details v-for="change in dnsChanges" :key="change.id">
              <summary>{{ formatDate(change.created_at) }}</summary>
              <pre>{{ JSON.stringify(change.details, null, 2) }}</pre>
            </details>
          </template>
        </section>
      </template>

      <section v-if="!loading && (page === 'incidents' || (page === 'detail' && tab === 'Incidents'))" class="panel">
        <h2>장애 기록</h2>
        <p v-if="!rows.length" class="muted">기록된 장애가 없습니다.</p>
        <div v-for="row in rows" :key="row.id" class="list-row">
          <button @click="showIncident(row.id)">{{ row.hostname }} · {{ row.type }}</button>
          <span>{{ row.cause }}</span><span>{{ formatDate(row.opened_at) }}</span>
          <span>{{ row.resolved_at ? formatDate(row.resolved_at) : '진행 중' }}</span><span>{{ formatNumber(row.duration_seconds, '초') }}</span>
        </div>
        <section v-if="incident"><h3>상태 변경 이력</h3>
          <p v-for="event in incident.events" :key="event.id">{{ event.details.from }} → {{ event.kind === 'DNS_CHANGED' ? 'DNS 레코드 변경' : event.details.to }} · {{ formatDate(event.created_at) }}</p>
        </section>
      </section>

      <template v-if="!loading && page === 'notifications'">
        <section class="panel"><h2>Discord 채널</h2>
          <ol v-if="!rows.length" class="muted">
            <li>Discord에서 알림을 받을 채널의 채널 설정 → 연동 → 웹후크로 이동해 웹후크를 만들고 URL을 복사하세요.</li>
            <li>아래에 Webhook URL을 붙여넣고 채널을 등록하세요.</li>
            <li>등록한 채널에서 테스트 알림 보내기를 누르고 발송 이력을 확인하세요.</li>
          </ol>
          <form class="stack" @submit.prevent="addChannel">
            <label>채널 이름<input v-model="channelName" required maxlength="120" /></label>
            <label>Webhook URL<input v-model="webhook" type="password" required maxlength="400" autocomplete="off" /></label>
            <button class="primary" :disabled="busy">채널 등록</button>
          </form>
          <div v-for="channel in rows" :key="channel.id" class="list-row">
            <strong>{{ channel.name }}</strong>
            <button :disabled="busy" @click="act(() => api.patch(`/notification-channels/${channel.id}`, { enabled: !channel.enabled }))">{{ channel.enabled ? '비활성화' : '활성화' }}</button>
            <button :disabled="busy || !channel.enabled" @click="act(() => api.post(`/notification-channels/${channel.id}/test`), '테스트를 예약했습니다. 발송 이력에서 결과를 확인하세요.')">테스트 알림 보내기</button>
            <button :disabled="busy" @click="removeChannel(channel.id)">삭제</button>
          </div>
        </section>
        <section class="panel"><h2>발송 이력</h2>
          <p v-if="!history.length" class="muted">발송 기록이 없습니다.</p>
          <div v-for="delivery in history" :key="delivery.id" class="list-row">{{ delivery.name }} · {{ delivery.status }} · {{ delivery.attempt }}회 · {{ formatDate(delivery.created_at) }}</div>
        </section>
      </template>

      <section v-if="!loading && page === 'account'" class="panel">
        <h2>내 계정</h2><p>{{ session.user?.email }}</p>
        <p>현재 요금제 <strong>{{ summary.plan }}</strong></p>
        <p>등록 도메인 {{ usage.domains }} / {{ usage.limits?.domains }}</p>
        <h2>비밀번호 변경</h2>
        <form class="stack" @submit.prevent="changePassword">
          <label>현재 비밀번호<input v-model="currentPassword" required maxlength="128" type="password" autocomplete="current-password" /></label>
          <label>새 비밀번호<input v-model="password" required minlength="9" maxlength="128" type="password" autocomplete="new-password" /></label>
          <button :disabled="busy">변경하고 다시 로그인</button>
        </form>
      </section>
      </template>
    </main>
  </div>
</template>
