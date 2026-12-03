<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { api, message } from '../api/client'
import { formatResponseMs, formatUptime, responsePeriods, responsePeriodLabel, type HttpHistory, type ResponsePeriod } from './http-metrics'
import MetricInfo from './MetricInfo.vue'
import { observeWorkspace } from '../api/realtime'

const ResponseChart = defineAsyncComponent(() => import('./ResponseChart.vue'))
const statusLabels: Record<string, string> = {
  UP: '정상', DOWN: '장애', DEGRADED: '성능 저하', RECOVERING: '복구 확인 중',
  PENDING: '검사 대기', UNKNOWN: '확인 불가', PAUSED: '관제 중지', NO_DATA: '데이터 없음',
}
const monitorIcons: Record<string, string> = { HTTP: '◎', SSL: '◇', DNS: '⌘', DOMAIN_EXPIRY: '◷' }
type SqlNumber = number | string
type Certificate = { id: string; hostname: string; expires_at: string | null; remainingDays: number | null }
type Domain = { id: string; hostname: string; label: string | null; status: string; uptime: SqlNumber | null; successes: SqlNumber; eligibleSamples: SqlNumber; average_ms: SqlNumber | null; ssl_status: string; dns_status: string; rdap_status: string; ssl_days: number | null; ssl_expires_at: string | null; last_checked_at: string | null }
type Summary = { domains: number; up: number; down: number; other: number; statuses: Record<string, number>; averageResponseMs: SqlNumber | null; incidents: number; expiry: Certificate[]; sslUnknown: Certificate[]; updatedAt: string }
type Segment = { start: string; end: string; status: string; incidentId: string | null; incidentCause: string | null }
type History = HttpHistory & { timelineStart: string; uptime: number | null; successes: number; eligibleSamples: number; timeline: Segment[] }
type Activity = { id: string; domain_id: string; hostname: string; type: string; kind: string; details: { to?: string }; created_at: string }
type Incident = { id: string; domain_id: string; hostname: string; type: string; cause: string; opened_at: string; resolved_at: string | null }
type Delivery = { id: string; name: string; status: string; created_at: string }

const summary = shallowRef<Summary>()
const domains = shallowRef<Domain[]>([])
const activity = shallowRef<Activity[]>([])
const incidents = shallowRef<Incident[]>([])
const deliveries = shallowRef<Delivery[]>([])
const history = shallowRef<History>()
const selected = ref('')
const offset = ref('')
const previousOffsets = ref<string[]>([])
const period = ref<ResponsePeriod>('24h')
const error = ref('')
const chartError = ref('')
const loading = ref(true)
const historyLoading = ref(false)
const connected = ref(false)
const activeSegment = ref<Segment>()
const failed = computed(() => history.value?.points.filter((point) => point.outcome === 'FAILURE').length ?? 0)
const formatDate = (value?: string | null) => value ? new Date(value).toLocaleString('ko-KR') : '—'
const formatNumber = (value: SqlNumber | null | undefined, suffix = '') => value == null ? '—' : `${Number(value).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}${suffix}`
const label = (status: string) => statusLabels[status] ?? status
const diagnoses = (domain: Domain) => [
  { type: 'SSL', status: domain.ssl_status },
  { type: 'DNS', status: domain.dns_status },
  { type: 'RDAP', status: domain.rdap_status },
].filter((entry) => entry.status !== 'UP')
const fetch = async <T,>(url: string) => (await api.get<T>(url)).data
const relative = (date: string) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000))
  if (minutes < 1) return '방금 전'
  if (minutes < 60) return `${minutes}분 전`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}시간 전`
  return `${Math.floor(minutes / 1440)}일 전`
}
const expired = (value: string | null) => value !== null && Date.parse(value) <= Date.now()
const risk = (days: number | null) => days === null ? '확인 불가' : days <= 1 ? '긴급' : days <= 7 ? '경고' : '주의'
let summaryRequest = 0
let historyRequest = 0

async function loadHistory() {
  const request = ++historyRequest
  if (!selected.value) {
    history.value = undefined
    return
  }
  try {
    const data = await fetch<History>(`/dashboard/http-history?domainId=${selected.value}&period=${period.value}`)
    if (request !== historyRequest) return
    history.value = data
    chartError.value = ''
    activeSegment.value = undefined
  } catch (cause) {
    if (request === historyRequest) chartError.value = message(cause)
  } finally {
    if (request === historyRequest) historyLoading.value = false
  }
}

async function load() {
  const request = ++summaryRequest
  try {
    const [next, list, changes, failures, notifications] = await Promise.all([
      fetch<Summary>('/dashboard/summary'),
      fetch<Domain[]>(`/domains?window=24h${offset.value ? `&after=${offset.value}` : ''}`),
      fetch<Activity[]>('/dashboard/activity'),
      fetch<Incident[]>('/incidents'),
      fetch<Delivery[]>('/notification-channels/deliveries'),
    ])
    if (request !== summaryRequest) return
    summary.value = next
    domains.value = list
    activity.value = changes.slice(0, 8)
    incidents.value = failures.slice(0, 5)
    deliveries.value = notifications.slice(0, 5)
    error.value = ''
    if (!list.some((domain) => domain.id === selected.value)) selected.value = list[0]?.id ?? ''
    else void loadHistory()
  } catch (cause) {
    if (request === summaryRequest) error.value = message(cause)
  } finally {
    if (request === summaryRequest) loading.value = false
  }
}

watch([selected, period], () => {
  history.value = undefined
  activeSegment.value = undefined
  chartError.value = ''
  historyLoading.value = !!selected.value
  void loadHistory()
})
watch(offset, () => void load())
function nextPage() {
  const last = domains.value.at(-1)
  if (!last) return
  previousOffsets.value.push(offset.value)
  offset.value = last.id
}
function previousPage() {
  offset.value = previousOffsets.value.pop() ?? ''
}

let poll: ReturnType<typeof setInterval>
let stop: () => void
onMounted(() => {
  void load()
  stop = observeWorkspace(() => void load(), (online) => { connected.value = online })
  poll = setInterval(() => void load(), 15000)
})
onUnmounted(() => {
  clearInterval(poll)
  stop?.()
  summaryRequest++
  historyRequest++
})

const cards = computed(() => [
  { label: '등록 도메인', icon: '◎', value: summary.value?.domains, explanation: '이 조직에 등록된 전체 도메인 수예요. 검사 대기 중이거나 관제를 멈춘 도메인도 포함해요.' },
  { label: '정상', icon: '✓', value: summary.value?.up, tone: 'UP', explanation: '현재 HTTP 관제가 정상으로 판단한 도메인 수예요. 인증서나 DNS의 진단 결과는 도메인 상태 표에서 따로 볼 수 있어요.' },
  { label: '장애', icon: '!', value: summary.value?.down, tone: 'DOWN', explanation: 'HTTP 검사 실패가 연속으로 발생해 현재 장애 상태인 도메인 수예요. 과거에 복구된 장애는 최근 장애 내역에서 볼 수 있어요.' },
  { label: '전체 도메인 · 최근 24시간 평균 HTTP 응답', icon: '◴', value: formatResponseMs(summary.value?.averageResponseMs), explanation: '최근 24시간에 성공한 HTTP 검사들의 평균 응답시간이에요. 값이 작을수록 더 빨리 응답한 거예요.' },
  { label: '최근 24시간 장애', icon: '◷', value: summary.value?.incidents, explanation: '최근 24시간 동안 새로 발생한 HTTP 장애 횟수예요. 이미 복구된 장애도 포함해요.' },
])
</script>

<template>
  <header class="page-header">
    <div>
      <h1>대시보드</h1>
      <div class="dashboard-meta">
        <span class="status" :data-status="connected ? 'UP' : 'UNKNOWN'" role="status">{{ connected ? '실시간 연결됨' : '실시간 연결 끊김 · 자동 갱신 중' }}</span>
        <span v-if="summary" class="muted">최근 갱신 {{ formatDate(summary.updatedAt) }}</span>
      </div>
    </div>
    <RouterLink class="primary button" to="/domains">도메인 등록</RouterLink>
  </header>
  <div v-if="error" class="panel dashboard-error" role="alert">
    <span>{{ error }}</span><button @click="load">다시 시도</button>
  </div>
  <div v-if="loading" class="cards dashboard-skeleton" role="status" aria-label="대시보드 불러오는 중">
    <div v-for="n in 5" :key="n" class="panel"></div>
  </div>
  <template v-else-if="summary">
    <section class="cards dashboard-kpis" aria-label="관제 요약">
      <div v-for="card in cards" :key="card.label" class="panel stat stat-with-info">
        <MetricInfo :label="card.label" :explanation="card.explanation" />
        <span class="dashboard-kpi-icon" :data-status="card.tone" aria-hidden="true">{{ card.icon }}</span>
        <span>{{ card.label }}</span><strong>{{ card.value ?? '—' }}</strong>
      </div>
    </section>

    <section class="panel">
      <div class="dashboard-heading"><h2>등록 도메인 상태</h2><span class="muted">기타 {{ summary.other }}개</span></div>
      <div v-if="summary.other" class="dashboard-meta">
        <template v-for="(count, status) in summary.statuses" :key="status">
          <span v-if="count && status !== 'UP' && status !== 'DOWN'" class="status" :data-status="status">{{ label(status) }} {{ count }}</span>
        </template>
      </div>
      <p v-if="!domains.length" class="muted">표시할 도메인이 없습니다.</p>
      <div v-else class="dashboard-table" tabindex="0" role="region" aria-label="도메인 상태 표">
        <table>
          <thead><tr><th>도메인</th><th>HTTP 상태</th><th>최근 24시간 가동률 · 관측된 검사 기준</th><th>최근 24시간 평균 HTTP 응답</th><th>SSL 만료</th><th>마지막 검사</th><th>진단</th></tr></thead>
          <tbody><tr v-for="domain in domains" :key="domain.id">
            <td><RouterLink :to="`/domains/${domain.id}`">{{ domain.label || domain.hostname }}</RouterLink></td>
            <td><span class="status" :data-status="domain.status">{{ label(domain.status) }}</span></td>
            <td>{{ formatUptime(domain.uptime) }}<br /><small>성공 {{ domain.successes }} / 검사 {{ domain.eligibleSamples }}</small></td>
            <td>{{ formatResponseMs(domain.average_ms) }}</td>
            <td>{{ domain.ssl_days === null ? '확인 불가' : expired(domain.ssl_expires_at) ? '만료됨' : formatNumber(domain.ssl_days, '일') }}</td>
            <td>{{ formatDate(domain.last_checked_at) }}</td>
            <td><span v-if="!diagnoses(domain).length" class="muted">—</span>
              <span v-for="entry in diagnoses(domain)" :key="entry.type" class="status dashboard-diagnosis" :data-status="entry.status">
                {{ entry.type }} {{ label(entry.status) }}
              </span>
            </td>
          </tr></tbody>
        </table>
      </div>
      <div v-if="previousOffsets.length || summary.domains > 50" class="dashboard-meta">
        <button :disabled="!previousOffsets.length" @click="previousPage">이전</button>
        <button :disabled="(previousOffsets.length + 1) * 50 >= summary.domains" @click="nextPage">다음</button>
      </div>
    </section>

    <section class="panel">
      <div class="dashboard-heading">
        <h2>HTTP 응답시간 추이</h2>
        <label v-if="domains.length">도메인<select v-model="selected"><option v-for="domain in domains" :key="domain.id" :value="domain.id">{{ domain.label || domain.hostname }}</option></select></label>
      </div>
      <div class="tabs" aria-label="응답시간 기간">
        <button v-for="{ value, label: name } in responsePeriods" :key="value" :aria-pressed="value === period" @click="period = value">{{ name }}</button>
      </div>
      <div v-if="chartError" class="dashboard-error" role="alert"><span>{{ chartError }}</span><button @click="loadHistory">다시 시도</button></div>
      <p v-else-if="historyLoading" class="muted" role="status">검사 이력을 불러오는 중…</p>
      <template v-else-if="history">
        <p class="muted">최근 {{ responsePeriodLabel(period) }} 평균 HTTP 응답 {{ formatResponseMs(history.averageMs) }} · 실패 {{ failed }}회</p>
        <ResponseChart v-if="history.points.length" :points="history.points" :start="history.start" :end="history.end" :gap-ms="history.gapMs" />
        <p v-else class="muted">선택 기간에 수집된 HTTP 검사 결과가 없습니다.</p>
      </template>
    </section>

    <section class="panel">
      <h2>최근 24시간 가동률 타임라인</h2>
      <p v-if="history">관측된 검사 기준 {{ formatUptime(history.uptime) }} · 성공 {{ history.successes }} / 검사 {{ history.eligibleSamples }}</p>
      <template v-if="history?.timeline.length">
        <div class="dashboard-timeline" aria-label="시간대별 서비스 상태">
          <button v-for="segment in history.timeline" :key="segment.start" class="timeline-segment" :data-status="segment.status"
            :style="{ flexGrow: Date.parse(segment.end) - Date.parse(segment.start) }"
            :aria-label="`${label(segment.status)} · ${formatDate(segment.start)} ~ ${formatDate(segment.end)}`"
            @mouseenter="activeSegment = segment" @focus="activeSegment = segment" @click="activeSegment = segment" />
        </div>
        <div class="dashboard-heading muted"><time>{{ formatDate(history.timelineStart) }}</time><time>{{ formatDate(history.end) }}</time></div>
        <div class="dashboard-meta">
          <span v-for="status in [...new Set(history.timeline.map((segment) => segment.status))]" :key="status" class="status" :data-status="status">{{ label(status) }}</span>
        </div>
        <p v-if="activeSegment">
          {{ label(activeSegment.status) }} · {{ formatDate(activeSegment.start) }} ~ {{ formatDate(activeSegment.end) }}
          <RouterLink v-if="activeSegment.incidentId" :to="`/incidents?incident=${activeSegment.incidentId}`">관련 장애{{ activeSegment.incidentCause ? ` · ${activeSegment.incidentCause}` : ` #${activeSegment.incidentId}` }}</RouterLink>
        </p>
      </template>
      <p v-else class="muted">최근 24시간 동안 표시할 상태 이력이 없습니다.</p>
    </section>

    <div class="dashboard-secondary">
      <section class="panel"><h2>SSL 만료 예정</h2>
        <p v-if="!summary.expiry.length" class="muted">30일 이내 만료 예정 인증서가 없습니다.</p>
        <div v-for="certificate in summary.expiry" :key="certificate.id" class="list-row">
          <RouterLink :to="`/domains/${certificate.id}`">{{ certificate.hostname }}</RouterLink>
          <span class="status" :data-status="(certificate.remainingDays ?? 31) <= 1 ? 'DOWN' : 'DEGRADED'">{{ risk(certificate.remainingDays) }}</span>
          <time>{{ formatDate(certificate.expires_at) }}</time>
          <span>{{ expired(certificate.expires_at) ? '만료됨' : formatNumber(certificate.remainingDays, '일') }}</span>
        </div>
        <div v-for="certificate in summary.sslUnknown" :key="certificate.id" class="list-row">
          <RouterLink :to="`/domains/${certificate.id}`">{{ certificate.hostname }}</RouterLink><span class="status" data-status="UNKNOWN">인증서 확인 불가</span>
        </div>
      </section>
      <section class="panel"><h2>최근 장애</h2>
        <p v-if="!incidents.length" class="muted">기록된 장애가 없습니다.</p>
        <div v-for="incident in incidents" :key="incident.id" class="list-row">
          <RouterLink :to="`/incidents?incident=${incident.id}`">{{ incident.hostname }}</RouterLink>
          <span class="status" :data-status="incident.resolved_at ? 'UP' : 'DOWN'">{{ incident.resolved_at ? '복구' : '진행 중' }}</span>
          <span>{{ incident.type }} · {{ incident.cause }}</span><time>{{ formatDate(incident.opened_at) }}</time>
        </div>
      </section>
      <section class="panel"><h2>최근 상태 변경</h2>
        <p v-if="!activity.length" class="muted">기록된 상태 변경이 없습니다.</p>
        <div v-for="event in activity" :key="event.id" class="list-row">
          <RouterLink :to="`/domains/${event.domain_id}`">{{ event.hostname }}</RouterLink>
          <span><span aria-hidden="true">{{ monitorIcons[event.type] }}</span> {{ event.type === 'DOMAIN_EXPIRY' ? 'RDAP' : event.type }}</span>
          <span class="status" :data-status="event.details.to">{{ event.kind === 'DNS_CHANGED' ? '레코드 변경' : label(event.details.to ?? 'UNKNOWN') }}</span>
          <time :datetime="event.created_at" :title="formatDate(event.created_at)">{{ relative(event.created_at) }} · {{ formatDate(event.created_at) }}</time>
        </div>
      </section>
      <section class="panel"><h2>최근 알림</h2>
        <p v-if="!deliveries.length" class="muted">발송 기록이 없습니다.</p>
        <div v-for="delivery in deliveries" :key="delivery.id" class="list-row">
          <span>{{ delivery.name }}</span><span class="status">{{ delivery.status }}</span><time>{{ formatDate(delivery.created_at) }}</time>
        </div>
      </section>
    </div>
  </template>
</template>
