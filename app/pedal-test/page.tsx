'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import { useDevice, useForce, mappedDeviceLabel } from '@/lib/comm'
import {
  usePedalStore, useSettingsStore, forceCoefficient,
  type MeasurePoint, type PedalSession, type PedalSide, type SideParams, type TrendPoint,
} from '@/lib/store'
import EventTimeline from '@/components/ui/EventTimeline'
import ForceModal from '@/components/ui/ForceModal'
import { useT } from '@/lib/i18n'
import { fmtNum } from '@/lib/comm/types'
import { saveTestRecord } from '@/lib/db/test-records'
import type { TestSession, TestSessionSide } from '@/lib/session-record'
import {
  exportWorkbook, renderLineChartPng, type ChartSeries, type SheetSpec,
} from '@/lib/export-excel'

type Side = PedalSide
const SIDES: Side[] = ['A', 'B']

const PHASE_TEXT: Record<string, string> = {
  idle: '待机', leveling: '调平中', pushing: '推出中', stable: '已稳定',
}

const PHASE_STYLE: Record<string, string> = {
  idle: 'text-slate-500 bg-slate-100/80',
  leveling: 'text-amber-700 bg-amber-50',
  pushing: 'text-[#0891b2] bg-[#0891b2]/10',
  stable: 'text-emerald-700 bg-emerald-50',
}

/** 单侧视图模型：双侧面板共用 */
interface SideView {
  side: Side
  connected: boolean
  fault: boolean
  phase: string
  params: SideParams
  forceConnected: boolean
  forceDeviceName: string
  forceLive: number | null
  forceMax: number | null
  tiltX: number | null
  tiltY: number | null
  laser: number | null
  pedal: number | null
  angCor: number | null
  startH: number | null
  endH: number | null
  heightDiff: number | null
  avgForce: number | null
  trend: TrendPoint[]
}

const rowBtn =
  'h-[22px] min-w-[40px] px-1.5 rounded-md border border-[rgba(15,80,120,.18)] bg-[#eef5fa] text-[10px] font-bold text-slate-600 shadow-sm hover:bg-white hover:text-[#0891b2] disabled:opacity-40 disabled:cursor-not-allowed'
const rowBtnClear =
  'h-[22px] min-w-[40px] px-1.5 rounded-md border border-[rgba(15,80,120,.14)] bg-white/85 text-[10px] font-bold text-slate-500 hover:border-red-200 hover:text-red-600 disabled:opacity-40 disabled:cursor-not-allowed'

function SideBadge({ side }: { side: Side }) {
  return (
    <span
      className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md px-1 text-[10px] font-black text-white ${
        side === 'A'
          ? 'bg-[linear-gradient(135deg,#0891b2,#2563eb)]'
          : 'bg-[linear-gradient(135deg,#7c3aed,#a855f7)]'
      }`}
    >
      {side}
    </span>
  )
}

/** 迷你趋势：5 通道各自归一化后画折线（无坐标轴，点「放大」看完整图） */
function Sparkline({ trend }: { trend: TrendPoint[] }) {
  const W = 380
  const H = 120
  const channels: { key: keyof TrendPoint; color: string; width: number }[] = [
    { key: 'tilt_x', color: '#0891b2', width: 2 },
    { key: 'tilt_y', color: '#7c3aed', width: 1.8 },
    { key: 'pedal_mm', color: '#d97706', width: 1.8 },
    { key: 'laser_mm', color: '#2563eb', width: 1.8 },
    { key: 'force_n', color: '#059669', width: 1.8 },
  ]

  const points = (key: keyof TrendPoint) => {
    const vals = trend.map((p) => {
      const v = p[key]
      return typeof v === 'number' && Number.isFinite(v) ? v : null
    })
    const valid = vals.filter((v): v is number => v !== null)
    if (valid.length < 2) return ''
    const min = Math.min(...valid)
    const max = Math.max(...valid)
    const span = max - min || 1
    const step = vals.length > 1 ? W / (vals.length - 1) : W
    return vals
      .map((v, i) =>
        v === null ? null : `${(i * step).toFixed(1)},${(H - 8 - ((v - min) / span) * (H - 16)).toFixed(1)}`
      )
      .filter(Boolean)
      .join(' ')
  }

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full">
      {[24, 48, 72, 96].map((y) => (
        <line
          key={y}
          x1="0"
          y1={y}
          x2={W}
          y2={y}
          stroke="#dbe6ef"
          strokeWidth="1"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {channels.map((c) => {
        const pts = points(c.key)
        return pts ? (
          <polyline
            key={String(c.key)}
            points={pts}
            fill="none"
            stroke={c.color}
            strokeWidth={c.width}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null
      })}
    </svg>
  )
}

function DataPanel({
  v, selected, t, onRecord, onClearField, onZeroForce,
}: {
  v: SideView
  selected: boolean
  t: (s: string) => string
  onRecord: (field: 'startH' | 'endH' | 'heightDiff' | 'force') => void
  onClearField: (field: 'startH' | 'endH' | 'heightDiff') => void
  onZeroForce: () => void
}) {
  const canRecordBase = v.connected && selected
  const canRecordForce = v.forceConnected && selected
  return (
    <section className="glass-panel flex min-h-0 flex-col overflow-hidden">
      <div className="glass-panel-header !py-2">
        <SideBadge side={v.side} />
        <span>{t('踏板')} {v.side} · {t('实时记录')}</span>
        <span className="ml-auto flex items-center gap-1.5 font-normal normal-case tracking-normal">
          <span className={`led ${v.forceConnected ? 'on' : ''}`} />
          <span className="font-label-sm text-[9.5px] text-slate-500">
            {v.forceConnected ? t(mappedDeviceLabel(v.forceDeviceName)) : t('力值模块未连接')}
          </span>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-between gap-0.5 overflow-hidden p-1.5">
        <div className="grid grid-cols-2 gap-1">
          <div className="glass-row !min-h-[22px] !px-2 !py-0">
            <span className="k">{t('倾角 X')} <em>°</em></span>
            <span className="v !text-[12.5px]">{fmtNum(v.tiltX, 3)}</span>
          </div>
          <div className="glass-row !min-h-[22px] !px-2 !py-0">
            <span className="k">{t('倾角 Y')} <em>°</em></span>
            <span className={`v !text-[12.5px] ${v.side === 'B' ? 'violet' : ''}`}>{fmtNum(v.tiltY, 3)}</span>
          </div>
        </div>

        <div className="glass-row !min-h-[22px] !px-2 !py-0">
          <span className="k">{t('垂直测距')} <em>mm</em></span>
          <span className="v !text-[12.5px]">{fmtNum(v.laser, 2)}</span>
        </div>
        <div className="glass-row !min-h-[22px] !px-2 !py-0">
          <span className="k">{t('起始高度')} <em>mm</em></span>
          <span className="v !text-[12.5px]">{fmtNum(v.startH, 2)}</span>
          <button onClick={() => onRecord('startH')} disabled={!canRecordBase} className={rowBtn}>{t('记录')}</button>
          <button onClick={() => onClearField('startH')} disabled={!v.connected} className={rowBtnClear}>{t('清除')}</button>
        </div>
        <div className="glass-row !min-h-[22px] !px-2 !py-0">
          <span className="k">{t('终末高度')} <em>mm</em></span>
          <span className="v !text-[12.5px]">{fmtNum(v.endH, 2)}</span>
          <button onClick={() => onRecord('endH')} disabled={!canRecordBase} className={rowBtn}>{t('记录')}</button>
          <button onClick={() => onClearField('endH')} disabled={!v.connected} className={rowBtnClear}>{t('清除')}</button>
        </div>
        <div className="glass-row !min-h-[22px] !px-2 !py-0">
          <span className="k">{t('高度差')} <em>mm</em></span>
          <span className="v cyan !text-[12.5px]">{fmtNum(v.heightDiff, 2)}</span>
          <button onClick={() => onRecord('heightDiff')} disabled={!canRecordBase} className={rowBtn}>{t('记录')}</button>
          <button
            onClick={() => onClearField('heightDiff')}
            disabled={!v.connected}
            className={rowBtnClear}
          >
            {t('清除')}
          </button>
        </div>
        <div className="glass-row !min-h-[22px] !px-2 !py-0">
          <span className="k">{t('实时力值')} <em>N</em></span>
          <span className="v cyan !text-[12.5px]">{fmtNum(v.forceLive, 2)}</span>
          <button onClick={() => onRecord('force')} disabled={!canRecordForce} className={rowBtn}>{t('记录')}</button>
          <button onClick={onZeroForce} disabled={!v.forceConnected} className={rowBtn}>{t('清零')}</button>
        </div>
        <div className="flex gap-1">
          <div className="glass-row !min-h-[22px] flex-1 !px-2 !py-0">
            <span className="k">{t('最大力值')} <em>N</em></span>
            <span className="v !text-[12.5px]">{fmtNum(v.forceMax, 2)}</span>
          </div>
          <div className="glass-row !min-h-[22px] flex-1 !px-2 !py-0">
            <span className="k">{t('均匀力值')} <em>N</em></span>
            <span className="v !text-[12.5px]">{fmtNum(v.avgForce, 2)}</span>
          </div>
        </div>
      </div>
    </section>
  )
}

function ControlPanel({
  v, busy, t, onParam, onMotorMove, onLevel, onSetPushDist, onPushStart, onPushStop, onPushHome,
}: {
  v: SideView
  busy: boolean
  t: (s: string) => string
  onParam: (key: keyof SideParams, value: string) => void
  onMotorMove: () => void
  onLevel: () => void
  onSetPushDist: () => void
  onPushStart: () => void
  onPushStop: () => void
  onPushHome: () => void
}) {
  const disabled = !v.connected || busy
  return (
    <section className="glass-panel flex min-h-0 flex-col overflow-hidden">
      <div className="glass-panel-header !py-2">
        <SideBadge side={v.side} />
        <span>{t('踏板')} {v.side} · {t('控制')}</span>
        <span className={`ml-auto rounded-full px-2 py-0.5 text-[9px] font-bold normal-case tracking-normal ${PHASE_STYLE[v.phase] ?? PHASE_STYLE.idle}`}>
          {t(PHASE_TEXT[v.phase] ?? '待机')}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 [justify-content:safe_center]">
        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1 text-[10.5px] font-bold text-slate-500">
            <span className="material-symbols-outlined text-[14px] text-[#0891b2]">tune</span>
            {t('调平电机')}
          </span>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <div className="relative shrink-0">
              <input
                value={v.params.setAngle}
                onChange={(e) => onParam('setAngle', e.target.value)}
                className="pedal-ctrl-input !h-7 w-[78px] !pr-6 text-center"
                inputMode="decimal"
                title={t('目标角度') + ' °'}
              />
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[9px] text-slate-400">°</span>
            </div>
            <button onClick={onMotorMove} disabled={disabled} className="pedal-ctrl-btn !h-7 !px-2 !text-[10.5px]">
              {t('启动')}
            </button>
            <button onClick={onLevel} disabled={disabled} className="pedal-ctrl-btn !h-7 !px-2 !text-[10.5px]">
              {t('调平补偿')}
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1 text-[10.5px] font-bold text-slate-500">
            <span className="material-symbols-outlined text-[14px] text-[#0891b2]">south</span>
            {t('加载电机')}
          </span>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <div className="relative shrink-0">
              <input
                value={v.params.pushDist}
                onChange={(e) => onParam('pushDist', e.target.value)}
                disabled={!v.connected}
                className="pedal-ctrl-input !h-7 w-[76px] !pr-7 text-center"
                inputMode="decimal"
                placeholder="mm"
                title={`${t('推出距离')} 0–500 mm`}
              />
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[9px] text-slate-400">mm</span>
            </div>
            <button onClick={onSetPushDist} disabled={disabled} className="pedal-ctrl-btn !h-7 !px-1.5 !text-[10.5px]" title={`${t('推出距离')} 0–500 mm`}>
              {t('设置推出距离')}
            </button>
            <button onClick={onPushStart} disabled={disabled} className="glass-btn primary !h-7 !px-2 !text-[10.5px]">
              {t('启动加载')}
            </button>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button onClick={onPushStop} disabled={disabled} className="pedal-ctrl-btn !h-7 !border-amber-200 !bg-amber-50 !px-1.5 !text-[10.5px] !text-amber-700">
              {t('停止推出')}
            </button>
            <button onClick={onPushHome} disabled={disabled} className="pedal-ctrl-btn !h-7 !px-1.5 !text-[10.5px]">
              {t('推杆回零')}
            </button>
            <span className="ml-auto flex items-center gap-1 text-[9.5px] text-slate-400">
              {t('推杆')}
              <b className="font-mono text-[11px] text-[#0f2233]">{fmtNum(v.pedal, 0)}</b>
              mm
            </span>
          </div>
        </div>

        <div className="flex items-start gap-1.5 rounded-lg bg-white/50 px-2 py-1.5 text-[9.5px] leading-relaxed text-slate-500">
          <span className="material-symbols-outlined text-[13px] text-[#0891b2]">info</span>
          <span>{t('命令仅发往')} {v.side} {t('侧目标板；急停后需先完成故障复位。')}</span>
        </div>
      </div>
    </section>
  )
}

function TrendPanel({ v, t, onZoom }: { v: SideView; t: (s: string) => string; onZoom: () => void }) {
  return (
    <section className="glass-panel flex min-h-0 flex-col overflow-hidden">
      <div className="glass-panel-header !py-2">
        <SideBadge side={v.side} />
        <span>{t('踏板')} {v.side} · {t('状态图')}</span>
        <span className="ml-auto flex items-center gap-1.5 font-normal normal-case tracking-normal">
          <span className={`led ${v.connected ? 'on' : ''}`} />
          <span className="text-[9.5px] text-slate-500">{v.connected ? t('运行正常') : t('未连接')}</span>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 p-2.5">
        <div className="flex items-center gap-2 text-[10.5px] font-bold text-slate-500">
          {t('实时趋势')}
          <span className="text-[9px] font-normal text-slate-400">{t('近 30s · 5 通道')}</span>
          <button onClick={onZoom} className="glass-btn ml-auto !h-6 !px-2 !text-[10px]">
            {t('放大')}
          </button>
        </div>
        <div className="relative min-h-0 flex-1 rounded-lg bg-white/35 p-0.5">
          <Sparkline trend={v.trend} />
          {v.trend.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center text-[10px] text-slate-400">
              {t('等待遥测数据')}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[9px] text-slate-500">
          {([
            ['#0891b2', '倾角 X'],
            ['#7c3aed', '倾角 Y'],
            ['#d97706', '推杆'],
            ['#2563eb', '垂直间距'],
            ['#059669', '实时力值'],
          ] as const).map(([color, label]) => (
            <span key={label} className="flex items-center gap-1">
              <i className="inline-block h-[3px] w-3 rounded-full" style={{ background: color }} />
              {t(label)}
            </span>
          ))}
        </div>
      </div>
    </section>
  )
}

/** 完整趋势 / 事件图（放大后） */
function TrendModal({
  side, trend, events, t, onClose,
}: {
  side: Side | null
  trend: TrendPoint[]
  events: ReturnType<typeof usePedalStore.getState>['events']
  t: (s: string) => string
  onClose: () => void
}) {
  const [tab, setTab] = useState<'trend' | 'events'>('trend')
  if (!side) return null
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div
        className="relative mx-4 flex h-[86vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <SideBadge side={side} />
          <h2 className="flex items-center gap-2 text-base font-semibold text-primary">
            {t('踏板')} {side} · {tab === 'trend' ? t('完整趋势') : t('事件记录')}
          </h2>
          <div className="ml-auto flex items-center gap-1.5">
            <button onClick={() => setTab('trend')} className={`glass-btn !h-7 !px-2.5 !text-[11px] ${tab === 'trend' ? 'primary' : ''}`}>
              {t('趋势')}
            </button>
            <button onClick={() => setTab('events')} className={`glass-btn !h-7 !px-2.5 !text-[11px] ${tab === 'events' ? 'primary' : ''}`}>
              {t('事件')}
              {events.length > 0 && <span className="ml-1 rounded-full bg-[#e11d48] px-1.5 text-[10px] text-white">{events.length}</span>}
            </button>
            <button onClick={onClose} className="material-symbols-outlined ml-1 text-slate-400 hover:text-slate-600">close</button>
          </div>
        </div>
        <div className="min-h-0 flex-1 p-3">
          {tab === 'trend' ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend} margin={{ top: 8, right: 46, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#c9d8e6" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={28} />
                <YAxis yAxisId="tilt" tick={{ fontSize: 11 }} unit="°" domain={[-2, 2]} />
                <YAxis yAxisId="mm" orientation="right" tick={{ fontSize: 11 }} unit="mm" />
                <YAxis yAxisId="force" orientation="right" tick={{ fontSize: 11 }} unit="N" />
                <Tooltip
                  contentStyle={{ fontSize: 12 }}
                  formatter={(v, name) => (v === null || v === undefined ? ['--', String(name)] : [v, String(name)]) as [string, string]}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line yAxisId="tilt" type="monotone" dataKey="tilt_x" name={t('倾角 X')} stroke="#0891b2" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} />
                <Line yAxisId="tilt" type="monotone" dataKey="tilt_y" name={t('倾角 Y')} stroke="#7c3aed" strokeWidth={1.8} dot={false} isAnimationActive={false} connectNulls={false} />
                <Line yAxisId="mm" type="monotone" dataKey="pedal_mm" name={t('推杆')} stroke="#d97706" strokeWidth={1.8} dot={false} isAnimationActive={false} connectNulls={false} />
                <Line yAxisId="mm" type="monotone" dataKey="laser_mm" name={t('垂直间距')} stroke="#2563eb" strokeWidth={1.8} dot={false} isAnimationActive={false} connectNulls={false} />
                <Line yAxisId="force" type="monotone" dataKey="force_n" name={t('实时力值')} stroke="#059669" strokeWidth={1.8} dot={false} isAnimationActive={false} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <EventTimeline events={events} />
          )}
        </div>
      </div>
    </div>
  )
}

/** 记录行附带的遥测快照摘要 */
function recordSource(r: MeasurePoint): string {
  if (r.key === '高度差') return `角度补偿 ${fmtNum(r.ang_cor, 2)}°`
  if (r.key === '起始高度' || r.key === '终末高度') {
    return `X ${fmtNum(r.tilt_x, 3)} · Y ${fmtNum(r.tilt_y, 3)}`
  }
  return `推杆 ${fmtNum(r.pedal_pos, 0)} mm`
}

/** 踏板测试（三行三列）：A/B 双行各三列 + 第三行记录/测试操作 */
export default function PedalTestPage() {
  const t9n = useT()
  const { boards, actions, lastEvent, error } = useDevice()
  const { states: forceStates, actions: forceActions } = useForce()
  const {
    sides, setPhase, setParam,
    events, pushEvent, clearEvents,
    trends, pushTrends, clearTrend,
    records, addRecord, removeRecord, clearRecords,
    session, startSession, clearSession,
    snapshots, setSnapshotField, resetSnapshots,
    avgForce, setAvgForce,
  } = usePedalStore()
  const forceCoefficients = useSettingsStore((s) => s.forceCoefficients)

  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Record<Side, boolean>>({ A: true, B: true })
  const [forceModalOpen, setForceModalOpen] = useState(false)
  const [trendSide, setTrendSide] = useState<Side | null>(null)
  /** 实时力值清零基准（原始 weightN），显示值 = (当前原始值 − 基准) × 系数 */
  const [zeroRawN, setZeroRawN] = useState<Record<Side, number>>({ A: 0, B: 0 })
  /** 清零后的会话最大力值（按已减基准的实时值统计） */
  const [forceMaxLive, setForceMaxLive] = useState<Record<Side, number | null>>({ A: null, B: null })
  const [guard, setGuard] = useState<string | null>(null)
  const [recordFilter, setRecordFilter] = useState<'ALL' | Side>('ALL')
  const forceHistory = useRef<Record<Side, number[]>>({ A: [], B: [] })
  const lastTrendPush = useRef(0)
  const lastProcessedEvent = useRef<string | null>(null)

  const makeView = (s: Side): SideView => {
    const board = boards[s]
    const tele = board.telemetry
    const ch = forceStates[s]
    const coef = forceCoefficient(forceCoefficients, s)
    const rawN = ch.isConnected ? ch.latest?.weightN ?? null : null
    const deltaN = rawN === null ? null : rawN - zeroRawN[s]
    const isA = s === 'A'
    const startH = snapshots[s].startH
    const endH = snapshots[s].endH
    return {
      side: s,
      connected: board.is_connected,
      fault: tele.state === 'FAULT',
      phase: sides[s].phase,
      params: sides[s].params,
      forceConnected: ch.isConnected,
      forceDeviceName: ch.deviceName,
      forceLive: deltaN === null ? null : deltaN * coef,
      forceMax: ch.isConnected ? forceMaxLive[s] : null,
      tiltX: isA ? tele.pedal_a_tilt_x : tele.pedal_b_tilt_x,
      tiltY: isA ? tele.pedal_a_tilt_y : tele.pedal_b_tilt_y,
      laser: isA ? tele.laser_a : tele.laser_b,
      pedal: isA ? tele.pedal_a : tele.pedal_b,
      angCor: isA ? tele.ang_cor_a : tele.ang_cor_b,
      startH,
      endH,
      heightDiff: startH !== null && endH !== null ? endH - startH : null,
      avgForce: avgForce[s],
      trend: trends[s],
    }
  }

  const view: Record<Side, SideView> = { A: makeView('A'), B: makeView('B') }
  const forceLiveA = view.A.forceLive
  const forceLiveB = view.B.forceLive

  /* 单侧均匀力值：近 30 个采样点的滑动均值 */
  useEffect(() => {
    (SIDES as Side[]).forEach((s) => {
      const v = s === 'A' ? forceLiveA : forceLiveB
      if (v === null) return
      const arr = forceHistory.current[s]
      arr.push(v)
      if (arr.length > 30) arr.shift()
      if (arr.length === 1 || arr.length % 5 === 0) {
        const avg = arr.reduce((a, b) => a + b, 0) / arr.length
        setAvgForce(s, avg)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceLiveA, forceLiveB])

  /* 最大力值：按清零后的实时值（获取值 − 基准）统计，不沿用清零前的历史峰值 */
  useEffect(() => {
    (SIDES as Side[]).forEach((s) => {
      const v = s === 'A' ? forceLiveA : forceLiveB
      if (v === null) return
      const next = Math.max(v, 0)
      setForceMaxLive((prev) => {
        const cur = prev[s]
        return cur !== null && next <= cur ? prev : { ...prev, [s]: next }
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceLiveA, forceLiveB])

  /* BLE 力值模块断开后基准失效，重新连接需再清零 */
  const forceConnA = forceStates.A.isConnected
  const forceConnB = forceStates.B.isConnected
  useEffect(() => {
    (SIDES as Side[]).forEach((s) => {
      if (forceStates[s].isConnected) return
      setZeroRawN((prev) => (prev[s] === 0 ? prev : { ...prev, [s]: 0 }))
      setForceMaxLive((prev) => (prev[s] === null ? prev : { ...prev, [s]: null }))
      forceHistory.current[s] = []
      setAvgForce(s, null)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceConnA, forceConnB])

  /* 双侧趋势采样：200ms 节流，各写入各侧 */
  useEffect(() => {
    const ta = boards.A.telemetry
    const tb = boards.B.telemetry
    if ((ta.t ?? 0) <= 0 && (tb.t ?? 0) <= 0) return
    const now = Date.now()
    if (now - lastTrendPush.current < 200) return
    lastTrendPush.current = now
    const samples: Parameters<typeof pushTrends>[0] = {}
    if ((ta.t ?? 0) > 0) samples.A = { telemetry: ta, forceN: forceLiveA }
    if ((tb.t ?? 0) > 0) samples.B = { telemetry: tb, forceN: forceLiveB }
    if (samples.A || samples.B) pushTrends(samples)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boards.A.telemetry, boards.B.telemetry, forceLiveA, forceLiveB, pushTrends])

  useEffect(() => {
    if (!lastEvent) return
    const key = `${lastEvent.raw}-${events.length}`
    if (lastProcessedEvent.current === key) return
    lastProcessedEvent.current = key
    pushEvent(lastEvent)
    const evSide = lastEvent.side
    if (lastEvent.kind === 'STABLE' && evSide) setPhase(evSide, 'stable')
    if (lastEvent.kind === 'PUSH_STOPPED' && evSide) setPhase(evSide, 'leveling')
    if (lastEvent.kind === 'LEVEL_ABORT' && evSide) setPhase(evSide, 'idle')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastEvent])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } catch {
      /* useDevice 已记录错误 */
    } finally {
      setBusy(false)
    }
  }

  const setField = (s: Side, key: 'startH' | 'endH', value: number | null) =>
    setSnapshotField(s, key, value)

  const telemetrySnapshot = (s: Side) => {
    const v = view[s]
    return { tilt_x: v.tiltX, tilt_y: v.tiltY, laser: v.laser, pedal_pos: v.pedal, ang_cor: v.angCor }
  }

  const recordField = (side: Side, field: 'startH' | 'endH' | 'heightDiff' | 'force') => {
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    const v = view[side]
    switch (field) {
      case 'startH':
        setField(side, 'startH', v.laser)
        addRecord({ timestamp: ts, side, key: '起始高度', value: v.laser, unit: 'mm', ...telemetrySnapshot(side) })
        break
      case 'endH':
        setField(side, 'endH', v.laser)
        addRecord({ timestamp: ts, side, key: '终末高度', value: v.laser, unit: 'mm', ...telemetrySnapshot(side) })
        break
      case 'heightDiff':
        addRecord({ timestamp: ts, side, key: '高度差', value: v.heightDiff, unit: 'mm', ...telemetrySnapshot(side) })
        break
      case 'force':
        addRecord({ timestamp: ts, side, key: '实时力值', value: v.forceLive, unit: 'N', ...telemetrySnapshot(side) })
        break
    }
  }

  const clearField = (side: Side, field: 'startH' | 'endH' | 'heightDiff') => {
    if (field === 'heightDiff') {
      setField(side, 'startH', null)
      setField(side, 'endH', null)
    } else {
      setField(side, field, null)
    }
  }

  /**
   * 实时力值清零：记录当前获取的原始力值作为基准，
   * 之后显示值 = 新获取的原始值 − 基准值（再乘力值系数）。
   * 均匀力值、最大力值同步从零开始统计。
   */
  const zeroForce = (side: Side) => {
    const raw = forceStates[side].latest?.weightN
    if (raw === null || raw === undefined) return
    setZeroRawN((prev) => ({ ...prev, [side]: raw }))
    setForceMaxLive((prev) => ({ ...prev, [side]: null }))
    forceHistory.current[side] = []
    setAvgForce(side, null)
  }

  /** 设置推出距离（显式按钮下发 PEDAL SET PUSH_DIST，范围 0–500mm） */
  const applyPushDist = (side: Side) => {
    const v = Number(sides[side].params.pushDist)
    if (!Number.isFinite(v) || v < 0 || v > 500) return
    run(() => actions.pedalSet(side, 'PUSH_DIST', String(v)))
  }

  /** 一次测试开始前清空上一轮采集状态（不修改硬件实时读数） */
  const resetSessionData = async () => {
    clearSession()
    clearRecords()
    clearTrend()
    clearEvents()
    resetSnapshots()
    setAvgForce('A', null)
    setAvgForce('B', null)
    setForceMaxLive({ A: null, B: null })
    forceHistory.current = { A: [], B: [] }
    setRecordFilter('ALL')
    lastTrendPush.current = 0
    lastProcessedEvent.current = null
    // await 重置后端最大力值并同步前端 maxN，避免上一轮峰值写进新记录
    await Promise.all(SIDES.map((s) => forceActions.resetMax(s).catch(() => {})))
  }

  const snapshotSide = (s: Side, store: ReturnType<typeof usePedalStore.getState>): TestSessionSide => {
    const v = makeView(s)
    return {
      side: s,
      metrics: {
        tiltX: v.tiltX,
        tiltY: v.tiltY,
        laser: v.laser,
        pedal: v.pedal,
        angCor: v.angCor,
        startH: v.startH,
        endH: v.endH,
        heightDiff: v.heightDiff,
        forceLive: v.forceLive,
        forceMax: v.forceMax,
        avgForce: v.avgForce,
      },
      trend: store.trends[s].map((p) => ({ ...p })),
    }
  }

  /** 测试结束后生成一条合并记录：本次记录 + A/B 数据与趋势 */
  const saveSession = async (session: PedalSession): Promise<boolean> => {
    const store = usePedalStore.getState()
    const sides: TestSession['sides'] = {}
    for (const s of session.sides) sides[s] = snapshotSide(s, store)
    const sideLabel = session.sides.length === 2 ? 'A+B' : session.sides[0]
    const id = await saveTestRecord({
      timestamp: new Date().toLocaleString('zh-CN', { hour12: false }),
      side: sideLabel,
      summary: `踏板测试 · ${sideLabel}`,
      measureData: store.records,
      session: { version: 1, sides },
    }).catch(() => null)
    return id !== null
  }

  const selectedSides = SIDES.filter((s) => selected[s])
  const runningSelected = selectedSides.filter((s) => view[s].phase !== 'idle')
  const selectedFault = selectedSides.some((s) => view[s].fault)
  const faultSides = SIDES.filter((s) => view[s].fault)
  const onlineCount = SIDES.filter((s) => view[s].connected).length
  const onlineText = onlineCount === 2 ? '双板在线' : onlineCount === 1 ? '单板在线' : '双板离线'

  const toggleSelected = (s: Side) => setSelected((prev) => ({ ...prev, [s]: !prev[s] }))

  const toggleTest = () => run(async () => {
    if (selectedSides.length === 0) return
    if (runningSelected.length === 0) {
      const issues: string[] = []
      for (const s of selectedSides) {
        if (!view[s].connected) issues.push(`${s} 板未连接`)
        if (!view[s].forceConnected) issues.push(`${s} 侧力值蓝牙未连接`)
      }
      if (issues.length) {
        setGuard(`${issues.join('；')}，请先完成连接。`)
        return
      }
      // 流程被急停/ABORT 中止后可能留下未保存 session；先保存再开始新测试
      const previous = usePedalStore.getState().session
      if (previous) {
        const saved = await saveSession(previous)
        if (!saved) {
          setGuard('上一次测试记录保存失败，请检查本地数据库后重试')
          return
        }
      }
      setGuard(null)
      await resetSessionData()
      startSession(selectedSides)
      for (const s of selectedSides) {
        await actions.pedalSelect(s)
        await actions.pedalStart(s)
        setPhase(s, 'leveling')
      }
    } else {
      // 按开始测试时的侧停止，避免中途取消勾选后另一侧仍在运行
      const session = usePedalStore.getState().session
      const stopSides = session?.sides ?? runningSelected
      for (const s of stopSides) {
        if (usePedalStore.getState().sides[s].phase !== 'idle') {
          await actions.pedalStop(s)
        }
        setPhase(s, 'idle')
      }
      if (session) {
        const saved = await saveSession(session)
        if (saved) clearSession()
        else setGuard('测试记录保存失败，请检查本地数据库后重试')
      }
    }
  })

  const clearAll = () => {
    void resetSessionData()
  }

  const visibleRecords = recordFilter === 'ALL' ? records : records.filter((r) => r.side === recordFilter)

  /** 导出当前筛选记录 + A/B 实时曲线 */
  const exportExcel = async () => {
    const round = (v: number | null | undefined, digits = 3) =>
      v === null || v === undefined || Number.isNaN(v) ? null : Number(v.toFixed(digits))

    const sheets: SheetSpec[] = [
      {
        name: t9n('记录值'),
        rows: [
          ['#', '时间', '侧', '记录项', '值', '单位'].map(t9n),
          ...visibleRecords.map((r) => [
            r.index,
            r.timestamp,
            r.side,
            t9n(r.key),
            round(r.value),
            r.unit,
          ]),
        ],
      },
    ]

    for (const s of SIDES) {
      const sideTrend = trends[s]
      if (sideTrend.length === 0) continue
      const series: ChartSeries[] = []
      if (sideTrend.some((p) => p.tilt_x !== null)) {
        series.push({
          name: t9n('倾角 X (°)'),
          color: '#041627',
          values: sideTrend.map((p) => p.tilt_x),
        })
      }
      if (sideTrend.some((p) => p.tilt_y !== null)) {
        series.push({
          name: t9n('倾角 Y (°)'),
          color: '#8192a7',
          values: sideTrend.map((p) => p.tilt_y),
        })
      }
      const chartImage = sideTrend.length > 1 && series.length > 0
        ? renderLineChartPng(sideTrend.map((p) => p.label), series)
        : null
      sheets.push({
        name: `${t9n('实时曲线')} ${s}`,
        chartImage: chartImage ?? undefined,
        rows: [
          ['时间', '倾角 X (°)', '倾角 Y (°)', '推杆位置 mm', '激光 mm', '实时力值 N'].map(t9n),
          ...sideTrend.map((p) => [
            p.label,
            round(p.tilt_x),
            round(p.tilt_y),
            round(p.pedal_mm, 2),
            round(p.laser_mm, 2),
            round(p.force_n, 2),
          ]),
        ],
      })
    }

    try {
      await exportWorkbook(`pedal-${Date.now()}.xlsx`, sheets)
    } catch (err) {
      console.error('[Pedal] 导出 Excel 失败:', err)
    }
  }

  const runLabel =
    selectedSides.length === 0
      ? t9n('请先选择测试对象')
      : runningSelected.length > 0
        ? t9n('停止测试')
        : `${t9n('开始测试')} · ${selectedSides.join(' + ')}`

  return (
    <div className="flex h-full flex-col gap-2 overflow-hidden p-3">
      {error && (
        <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50/80 px-3 py-1.5 text-[12px] font-label-bold text-red-700">
          <span>{error}</span>
          <button onClick={actions.clearError} className="material-symbols-outlined text-[16px]">close</button>
        </div>
      )}
      {guard && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[12px] font-label-bold text-amber-800">
          <span className="material-symbols-outlined text-[17px]">warning</span>
          {guard}
          <button onClick={() => setGuard(null)} className="material-symbols-outlined ml-auto text-[16px]">close</button>
        </div>
      )}
      {faultSides.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[12px] font-label-bold text-amber-800">
          <span className="material-symbols-outlined text-[17px]">warning</span>
          {t9n('设备处于故障态：运动命令被拒绝，请先点击「故障复位」')}
          <div className="ml-auto flex items-center gap-1.5">
            {faultSides.map((s) => (
              <button
                key={s}
                onClick={() => run(() => actions.resetFault(s))}
                disabled={!view[s].connected || busy}
                className="glass-btn !h-7 !px-3 !text-[11px]"
              >
                {s} · {t9n('故障复位')}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 命令条 */}
      <div className="flex flex-shrink-0 items-center gap-2">
        <h1 className="whitespace-nowrap text-[21px] font-black text-primary">{t9n('踏板测试')}</h1>
        <span className="rounded-full border border-[#0891b2]/20 bg-[#0891b2]/8 px-2 py-0.5 text-[9px] font-extrabold text-[#0891b2]">
          {t9n('生产检测')}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={() => setForceModalOpen(true)} className="glass-btn primary !h-9 !px-3 !text-[12px]">
            <span className="material-symbols-outlined text-[16px]">bluetooth</span>
            {t9n('蓝牙模块联结')}
          </button>
          <div className="flex items-center gap-1.5">
            {SIDES.map((s) => {
              const on = forceStates[s].isConnected
              return (
                <span
                  key={s}
                  className="flex h-9 items-center gap-1.5 rounded-lg border border-[rgba(15,80,120,.14)] bg-white/55 px-2.5 text-[11.5px] font-bold text-slate-600"
                  title={t9n('力值蓝牙连接状态')}
                >
                  <span className={`led ${on ? 'on' : ''}`} />
                  {t9n(s === 'A' ? 'A 模块' : 'B 模块')}
                  <span className={on ? 'text-emerald-600' : 'text-slate-400'}>
                    {on ? t9n('已连接') : t9n('未连接')}
                  </span>
                </span>
              )
            })}
          </div>
        </div>
      </div>

      {/* 三行三列：A 行 / B 行 / 记录 + 测试操作 */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(258px,0.86fr)_minmax(292px,1fr)_minmax(0,1.32fr)] grid-rows-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.62fr)] gap-2.5">
        {SIDES.map((s) => (
          <Fragment key={s}>
            <DataPanel
              v={view[s]}
              selected={selected[s]}
              t={t9n}
              onRecord={(field) => recordField(s, field)}
              onClearField={(field) => clearField(s, field)}
              onZeroForce={() => zeroForce(s)}
            />
            <ControlPanel
              v={view[s]}
              busy={busy}
              t={t9n}
              onParam={(key, value) => setParam(s, key, value)}
              onMotorMove={() => run(async () => {
                const angle = Number(sides[s].params.setAngle)
                if (!Number.isFinite(angle)) throw new Error(t9n('目标角度无效'))
                await actions.motorMove(s, angle)
              })}
              onLevel={() => run(() => actions.pedalLevel(s))}
              onSetPushDist={() => applyPushDist(s)}
              onPushStart={() => run(() => actions.pedalPushStart(s))}
              onPushStop={() => run(() => actions.pedalPushStop(s))}
              onPushHome={() => run(() => actions.motorHome(s === 'A' ? 'PUSH_A' : 'PUSH_B'))}
            />
            <TrendPanel v={view[s]} t={t9n} onZoom={() => setTrendSide(s)} />
          </Fragment>
        ))}

        {/* 第三行左：本次记录（A/B 合并 + 按侧筛选） */}
        <section className="glass-panel col-span-2 flex min-h-0 flex-col">
          <div className="glass-panel-header !py-2">
            <span>{t9n('本次记录')}</span>
            <span className="text-[9px] font-normal normal-case tracking-normal text-slate-400">{t9n('A / B 合并')}</span>
            <div className="ml-auto flex items-center gap-1.5 font-normal normal-case tracking-normal">
              <div className="flex overflow-hidden rounded-md border border-[rgba(15,80,120,.14)] bg-white/55">
                {(['ALL', 'A', 'B'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setRecordFilter(f)}
                    className={`h-6 px-2.5 text-[10px] font-bold ${
                      recordFilter === f ? 'bg-[linear-gradient(135deg,#0891b2,#2563eb)] text-white' : 'text-slate-500'
                    }`}
                  >
                    {f === 'ALL' ? t9n('全部') : f}
                  </button>
                ))}
              </div>
              <span className="text-[9.5px] text-slate-400">{visibleRecords.length} {t9n('条')}</span>
              <button
                onClick={exportExcel}
                disabled={visibleRecords.length === 0 && trends.A.length === 0 && trends.B.length === 0}
                className="glass-btn !h-6 !px-2 !text-[10px]"
              >
                {t9n('导出 Excel')}
              </button>
              <button
                onClick={clearAll}
                disabled={records.length === 0 || runningSelected.length > 0}
                className="glass-btn !h-6 !px-2 !text-[10px] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t9n('清空')}
              </button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col px-2 pb-1.5">
            <div className="grid grid-cols-[64px_32px_minmax(70px,1fr)_minmax(88px,1fr)_minmax(84px,1.1fr)_20px] gap-2 border-b border-[rgba(15,80,120,.08)] px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">
              <span>{t9n('时间')}</span>
              <span>{t9n('侧')}</span>
              <span>{t9n('记录项')}</span>
              <span className="text-right">{t9n('数值')}</span>
              <span>{t9n('遥测快照')}</span>
              <span />
            </div>
            <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
              {visibleRecords.length === 0 ? (
                <div className="py-6 text-center text-[11px] text-slate-400">{t9n('暂无记录')}</div>
              ) : (
                visibleRecords.map((r) => (
                  <div
                    key={r.index}
                    className="grid grid-cols-[64px_32px_minmax(70px,1fr)_minmax(88px,1fr)_minmax(84px,1.1fr)_20px] items-center gap-2 rounded-md px-2 py-[5px] text-[10.5px] text-slate-600 hover:bg-white/50"
                  >
                    <span className="font-mono text-[9px] text-slate-400">{r.timestamp}</span>
                    <span
                      className={`inline-flex h-[15px] w-[15px] items-center justify-center rounded text-[9px] font-black text-white ${
                        r.side === 'A' ? 'bg-[#0891b2]' : r.side === 'B' ? 'bg-[#7c3aed]' : 'bg-slate-400'
                      }`}
                    >
                      {r.side}
                    </span>
                    <span className="truncate">{t9n(r.key)}</span>
                    <span className="text-right font-mono font-bold text-slate-700">
                      {r.value === null ? '--' : `${r.value.toFixed(3)} ${r.unit}`}
                    </span>
                    <span className="truncate font-mono text-[9px] text-slate-400">{recordSource(r)}</span>
                    <button onClick={() => removeRecord(r.index)} className="material-symbols-outlined text-[14px] text-slate-300 hover:text-red-600">
                      close
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* 第三行右：测试操作（多选） */}
        <section className="glass-panel flex min-h-0 flex-col">
          <div className="glass-panel-header !py-2">
            <span>{t9n('测试操作')}</span>
            <span className="ml-auto flex items-center gap-1.5 font-normal normal-case tracking-normal">
              <span className={`led ${onlineCount === 2 ? 'on' : onlineCount === 1 ? 'warn' : ''}`} />
              <span className="text-[9.5px] text-slate-500">{t9n(onlineText)}</span>
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-2 p-2.5">
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[10.5px] font-bold text-slate-500">
                {t9n('测试对象')}
                <em className="ml-1 not-italic text-[9px] font-normal text-slate-400">{t9n('可多选')}</em>
              </span>
              <div className="flex flex-1 overflow-hidden rounded-lg border border-[rgba(15,80,120,.14)] bg-white/55">
                {SIDES.map((s) => (
                  <button
                    key={s}
                    onClick={() => toggleSelected(s)}
                    aria-pressed={selected[s]}
                    className={`h-8 flex-1 text-[11.5px] font-bold transition-colors ${
                      selected[s]
                        ? s === 'A'
                          ? 'bg-[linear-gradient(135deg,#0891b2,#2563eb)] text-white'
                          : 'bg-[linear-gradient(135deg,#7c3aed,#a855f7)] text-white'
                        : 'text-slate-500 hover:bg-white/70'
                    }`}
                  >
                    {t9n(s === 'A' ? '踏板 A' : '踏板 B')}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-stretch gap-2">
              <button
                onClick={toggleTest}
                disabled={busy || selectedSides.length === 0 || selectedFault}
                className={`glass-action flex-1 !h-[42px] !px-3 !text-[13.5px] ${
                  runningSelected.length > 0 ? 'danger' : 'primary'
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">
                  {runningSelected.length > 0 ? 'stop' : 'play_arrow'}
                </span>
                {runLabel}
              </button>
              <button
                onClick={clearAll}
                disabled={runningSelected.length > 0}
                className="glass-action !h-[42px] !px-3 !text-[12px] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {t9n('清空')}
              </button>
            </div>
            <div className="flex items-start gap-1.5 rounded-lg bg-[#0891b2]/6 px-2 py-1.5 text-[9.5px] leading-relaxed text-slate-500">
              <span className="material-symbols-outlined text-[13px] text-[#0891b2]">info</span>
              <span>{t9n('仅选中的踏板区域可记录；开始/停止按所选踏板执行，清空为全局操作。')}</span>
            </div>
          </div>
        </section>
      </div>

      <ForceModal open={forceModalOpen} onClose={() => setForceModalOpen(false)} />
      <TrendModal
        side={trendSide}
        trend={trendSide ? trends[trendSide] : []}
        events={events}
        t={t9n}
        onClose={() => setTrendSide(null)}
      />
    </div>
  )
}
