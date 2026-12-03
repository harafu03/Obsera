type MetricNumber = number | string | null | undefined

function formatMetric(value: MetricNumber, unit: string) {
  return value == null
    ? '데이터 없음'
    : `${Number(value).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}${unit}`
}

export const formatResponseMs = (value: MetricNumber) => formatMetric(value, ' ms')
export const formatUptime = (value: MetricNumber) => formatMetric(value, '%')

export const responsePeriods = [
  { value: '1h', label: '1시간' },
  { value: '24h', label: '24시간' },
  { value: '7d', label: '7일' },
] as const

export type ResponsePeriod = typeof responsePeriods[number]['value']
export const responsePeriodLabel = (period: ResponsePeriod) =>
  responsePeriods.find(({ value }) => value === period)?.label

export type HttpHistory = {
  start: string
  end: string
  gapMs: number
  averageMs: number | null
  points: { checked_at: string; duration_ms: number | null; outcome: string }[]
}
