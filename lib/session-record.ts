import type { ChartSeries, SheetSpec } from './export-excel'

export type SessionSideKey = 'A' | 'B'

export interface SessionMetrics {
  tiltX: number | null
  tiltY: number | null
  laser: number | null
  pedal: number | null
  angCor: number | null
  startH: number | null
  endH: number | null
  heightDiff: number | null
  forceLive: number | null
  forceMax: number | null
  avgForce: number | null
}

export interface SessionTrendPoint {
  label: string
  tilt_x: number | null
  tilt_y: number | null
  pedal_mm: number | null
  laser_mm: number | null
  force_n: number | null
}

export interface TestSessionSide {
  side: SessionSideKey
  metrics: SessionMetrics
  trend: SessionTrendPoint[]
}

/** 一次踏板测试的合并数据（存入 test_records.session_data） */
export interface TestSession {
  version: 1
  sides: Partial<Record<SessionSideKey, TestSessionSide>>
}

export interface SessionMeasurePoint {
  index: number
  timestamp: string
  side: string
  key: string
  value: number | null
  unit: string
}

export interface SessionChartLabels {
  tiltX: string
  tiltY: string
  pedal: string
  laser: string
  force: string
}

const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const round = (v: number | null, digits = 3): number | null =>
  v === null || Number.isNaN(v) ? null : Number(v.toFixed(digits))

function parseSide(key: SessionSideKey, raw: unknown): TestSessionSide | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const metricsRaw = value.metrics
  if (!metricsRaw || typeof metricsRaw !== 'object') return null
  const m = metricsRaw as Record<string, unknown>
  const trendRaw = Array.isArray(value.trend) ? value.trend : []
  const trend = trendRaw
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
    .map((p) => ({
      label: typeof p.label === 'string' ? p.label : '',
      tilt_x: numOrNull(p.tilt_x),
      tilt_y: numOrNull(p.tilt_y),
      pedal_mm: numOrNull(p.pedal_mm),
      laser_mm: numOrNull(p.laser_mm),
      force_n: numOrNull(p.force_n),
    }))
    .filter((p) => p.label.length > 0)

  return {
    side: key,
    metrics: {
      tiltX: numOrNull(m.tiltX),
      tiltY: numOrNull(m.tiltY),
      laser: numOrNull(m.laser),
      pedal: numOrNull(m.pedal),
      angCor: numOrNull(m.angCor),
      startH: numOrNull(m.startH),
      endH: numOrNull(m.endH),
      heightDiff: numOrNull(m.heightDiff),
      forceLive: numOrNull(m.forceLive),
      forceMax: numOrNull(m.forceMax),
      avgForce: numOrNull(m.avgForce),
    },
    trend,
  }
}

/** 解析 SQLite 中 session_data 字段；旧/损坏数据返回 undefined */
export function parseSessionData(raw: unknown): TestSession | undefined {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!value || typeof value !== 'object') return undefined
  const obj = value as Record<string, unknown>
  if (obj.version !== 1 || !obj.sides || typeof obj.sides !== 'object') return undefined
  const sidesRaw = obj.sides as Record<string, unknown>
  const sides: Partial<Record<SessionSideKey, TestSessionSide>> = {}
  for (const key of ['A', 'B'] as const) {
    const side = parseSide(key, sidesRaw[key])
    if (side) sides[key] = side
  }
  if (!sides.A && !sides.B) return undefined
  return { version: 1, sides }
}

/** A/B 趋势图系列：倾角走主轴，推杆/激光/力值走副轴 */
export function buildSideChartSeries(
  trend: SessionTrendPoint[],
  labels: SessionChartLabels
): ChartSeries[] {
  return [
    {
      name: labels.tiltX,
      color: '#041627',
      values: trend.map((p) => p.tilt_x),
    },
    {
      name: labels.tiltY,
      color: '#8192a7',
      values: trend.map((p) => p.tilt_y),
    },
    {
      name: labels.pedal,
      color: '#d97706',
      values: trend.map((p) => p.pedal_mm),
      separateScale: true,
    },
    {
      name: labels.laser,
      color: '#2563eb',
      values: trend.map((p) => p.laser_mm),
      separateScale: true,
    },
    {
      name: labels.force,
      color: '#059669',
      values: trend.map((p) => p.force_n),
      separateScale: true,
    },
  ]
}

function sideRows(side: TestSessionSide | undefined, t: (zh: string) => string): (string | number | null)[][] {
  const rows: (string | number | null)[][] = [['指标', '数值'].map(t)]
  if (side) {
    const m = side.metrics
    rows.push(
      [t('倾角 X (°)'), round(m.tiltX)],
      [t('倾角 Y (°)'), round(m.tiltY)],
      [t('垂直测距'), round(m.laser, 2)],
      [t('起始高度'), round(m.startH, 2)],
      [t('终末高度'), round(m.endH, 2)],
      [t('高度差'), round(m.heightDiff, 2)],
      [t('实时力值'), round(m.forceLive, 2)],
      [t('最大力值'), round(m.forceMax, 2)],
      [t('均匀力值'), round(m.avgForce, 2)],
      [t('趋势点数'), side.trend.length]
    )
  }
  rows.push([])
  rows.push(['时间', '倾角 X (°)', '倾角 Y (°)', '推杆位置 mm', '激光 mm', '实时力值 N'].map(t))
  if (side) {
    for (const p of side.trend) {
      rows.push([
        p.label,
        round(p.tilt_x),
        round(p.tilt_y),
        round(p.pedal_mm, 2),
        round(p.laser_mm, 2),
        round(p.force_n, 2),
      ])
    }
  }
  return rows
}

/**
 * 生成合并记录的 3 个 Sheet：本次记录 / 踏板A / 踏板B。
 * 图表图片由调用方（浏览器 Canvas）生成后传入，保持本函数可测试。
 */
export function buildSessionSheets(input: {
  measureData: SessionMeasurePoint[]
  session: TestSession
  chartImages?: Partial<Record<SessionSideKey, string | null>>
  t: (zh: string) => string
}): SheetSpec[] {
  const { measureData, session, chartImages, t } = input
  const recordRows: (string | number | null)[][] = [
    ['#', '时间', '侧', '记录项', '值', '单位'].map(t),
    ...measureData.map((m) => [
      m.index,
      m.timestamp,
      m.side,
      t(m.key),
      round(m.value),
      m.unit,
    ]),
  ]

  const sheets: SheetSpec[] = [{ name: t('本次记录'), rows: recordRows }]
  for (const key of ['A', 'B'] as const) {
    const side = session.sides[key]
    sheets.push({
      name: t(`踏板${key}`),
      chartImage: side ? chartImages?.[key] ?? undefined : undefined,
      rows: sideRows(side, t),
    })
  }
  return sheets
}
