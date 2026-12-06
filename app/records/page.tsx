'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  getAllTestRecords, deleteTestRecord, type TestRecord,
} from '@/lib/db/test-records'
import { exportWorkbook, renderLineChartPng, type ChartSeries } from '@/lib/export-excel'
import { buildSessionSheets, buildSideChartSeries, type TestSessionSide } from '@/lib/session-record'
import { fmtNum } from '@/lib/comm/types'
import { useT, useI18nStore } from '@/lib/i18n'

function SideSummary({
  label, side, t,
}: {
  label: string
  side?: TestSessionSide
  t: (zh: string) => string
}) {
  const rows: [string, string][] = side
    ? [
        [t('倾角 X'), fmtNum(side.metrics.tiltX, 3, '°')],
        [t('倾角 Y'), fmtNum(side.metrics.tiltY, 3, '°')],
        [t('垂直测距'), fmtNum(side.metrics.laser, 2, ' mm')],
        [t('起始高度'), fmtNum(side.metrics.startH, 2, ' mm')],
        [t('终末高度'), fmtNum(side.metrics.endH, 2, ' mm')],
        [t('高度差'), fmtNum(side.metrics.heightDiff, 2, ' mm')],
        [t('实时力值'), fmtNum(side.metrics.forceLive, 2, ' N')],
        [t('最大力值'), fmtNum(side.metrics.forceMax, 2, ' N')],
        [t('均匀力值'), fmtNum(side.metrics.avgForce, 2, ' N')],
        [t('趋势点数'), String(side.trend.length)],
      ]
    : []
  return (
    <div className="rounded-xl border border-white/95 bg-white/55 px-3 py-2">
      <div className="mb-1 flex items-center gap-1.5">
        <b className="text-[11.5px] text-[#142639]">{label}</b>
        {!side && <span className="text-[10px] text-slate-400">{t('无数据')}</span>}
      </div>
      {side && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[10px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2">
              <span className="text-slate-400">{k}</span>
              <span className="font-mono font-bold text-slate-700">{v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 数据记录（V6 原型）：卡片列表、展开明细、逐条/全部导出 Excel */
export default function RecordsPage() {
  const t = useT()
  const locale = useI18nStore((s) => s.locale)
  const [records, setRecords] = useState<TestRecord[]>([])
  const [expanded, setExpanded] = useState<number | null>(null)
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const [available, setAvailable] = useState(false)
  const [exporting, setExporting] = useState(false)

  const refresh = async () => {
    try {
      setRecords(await getAllTestRecords())
      setAvailable(true)
    } catch {
      setAvailable(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const exportRecordsExcel = useCallback(async (items: TestRecord[], filename: string) => {
    if (items.length === 0 || exporting) return
    setExporting(true)
    try {
      const round = (v: number | null | undefined, digits = 3) =>
        v === null || v === undefined || Number.isNaN(v) ? null : Number(v.toFixed(digits))

      // 单条合并记录：本次记录 + 踏板A + 踏板B 三个 Sheet
      if (items.length === 1 && items[0].session) {
        const record = items[0]
        const session = items[0].session
        const chartImages: Partial<Record<'A' | 'B', string | null>> = {}
        for (const key of ['A', 'B'] as const) {
          const side = session.sides[key]
          if (!side || side.trend.length < 2) continue
          chartImages[key] = renderLineChartPng(
            side.trend.map((p) => p.label),
            buildSideChartSeries(side.trend, {
              tiltX: t('倾角 X (°)'),
              tiltY: t('倾角 Y (°)'),
              pedal: t('推杆位置 mm'),
              laser: t('激光 mm'),
              force: t('实时力值 N'),
            }),
            { rightAxisLabel: 'mm / N' }
          )
        }
        await exportWorkbook(filename, buildSessionSheets({
          measureData: record.measureData,
          session,
          chartImages,
          t,
        }))
        return
      }

      const points = items.flatMap((r) =>
        r.measureData.map((m) => ({
          ...m,
          recordId: r.id,
          recordSide: r.side,
        }))
      )
      const labels = points.map((p) => p.timestamp)

      // 曲线优先使用倾角 X/Y；旧记录没有遥测快照时回退到记录值
      const series: ChartSeries[] = []
      if (points.some((p) => p.tilt_x !== null && p.tilt_x !== undefined)) {
        series.push({
          name: t('倾角 X (°)'),
          color: '#041627',
          values: points.map((p) => p.tilt_x ?? null),
        })
      }
      if (points.some((p) => p.tilt_y !== null && p.tilt_y !== undefined)) {
        series.push({
          name: t('倾角 Y (°)'),
          color: '#8192a7',
          values: points.map((p) => p.tilt_y ?? null),
        })
      }
      if (series.length === 0 && points.some((p) => p.value !== null)) {
        series.push({
          name: t('记录值'),
          color: '#0891b2',
          values: points.map((p) => p.value),
        })
      }
      const chartImage = points.length > 1 && series.length > 0
        ? renderLineChartPng(labels, series)
        : null

      await exportWorkbook(filename, [
        {
          name: t('记录列表'),
          rows: [
            ['#', '时间', '侧', '摘要', '记录点数'].map(t),
            ...items.map((r) => [r.id, r.timestamp, r.side, r.summary, r.measureData.length]),
          ],
        },
        {
          name: t('记录值'),
          rows: [
            ['记录 #', '时间', '侧', '记录项', '值', '单位'].map(t),
            ...points.map((p) => [
              p.recordId,
              p.timestamp,
              p.recordSide,
              t(p.key),
              round(p.value),
              p.unit,
            ]),
          ],
        },
        {
          name: t('测量曲线'),
          chartImage: chartImage ?? undefined,
          rows: [
            ['时间', '倾角 X (°)', '倾角 Y (°)', '激光 mm', '推杆位置', '校正角 °', '记录值'].map(t),
            ...points.map((p) => [
              p.timestamp,
              round(p.tilt_x),
              round(p.tilt_y),
              round(p.laser, 1),
              round(p.pedal_pos, 0),
              round(p.ang_cor, 2),
              round(p.value),
            ]),
          ],
        },
      ])
    } catch (err) {
      console.error('[Records] 导出 Excel 失败:', err)
    } finally {
      setExporting(false)
    }
  }, [exporting, t])

  const exportOne = (r: TestRecord) => {
    exportRecordsExcel([r], `test-record-${r.id}.xlsx`)
  }

  const exportAll = () => {
    exportRecordsExcel(records, `test-records-${Date.now()}.xlsx`)
  }

  return (
    <div className="h-full flex flex-col gap-2 p-3 overflow-hidden">
      <div className="flex items-center gap-2 flex-shrink-0">
        <h1 className="text-[21px] font-black text-primary whitespace-nowrap">{t('数据记录')}</h1>
        <span className="px-2 py-0.5 rounded-full bg-[#0891b2]/8 border border-[#0891b2]/20 text-[9px] font-extrabold text-[#0891b2]">
          {records.length} {t('条')}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button onClick={refresh} className="glass-btn !h-9 !px-3 !text-[12px]">{t('刷新')}</button>
          <button
            onClick={exportAll}
            disabled={records.length === 0 || exporting}
            className="glass-btn primary !h-9 !px-3 !text-[12px]"
          >
            {exporting ? t('导出中...') : t('导出 Excel')}
          </button>
        </div>
      </div>

      {available && (
        <div className="flex flex-shrink-0 items-center gap-2 rounded-lg border border-emerald-200/70 bg-emerald-50/60 px-3 py-1.5 text-[10.5px] text-emerald-700">
          <span className="material-symbols-outlined text-[15px]">database</span>
          {t('记录已持久化到本地 SQLite（test_records 表），关闭应用后再次打开仍会保留。')}
        </div>
      )}

      <section className="glass-panel flex-1 min-h-0 flex flex-col">
        <div className="glass-panel-header">
          {t('最近记录')}
          <span className="ml-auto font-label-sm font-normal normal-case tracking-normal text-slate-500">
            {t('按时间倒序')}
          </span>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
          {!available && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 text-[11px]">
              {t('本地数据库不可用（需在 Tauri 桌面应用中运行）')}
            </div>
          )}
          {records.length === 0 && available && (
            <div className="text-center text-slate-400 text-[11px] py-10">
              {t('暂无测试记录——在「踏板测试」页完成测试后保存')}
            </div>
          )}
          {records.map((r) => {
            const open = expanded === r.id
            return (
              <div key={r.id} className="rounded-[12px] border border-white/95 bg-white/50 overflow-hidden">
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <span className={`h-9 min-w-9 rounded-[10px] px-1 flex items-center justify-center text-white font-black text-[11px] ${
                    r.side === 'A'
                      ? 'bg-[linear-gradient(135deg,#0891b2,#2563eb)]'
                      : r.side === 'B'
                        ? 'bg-[linear-gradient(135deg,#a78bfa,#7c3aed)]'
                        : 'bg-[linear-gradient(135deg,#64748b,#334155)]'
                  }`}>
                    {r.side}
                  </span>
                  <div className="min-w-0 flex-1">
                    <b className="block text-[12.5px] text-slate-800">
                      {r.side === 'A' || r.side === 'B'
                        ? `${locale === 'zh' ? `${r.side} 侧` : r.side} · ${r.summary}`
                        : r.summary}
                    </b>
                    <span className="block font-mono text-[9.5px] text-slate-400">{r.timestamp}</span>
                  </div>
                  <div className="hidden lg:flex items-center gap-4 text-right">
                    <div>
                      <span className="block text-[9px] text-slate-400">{t('记录点')}</span>
                      <b className="font-mono text-[11px] text-slate-700">{r.measureData.length}</b>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => setExpanded(open ? null : r.id)} className="glass-btn !h-8 !px-3 !text-[11px]">
                      {open ? t('收起') : t('详情')}
                    </button>
                    <button
                      onClick={() => exportOne(r)}
                      disabled={exporting}
                      className="glass-btn !h-8 !px-3 !text-[11px]"
                      title={t('导出 Excel')}
                    >
                      {t('导出 Excel')}
                    </button>
                    {confirmId === r.id ? (
                      <>
                        <button
                          onClick={async () => {
                            await deleteTestRecord(r.id)
                            setConfirmId(null)
                            refresh()
                          }}
                          className="h-8 px-2 rounded-md text-[11px] font-bold text-red-600 hover:bg-red-50"
                        >
                          {t('确认')}
                        </button>
                        <button onClick={() => setConfirmId(null)} className="h-8 px-2 rounded-md text-[11px] text-slate-500 hover:bg-white/60">
                          {t('取消')}
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setConfirmId(r.id)}
                        className="material-symbols-outlined text-[17px] text-slate-400 hover:text-red-600 px-1"
                      >
                        delete
                      </button>
                    )}
                  </div>
                </div>
                {open && (
                  <div className="border-t border-[rgba(15,80,120,.08)] p-2 overflow-x-auto bg-white/35">
                    {r.session && (
                      <div className="mb-2 grid grid-cols-2 gap-2">
                        <SideSummary label={`${t('踏板')} A`} side={r.session.sides.A} t={t} />
                        <SideSummary label={`${t('踏板')} B`} side={r.session.sides.B} t={t} />
                      </div>
                    )}
                    <table className="w-full border-collapse text-[10px]">
                      <thead>
                        <tr className="text-left text-slate-400">
                          {['#', '时间', '倾角 X °', '倾角 Y °', '激光 mm', '推杆(脉冲)', '校正角 °'].map((h) => (
                            <th key={h} className="px-2 py-1.5 font-bold border-b border-[rgba(15,80,120,.08)]">{t(h)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {r.measureData.map((m) => (
                          <tr key={m.index} className="hover:bg-white/60">
                            <td className="px-2 py-1 font-mono">{m.index}</td>
                            <td className="px-2 py-1 font-mono">{m.timestamp}</td>
                            <td className="px-2 py-1 font-mono">{m.tilt_x == null ? '--' : m.tilt_x.toFixed(3)}</td>
                            <td className="px-2 py-1 font-mono">{m.tilt_y == null ? '--' : m.tilt_y.toFixed(3)}</td>
                            <td className="px-2 py-1 font-mono">{m.laser == null ? '--' : m.laser.toFixed(1)}</td>
                            <td className="px-2 py-1 font-mono">{m.pedal_pos == null ? '--' : m.pedal_pos.toFixed(0)}</td>
                            <td className="px-2 py-1 font-mono">{m.ang_cor == null ? '--' : m.ang_cor.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
