'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useForce } from '@/lib/comm'
import type { ForceChannel, ForceDeviceInfo } from '@/lib/comm/types'
import { FORCE_CHANNEL_LABELS } from '@/lib/comm/types'
import { fmtNum } from '@/lib/comm/types'
import { mappedDeviceLabel, matchDeviceName } from '@/lib/comm/device-name-map'
import { useSettingsStore, channelForceN, forceCoefficient } from '@/lib/store'
import { getJsonSetting, setJsonSetting } from '@/lib/db/app-settings'
import { useT } from '@/lib/i18n'

const CHANNELS: ForceChannel[] = ['A', 'B', 'STEER', 'SWITCH', 'TORQUE']
const LAST_ADDR_KEY = 'xdesin-force-last-dev'

interface LastDevice {
  id: string
  name: string
}

function loadLastAddrs(): Partial<Record<ForceChannel, LastDevice>> {
  return getJsonSetting<Partial<Record<ForceChannel, LastDevice>>>(LAST_ADDR_KEY, {})
}

function saveLastAddr(channel: ForceChannel, dev: LastDevice) {
  const addrs = loadLastAddrs()
  addrs[channel] = dev
  setJsonSetting(LAST_ADDR_KEY, addrs)
}

/** macOS 上地址全零，显示占位 */
function displayAddr(address: string): string {
  return !address || /^0{2}(:0{2}){5}$/.test(address) ? '—' : address
}

interface ForceModalProps {
  open: boolean
  onClose: () => void
}

/**
 * 蓝牙模块管理弹窗（三通道力值传感器）
 * 扫描 → 选择通道连接 / 断开 / 清零 / 校准
 */
export default function ForceModal({ open, onClose }: ForceModalProps) {
  const t = useT()
  const { states, actions, error, debugInfo } = useForce()
  const forceCoefficients = useSettingsStore((s) => s.forceCoefficients)
  const adCalibration = useSettingsStore((s) => s.adCalibration)
  const setForceCoefficient = useSettingsStore((s) => s.setForceCoefficient)
  const setAdZero = useSettingsStore((s) => s.setAdZero)
  const setAdCalibration = useSettingsStore((s) => s.setAdCalibration)
  const [devices, setDevices] = useState<ForceDeviceInfo[]>([])
  const [scanning, setScanning] = useState(false)
  const [pickChannel, setPickChannel] = useState<ForceChannel>('A')
  const [calWeight, setCalWeight] = useState<Record<ForceChannel, string>>({ A: '', B: '', STEER: '', SWITCH: '', TORQUE: '' })
  const [busy, setBusy] = useState<string | null>(null)
  const [lastAddrs, setLastAddrs] = useState<Partial<Record<ForceChannel, LastDevice>>>({})
  const [rawMonitor, setRawMonitor] = useState<Partial<Record<ForceChannel, boolean>>>({})

  // 自动绑定需要读取「当前最新」通道状态（事件 100ms 更新，闭包里的 states 可能滞后）
  const statesRef = useRef(states)
  useEffect(() => {
    statesRef.current = states
  }, [states])

  /** 扫描结果按名称映射自动绑定并连接（已连接/重连中的通道跳过） */
  const autoBindDevices = useCallback(
    async (list: ForceDeviceInfo[]) => {
      const attempted = new Set<ForceChannel>()
      // 同一台设备已连在其他通道时不再重复连接（BLE 外设通常只允许单连接）
      const connectedIds = new Set(
        Object.values(statesRef.current)
          .filter((s) => s.isConnected && s.deviceAddress)
          .map((s) => s.deviceAddress)
      )
      for (const d of list) {
        const mapping = matchDeviceName(d.name)
        if (!mapping || attempted.has(mapping.channel)) continue
        attempted.add(mapping.channel)
        if (connectedIds.has(d.id)) continue
        const st = statesRef.current[mapping.channel]
        if (st?.isConnected || st?.reconnecting) continue
        setBusy(mapping.channel)
        // 先记录设备：连接失败也能在通道卡上直接「重连」
        saveLastAddr(mapping.channel, { id: d.id, name: d.name })
        setLastAddrs(loadLastAddrs())
        try {
          await actions.connect(mapping.channel, d.id)
        } catch {
          /* 错误已由 useForce 记录，继续尝试其他映射设备 */
        } finally {
          setBusy((prev) => (prev === mapping.channel ? null : prev))
        }
      }
      setBusy(null)
    },
    [actions]
  )

  const scanAndBind = useCallback(
    async (autoConnect: boolean) => {
      setScanning(true)
      try {
        const list = (await actions.scan()) ?? []
        setDevices(list)
        if (autoConnect && list.length > 0) await autoBindDevices(list)
      } catch {
        /* error 已记录 */
      } finally {
        setScanning(false)
      }
    },
    [actions, autoBindDevices]
  )

  // 打开蓝牙列表：自动扫描一次，命中映射的设备自动绑定并连接
  // 说明：不额外加「只跑一次」ref——Strict Mode 下首次 effect 会被 cleanup，
  // 只保留第二次；scanAndBind 引用稳定，open 变化时才重新触发。
  useEffect(() => {
    if (!open) return
    setLastAddrs(loadLastAddrs())
    setDevices([])
    const timer = window.setTimeout(() => {
      void scanAndBind(true)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [open, scanAndBind])

  if (!open) return null

  const handleScan = () => scanAndBind(false)

  const handleConnect = async (channel: ForceChannel, deviceId: string, name: string) => {
    setBusy(channel)
    // 点击即记录设备：连接失败也显示「重连」按钮，可直接重试
    saveLastAddr(channel, { id: deviceId, name })
    setLastAddrs(loadLastAddrs())
    try {
      await actions.connect(channel, deviceId)
    } catch {
      /* 错误已记录展示，通道状态由 Rust 侧清理并推送 */
    } finally {
      setBusy(null)
    }
  }

  const handleDisconnect = async (channel: ForceChannel) => {
    setBusy(channel)
    try {
      await actions.disconnect(channel)
    } catch {
      /* */
    } finally {
      setBusy(null)
    }
  }

  const connectedCount = CHANNELS.filter((c) => states[c].isConnected).length

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-2xl mx-4 bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden animate-[slideIn_0.2s_ease-out] max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 bg-slate-50 flex-shrink-0">
          <h2 className="text-base font-semibold text-primary flex items-center gap-2">
            <span className="material-symbols-outlined text-xl">bluetooth</span>
            {t('蓝牙模块联结')}
            <span className="font-label-sm text-on-surface-variant font-normal">
              {connectedCount}/{CHANNELS.length} {t('通道已连接')}
            </span>
          </h2>
          <button onClick={onClose} className="material-symbols-outlined text-slate-400 hover:text-slate-600">
            close
          </button>
        </div>

        <div className="overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="flex items-center justify-between px-3 py-1.5 rounded-[10px] bg-red-50 border border-red-200 text-red-700 text-[13px] font-label-bold">
              <span>{error}</span>
              <button onClick={actions.clearError} className="material-symbols-outlined text-[16px]">close</button>
            </div>
          )}

          {/* 三通道状态卡（STEER 为角度通道，显示角度 X/Y） */}
          {CHANNELS.map((ch) => {
            const st = states[ch]
            const isSteer = ch === 'STEER'
            const reconnecting = st.reconnecting && !st.isConnected
            const statusText = st.isConnected
              ? `${t(mappedDeviceLabel(st.deviceName))} (${displayAddr(st.deviceAddress)})`
              : reconnecting
                ? `${t('断线重连中')} · ${st.reconnectAttempts}/5`
                : st.reconnectError
                  ? t('重连失败')
                  : t('未连接')
            return (
              <div key={ch} className="rounded-[10px] border border-surface-variant overflow-hidden">
                <div className={`flex items-center justify-between px-3 py-2 ${st.isConnected ? 'bg-emerald-50' : reconnecting ? 'bg-amber-50' : 'bg-slate-50'}`}>
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                        st.isConnected
                          ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.6)]'
                          : reconnecting
                            ? 'bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.6)] animate-pulse'
                            : 'bg-slate-300'
                      }`}
                    />
                    <span className="font-label-bold text-[13px] whitespace-nowrap">{t(FORCE_CHANNEL_LABELS[ch])}</span>
                    <span className={`font-label-sm truncate ${reconnecting ? 'text-amber-700' : 'text-outline'}`}>
                      {statusText}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {isSteer ? (
                      <>
                        <span className="ui-data-box !py-0.5 !px-2">
                          <span className="ui-label text-[11px]">{t('角度 X')}</span>
                          <span className="ui-value !text-[13px]">{fmtNum(st.latestAngle?.angleX ?? null, 3)}°</span>
                        </span>
                        <span className="ui-data-box !py-0.5 !px-2">
                          <span className="ui-label text-[11px]">{t('角度 Y')}</span>
                          <span className="ui-value !text-[13px]">{fmtNum(st.latestAngle?.angleY ?? null, 3)}°</span>
                        </span>
                      </>
                    ) : ch === 'SWITCH' ? (
                      <>
                        {[1, 2].map((relay) => {
                          const relayState =
                            st.switchState?.relay === relay ? st.switchState : null
                          const on = relayState?.on ?? false
                          return (
                            <span key={relay} className="ui-data-box !py-0.5 !px-2">
                              <span className="ui-label text-[11px]">{t(relay === 1 ? '第1路' : '第2路')}</span>
                              <span
                                className={`font-label-bold text-[12px] ${on ? 'text-emerald-600' : 'text-slate-400'}`}
                              >
                                {relayState ? (on ? t('开') : t('关')) : '--'}
                              </span>
                            </span>
                          )
                        })}
                      </>
                    ) : (
                      <span className="ui-data-box !py-0.5 !px-2">
                        <span className="ui-label text-[11px]">{t('力值')}</span>
                        <span className="ui-value !text-[13px]">
                          {fmtNum(
                            channelForceN(st, ch, forceCoefficients, adCalibration),
                            2
                          )}{' '}N
                        </span>
                      </span>
                    )}
                    {st.isConnected ? (
                      <>
                        {!isSteer && (
                          <button
                            onClick={() => {
                              // 记录空载 AD 零点 + 下发设备零点校准
                              const ad = st.latest?.adCode
                              if (ad !== undefined) setAdZero(ch, ad)
                              actions.zero(ch).catch(() => {})
                            }}
                            disabled={busy === ch}
                            className="ui-action-btn ui-action-btn-ghost !px-2 !py-0.5 !text-[11px]"
                          >
                            {t('清零')}
                          </button>
                        )}
                        <button
                          onClick={() => handleDisconnect(ch)}
                          disabled={busy === ch}
                          className="ui-action-btn ui-action-btn-danger !px-2 !py-0.5 !text-[11px]"
                        >
                          {t('断开')}
                        </button>
                      </>
                    ) : reconnecting ? (
                      <button
                        disabled
                        className="ui-action-btn !px-2 !py-0.5 !text-[11px] opacity-60"
                      >
                        {t('重连中...')}
                      </button>
                    ) : lastAddrs[ch] ? (
                      <button
                        onClick={() => handleConnect(ch, lastAddrs[ch]!.id, lastAddrs[ch]!.name)}
                        disabled={busy === ch}
                        className="ui-action-btn !px-2 !py-0.5 !text-[11px]"
                        title={`${t('重连上次设备')} ${mappedDeviceLabel(lastAddrs[ch]!.name)}`}
                      >
                        {busy === ch ? t('连接中...') : t('重连')}
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* 自动重连失败提示（多次失败后不再后台重试，需人工检查设备） */}
                {!st.isConnected && st.reconnectError && (
                  <div className="px-3 py-1.5 border-t border-red-200 bg-red-50 text-[11.5px] text-red-700">
                    {st.reconnectError}
                  </div>
                )}

                {/* 诊断日志（TX/RX 帧内容，最近 8 条，完整显示） */}
                {st.isConnected && debugInfo[ch] && debugInfo[ch]!.length > 0 && (
                  <div className="px-3 py-1.5 border-t border-surface-variant bg-slate-50 max-h-32 overflow-y-auto space-y-0.5">
                    {debugInfo[ch]!.map((msg, i) => (
                      <div
                        key={i}
                        className={`font-label-sm monospaced-data break-all ${
                          msg.startsWith('TX') ? 'text-sky-700' : 'text-amber-800'
                        }`}
                      >
                        {msg}
                      </div>
                    ))}
                  </div>
                )}

                {/* 手动调试区（已连接时展开） */}
                {st.isConnected && <ChannelDebugArea channel={ch} actions={actions} rawOn={rawMonitor[ch] ?? false} onToggleRaw={(on) => {
                  setRawMonitor((p) => ({ ...p, [ch]: on }))
                  actions.rawMonitor(ch, on).catch(() => {})
                }} />}

                {/* 开关控制区（SWITCH 通道专用） */}
                {st.isConnected && ch === 'SWITCH' && (
                  <div className="px-3 py-2 border-t border-surface-variant space-y-1.5">
                    <span className="font-label-bold text-[12px] text-on-surface-variant">{t('开关控制')}</span>
                    {[1, 2].map((relay) => (
                      <div key={relay} className="flex items-center gap-1.5">
                        <span className="font-label-bold text-[13px] w-14">{t(relay === 1 ? '第1路' : '第2路')}</span>
                        <button
                          onClick={() => actions.switchControl(relay as 1 | 2, 'on').catch(() => {})}
                          className="ui-action-btn !px-3 !py-0.5 !text-[11px]"
                        >
                          {t('开')}
                        </button>
                        <button
                          onClick={() => actions.switchControl(relay as 1 | 2, 'off').catch(() => {})}
                          className="ui-action-btn ui-action-btn-ghost !px-3 !py-0.5 !text-[11px]"
                        >
                          {t('关')}
                        </button>
                        <button
                          onClick={() => actions.switchControl(relay as 1 | 2, 'momentary').catch(() => {})}
                          className="ui-action-btn ui-action-btn-ghost !px-3 !py-0.5 !text-[11px]"
                          title={t('点动：开约 2 秒后自动关')}
                        >
                          {t('点动')}
                        </button>
                      </div>
                    ))}
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => actions.switchControl(1, 'query').catch(() => {})}
                        className="ui-action-btn ui-action-btn-ghost !px-3 !py-0.5 !text-[11px]"
                        title={t('查询当前开关状态（应答显示在调试日志）')}
                      >
                        {t('查询状态')}
                      </button>
                      <span className="font-label-sm text-outline">
                        {t('应答/上报自动更新上方状态徽标（E0 帧）')}
                      </span>
                    </div>
                  </div>
                )}

                {/* 校准区（仅力值通道；已连接时展开） */}
                {st.isConnected && !isSteer && (
                  <div className="flex items-center gap-2 px-3 py-2 border-t border-surface-variant">
                    <span className="font-label-sm text-on-surface-variant">{t('最大力值')} {fmtNum(st.maxN, 2)} N</span>
                    <button onClick={() => actions.resetMax(ch).catch(() => {})} className="font-label-sm text-outline hover:text-critical">{t('重置')}</button>
                    <span className="font-label-sm text-on-surface-variant">
                      {t('系数')}{' '}
                      <span className="monospaced-data font-label-bold text-on-surface">
                        {adCalibration[ch] && adCalibration[ch].nPerAd !== 0
                          ? adCalibration[ch].nPerAd.toFixed(5)
                          : forceCoefficient(forceCoefficients, ch).toFixed(5)}
                      </span>
                    </span>
                    <div className="flex-1" />
                    <input
                      value={calWeight[ch]}
                      onChange={(e) => setCalWeight((p) => ({ ...p, [ch]: e.target.value }))}
                      inputMode="decimal"
                      placeholder={t('标准 N')}
                      className="ui-input w-20 !py-0.5 text-center"
                      title={t('施加已知载荷（N）后填写')}
                    />
                    <button
                      onClick={() => {
                        const standardN = Number(calWeight[ch])
                        if (!Number.isFinite(standardN) || standardN <= 0) return
                        const ad = st.latest?.adCode
                        const cal = adCalibration[ch]
                        const rawN = st.latest?.weightN ?? null
                        // 优先设备读数系数（SSTS 方式）
                        if (rawN !== null && Math.abs(rawN) >= 0.01) {
                          const coef = standardN / rawN
                          if (Number.isFinite(coef) && coef > 0 && coef <= 1000) {
                            setForceCoefficient(ch, String(Number(coef.toFixed(5))))
                          }
                          return
                        }
                        // 重量无效时 AD 标定兜底
                        if (ad !== undefined && cal && Math.abs(ad - cal.zeroAd) >= 1) {
                          const nPerAd = standardN / (ad - cal.zeroAd)
                          if (Number.isFinite(nPerAd) && nPerAd !== 0) {
                            setAdCalibration(ch, { zeroAd: cal.zeroAd, nPerAd })
                          }
                        }
                      }}
                      disabled={!calWeight[ch]}
                      className="ui-action-btn !px-2 !py-0.5 !text-[11px]"
                      title={t('施加标准载荷后点击：自动按 AD 或当前读数完成标定')}
                    >
                      {t('校准')}
                    </button>
                  </div>
                )}
              </div>
            )
          })}

          {/* 扫描区 */}
          <div className="rounded-[10px] border border-surface-variant">
            <div className="flex items-center justify-between px-3 py-2 bg-slate-50">
              <span className="font-label-bold text-[13px] text-on-surface-variant">{t('扫描设备')}</span>
              <div className="flex items-center gap-2">
                <select
                  value={pickChannel}
                  onChange={(e) => setPickChannel(e.target.value as ForceChannel)}
                  className="ui-input !py-0.5 !text-[12px]"
                  title={t('连接目标通道')}
                >
                  {CHANNELS.map((c) => (
                    <option key={c} value={c}>{t(FORCE_CHANNEL_LABELS[c])}</option>
                  ))}
                </select>
                <button onClick={handleScan} disabled={scanning} className="ui-action-btn !px-3 !py-0.5 !text-[12px]">
                  {scanning ? t('扫描中...') : t('扫描')}
                </button>
                <button
                  onClick={() => scanAndBind(true)}
                  disabled={scanning || busy !== null}
                  className="ui-action-btn ui-action-btn-primary !px-3 !py-0.5 !text-[12px]"
                  title={t('按名称映射自动连接全部匹配设备')}
                >
                  {t('一键连接')}
                </button>
              </div>
            </div>
            <div className="max-h-48 overflow-y-auto">
              {devices.length === 0 && (
                <div className="text-center text-outline font-label-sm py-6">
                  {scanning ? t('正在扫描附近 BLE 设备...') : t('打开列表会自动扫描，点击「扫描」可手动刷新')}
                </div>
              )}
              {devices.map((d) => {
                const mapping = matchDeviceName(d.name)
                const targetChannel = mapping?.channel ?? pickChannel
                return (
                  <div key={d.id} className="flex items-center justify-between px-3 py-1.5 border-t border-surface-variant hover:bg-slate-50">
                    <div className="min-w-0">
                      <div className="font-label-bold text-[13px] truncate flex items-center gap-1.5">
                        <span className="truncate">{t(mappedDeviceLabel(d.name))}</span>
                        {mapping && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 flex-shrink-0">
                            {t('自动绑定')} {mapping.channel}
                          </span>
                        )}
                      </div>
                      <div className="font-label-sm text-outline monospaced-data truncate">
                        {d.name}
                        {d.rssi != null ? ` · ${d.rssi}dBm` : ''}
                        {d.rssi != null && d.rssi < -80 ? ` · ${t('信号弱')}` : ''}
                      </div>
                    </div>
                    <button
                      onClick={() => handleConnect(targetChannel, d.id, d.name)}
                      disabled={busy !== null || states[targetChannel].reconnecting}
                      className={`ui-action-btn !px-3 !py-0.5 !text-[12px] flex-shrink-0 ${
                        mapping ? 'ui-action-btn-primary' : ''
                      }`}
                    >
                      {t('连接到')} {targetChannel}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 快捷调试命令（hex 直发） */
const QUICK_HEX: { label: string; hex: string; channels: ForceChannel[] }[] = [
  { label: '读角度(01)', hex: '01 03 00 01 00 04 15 C9', channels: ['STEER'] },
  { label: '读角度(03)', hex: '03 03 00 01 00 04 15 C9', channels: ['STEER'] },
  { label: '读X(01)', hex: '01 03 00 01 00 02 95 CB', channels: ['STEER'] },
  { label: '读Y(01)', hex: '01 03 00 03 00 02 34 0B', channels: ['STEER'] },
  { label: '清零(A·01)', hex: 'AA 01 01 08 A4 01 07 00', channels: ['A'] },
  { label: '清零(B·02)', hex: 'AA 01 02 08 A7 01 07 00', channels: ['B'] },
  { label: '清零(转向力·03)', hex: 'AA 01 03 08 A6 01 07 00', channels: ['TORQUE'] },
  { label: '开第1路', hex: 'EE 03 E1 01 FF', channels: ['SWITCH'] },
  { label: '关第1路', hex: 'EE 03 E1 01 00', channels: ['SWITCH'] },
  { label: '查状态', hex: 'EE 01 E0', channels: ['SWITCH'] },
]

/** 单通道手动调试区：原始数据监视开关 + hex 手动发送 + 快捷命令 */
function ChannelDebugArea({
  channel,
  actions,
  rawOn,
  onToggleRaw,
}: {
  channel: ForceChannel
  actions: {
    sendRaw: (channel: ForceChannel, hex: string) => Promise<void>
  }
  rawOn: boolean
  onToggleRaw: (on: boolean) => void
}) {
  const t = useT()
  const [hex, setHex] = useState('')
  const [sending, setSending] = useState(false)

  const send = async (data: string) => {
    const trimmed = data.trim()
    if (!trimmed || sending) return
    setSending(true)
    try {
      await actions.sendRaw(channel, trimmed)
      setHex('')
    } catch {
      /* 错误已展示 */
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="px-3 py-2 border-t border-surface-variant bg-brand-ghost/50 space-y-2">
      <div className="flex items-center gap-3">
        <span className="font-label-bold text-[12px] text-on-surface-variant">{t('手动调试')}</span>
        <label className="flex items-center gap-1.5 font-label-sm text-on-surface-variant cursor-pointer select-none">
          <input
            type="checkbox"
            checked={rawOn}
            onChange={(e) => onToggleRaw(e.target.checked)}
            className="accent-[#041627]"
          />
          {t('原始数据监视（全量显示收到的字节）')}
        </label>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <input
          value={hex}
          onChange={(e) => setHex(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') send(hex)
          }}
          placeholder={t('输入 hex 数据，如 03 03 00 01 00 04 15 C9')}
          className="ui-input flex-1 min-w-[200px] !py-1 !text-[12px]"
        />
        <button
          onClick={() => send(hex)}
          disabled={!hex.trim() || sending}
          className="ui-action-btn !px-3 !py-1 !text-[12px]"
        >
          {t('发送')}
        </button>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        {QUICK_HEX.filter((q) => q.channels.includes(channel)).map((q) => (
          <button
            key={q.label}
            onClick={() => send(q.hex)}
            disabled={sending}
            title={q.hex}
            className="px-2 py-0.5 rounded-full border border-outline-variant font-label-sm monospaced-data text-[11px] text-on-surface-variant hover:bg-primary hover:text-on-primary hover:border-primary transition-colors disabled:opacity-40"
          >
            {t(q.label)}
          </button>
        ))}
      </div>
    </div>
  )
}
