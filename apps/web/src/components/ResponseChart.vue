<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { init, use, type EChartsType } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])
const props = defineProps<{ points: { checked_at: string; duration_ms: number; outcome: string }[] }>()
const container = ref<HTMLDivElement>()
let chart: EChartsType | undefined
let observer: ResizeObserver | undefined

function render() {
  chart?.setOption({
    grid: { left: 55, right: 24, top: 20, bottom: 35 },
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    xAxis: { type: 'time', axisLabel: { color: '#a5b2c9' } },
    yAxis: { type: 'value', axisLabel: { color: '#a5b2c9', formatter: '{value} ms' }, splitLine: { lineStyle: { color: '#27364e' } } },
    series: [{
      type: 'line', name: 'HTTP 응답시간', itemStyle: { color: '#59d9bd' },
      showSymbol: props.points.length < 40,
      data: props.points.map((point) => [Date.parse(point.checked_at), point.outcome === 'SUCCESS' ? point.duration_ms : null]),
    }],
  })
}

onMounted(() => {
  if (!container.value) return
  chart = init(container.value)
  observer = new ResizeObserver(() => chart?.resize())
  observer.observe(container.value)
  render()
})
watch(() => props.points, render)
onUnmounted(() => { observer?.disconnect(); chart?.dispose() })
</script>

<template><div ref="container" class="chart" role="img" aria-label="시간별 HTTP 응답시간 차트"></div></template>
