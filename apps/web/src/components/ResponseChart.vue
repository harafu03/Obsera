<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { init, use, type EChartsType } from 'echarts/core'
import { LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

use([LineChart, ScatterChart, GridComponent, TooltipComponent, CanvasRenderer])
const props = defineProps<{ points: { checked_at: string; duration_ms: number | null; outcome: string }[]; start?: string; end?: string; gapMs?: number }>()
const container = ref<HTMLDivElement>()
let chart: EChartsType | undefined
let observer: ResizeObserver | undefined

function render() {
  const latency: [number, number | null][] = []
  const failures: [number, number][] = []
  const unknown: [number, number][] = []
  let previous: number | undefined
  for (const point of props.points) {
    const time = Date.parse(point.checked_at)
    if (previous !== undefined && props.gapMs && time - previous > props.gapMs) {
      latency.push([previous + props.gapMs, null])
    }
    latency.push([time, point.outcome === 'SUCCESS' ? point.duration_ms : null])
    if (point.outcome === 'FAILURE') failures.push([time, 0])
    if (point.outcome === 'UNKNOWN') unknown.push([time, 0])
    previous = time
  }
  chart?.setOption({
    grid: { left: 55, right: 24, top: 20, bottom: 35 },
    tooltip: { trigger: 'axis', renderMode: 'richText', formatter: (input: unknown) => {
      const items = input as { seriesName: string; value: [number, number | null] }[]
      if (!items.length) return ''
      return [new Date(items[0]!.value[0]).toLocaleString('ko-KR'), ...items.map(({ seriesName, value }) =>
        seriesName === 'HTTP 응답시간' ? `${seriesName} · ${value[1] ?? '—'}${value[1] === null ? '' : ' ms'}` : seriesName)].join('\n')
    } },
    xAxis: { type: 'time', min: props.start ? Date.parse(props.start) : undefined,
      max: props.end ? Date.parse(props.end) : undefined, axisLabel: { color: '#a5b2c9', hideOverlap: true } },
    yAxis: { type: 'value', min: 0, axisLabel: { color: '#a5b2c9', formatter: '{value} ms' }, splitLine: { lineStyle: { color: '#27364e' } } },
    series: [
      { type: 'line', name: 'HTTP 응답시간', itemStyle: { color: '#59d9bd' }, connectNulls: false,
        showSymbol: props.points.length < 300, data: latency },
      { type: 'scatter', name: '검사 실패', symbol: 'triangle', itemStyle: { color: '#e57083' }, data: failures,
        tooltip: { formatter: (item: { value?: unknown }) => `검사 실패 · ${new Date(Number((item.value as number[])[0])).toLocaleString('ko-KR')}` } },
      { type: 'scatter', name: '확인 불가', symbol: 'diamond', itemStyle: { color: '#a5b2c9' }, data: unknown,
        tooltip: { formatter: (item: { value?: unknown }) => `확인 불가 · ${new Date(Number((item.value as number[])[0])).toLocaleString('ko-KR')}` } },
    ],
  })
}

onMounted(() => {
  if (!container.value) return
  chart = init(container.value)
  observer = new ResizeObserver(() => chart?.resize())
  observer.observe(container.value)
  render()
})
watch(() => [props.points, props.start, props.end, props.gapMs], render)
onUnmounted(() => { observer?.disconnect(); chart?.dispose() })
</script>

<template><div ref="container" class="chart" role="img" aria-label="시간별 HTTP 응답시간 차트"></div></template>
