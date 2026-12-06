'use client'

import { useState } from 'react'
import { useDevice, useForce, mappedDeviceLabel } from '@/lib/comm'
import { fmtNum, type BoardSide, type ForceChannel, type ForceChannelState } from '@/lib/comm/types'
import { useSettingsStore, channelForceN, forceCoefficient, type AdCalibration } from '@/lib/store'
import IndustrialCard from '@/components/ui/IndustrialCard'
import Button from '@/components/ui/Button'
import ForceModal from '@/components/ui/ForceModal'
import UserManager from '@/components/ui/UserManager'
import { useT } from '@/lib/i18n'

/** 按业务场景分组的蓝牙模块 */
const BLUETOOTH_GROUPS: { title: string; desc: string; channels: ForceChannel[] }[] = [
  { title: '转盘测试', desc: '倾向角 + 转向力采集', channels: ['STEER', 'TORQUE'] },
  { title: '踏板测试', desc: 'A / B 侧加载力采集', channels: ['A', 'B'] },
  { title: '辅助设备', desc: '继电器开关控制', channels: ['SWITCH'] },
]

const CHANNEL_SHORT: Record<ForceChannel, string> = {
  A: '模块 A · 踏板 A 加载力',
  B: '模块 B · 踏板 B 加载力',
  STEER: '倾向角 · 转盘 X/Y',
  TORQUE: '转向力 · 转盘力值',
  SWITCH: '二路开关 · 加载控制',
}

/** 模块数值块 */
function ValueBox({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <span className="ui-data-box !py-1.5 !px-3 min-w-[92px]">
      <span className="ui-label text-[12px]">{label}</span>
      <span className={`ui-value !text-[14px] ${accent ?? ''}`}>{value}</span>
    </span>
  )
}

interface ModuleRowProps {
  channel: ForceChannel
  st: ForceChannelState
  /** 当前显示力值（N，已应用 AD 标定与校正系数） */
  displayN: number | null
  /** 校正系数（默认 1，仅显示） */
  coefficient: number
  /** AD 标定（零点） */
  adCal: AdCalibration | undefined
  calWeight: string
  onCalWeightChange: (v: string) => void
  /** 清零：记录空载零点 AD + 设备零点命令 */
  onZero: () => void
  /** AD 标定：standardN 施加载荷 + zeroAd 零点，计算 nPerAd */
  onAdCalibrate: (standardN: number, zeroAd: number) => void
  /** 软件校正系数（设备读数可用时） */
  onSetCoefficient: (coef: number) => void
  /** 恢复出厂设置（Modbus 写 0x00FE） */
  onFactoryReset: () => void
}

/** 单个蓝牙模块行：状态 / 设备名 / 业务数值 / 操作 */
function ModuleRow({
  channel, st, displayN, coefficient, adCal, calWeight, onCalWeightChange, onZero,
  onAdCalibrate, onSetCoefficient, onFactoryReset,
}: ModuleRowProps) {
  const t = useT()
  const isAngle = channel === 'STEER'
  const isSwitch = channel === 'SWITCH'
  const isForce = !isAngle && !isSwitch
  const adCode = st.isConnected ? st.latest?.adCode ?? null : null
  const rawN = st.isConnected ? st.latest?.weightN ?? null : null
  /** 输入的施加载荷（N） */
  const standardN = Number(calWeight)
  /** 校准失败提示（点击后显示） */
  const [hint, setHint] = useState<string | null>(null)
  /** 校准成功提示（点击后显示） */
  const [success, setSuccess] = useState<string | null>(null)
  /** 恢复出厂二次确认（行内，避免 Tauri 未授权的 window.confirm） */
  const [confirmReset, setConfirmReset] = useState(false)

  /** 设备重量是否有效（mg 换算后非零） */
  const weightValid = rawN !== null && Math.abs(rawN) >= 0.01
  const adValid = adCal !== undefined && adCal.nPerAd !== 0
  /** 是否可显示力值（设备重量有效 / AD 已标定 / 软件系数已调整） */
  const calibrated = weightValid || adValid || Math.abs(coefficient - 1) > 1e-9

  /**
   * 力值校准（SSTS 单按钮流程）：
   * 施加标准载荷 N 后点击——
   * 1) 设备重量有效 → 软件系数 = 标准值 ÷ 当前读数（SSTS 方式）
   * 2) 重量无效但 AD 有变化 → AD 内码标定兜底
   */
  const handleCalibrate = () => {
    setSuccess(null)
    if (!Number.isFinite(standardN) || standardN <= 0) {
      setHint(t('请填写大于 0 的标准载荷（N）'))
      return
    }
    setHint(null)
    // 1) 设备读数系数（SSTS 方式，优先）
    if (weightValid && rawN !== null) {
      const coef = standardN / rawN
      if (Number.isFinite(coef) && coef > 0 && coef <= 1000) {
        onSetCoefficient(Number(coef.toFixed(5)))
        setSuccess(`${t('已校准：系数')} ${coef.toFixed(5)} (${standardN} N ÷ ${rawN.toFixed(2)} N)`)
        return
      }
    }
    // 2) AD 内码标定兜底
    if (adCal !== undefined && adCode !== null && Math.abs(adCode - adCal.zeroAd) >= 1) {
      const delta = adCode - adCal.zeroAd
      const nPerAd = standardN / delta
      if (Number.isFinite(nPerAd) && nPerAd !== 0) {
        onAdCalibrate(standardN, adCal.zeroAd)
        setSuccess(`${t('已标定：N/AD')} ${nPerAd.toExponential(3)} (${standardN} N ÷ Δ${delta})`)
        return
      }
    }
    setHint(
      adCal === undefined
        ? t('当前读数≈0：请加力后重试（或先清零记录 AD 零点）')
        : `${t('AD 与零点差值不足')} (Δ${adCode === null ? '--' : adCode - adCal.zeroAd}) — ${t('请先加力')}`
    )
  }

  return (
    <div className="flex items-center gap-3 rounded-xl border border-surface-variant bg-white px-4 py-3">
      <span
        className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
          st.isConnected ? 'bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.55)]' : 'bg-slate-300'
        }`}
      />
      <div className="min-w-0 w-[210px] flex-shrink-0">
        <div className="font-label-bold text-[14px] text-on-surface">{t(CHANNEL_SHORT[channel])}</div>
        <div className="font-label-sm text-outline truncate" title={st.deviceName}>
          {st.isConnected ? t(mappedDeviceLabel(st.deviceName)) : t('未连接')}
        </div>
        {/* 原始诊断：AD / AD 增量 / 换算比例 / 设备原始重量 / 零点 */}
        {isForce && st.isConnected && (
          <div className="font-label-sm monospaced-data text-outline/80">
            AD {adCode ?? '--'}
            {adCode !== null && adCal && <> · Δ{adCode - adCal.zeroAd}</>}
            {' · '}N/AD{' '}
            {adCal && adCal.nPerAd !== 0 ? adCal.nPerAd.toExponential(4) : '--'}
            {' · '}{t('原始')} {st.latest?.weightRaw ?? '--'} mg
            {' · '}{t('零点')} {adCal?.zeroAd ?? '--'}
          </div>
        )}
        {/* 校准结果 / 未标定说明 */}
        {isForce && st.isConnected && success && (
          <div className="font-label-sm text-emerald-700 leading-tight mt-0.5">✓ {success}</div>
        )}
        {isForce && st.isConnected && (hint || (!calibrated && !success)) && (
          <div className="font-label-sm text-amber-700 leading-tight mt-0.5">
            ⚠ {hint ?? t('未标定：施加标准载荷（N）后点「校准」')}
          </div>
        )}
        {/* 恢复出厂（独立行，行内二次确认，避免挤爆操作区） */}
        {isForce && st.isConnected && (
          <div className="flex items-center gap-2 mt-0.5">
            {confirmReset ? (
              <>
                <span className="font-label-sm text-critical whitespace-nowrap">{t('确认恢复出厂？')}</span>
                <button
                  onClick={() => {
                    setConfirmReset(false)
                    onFactoryReset()
                  }}
                  className="font-label-sm font-label-bold text-critical hover:underline"
                  title={t('设备零点/标定/参数将恢复出厂值，本地标定同步清除')}
                >
                  {t('确认')}
                </button>
                <button
                  onClick={() => setConfirmReset(false)}
                  className="font-label-sm text-outline hover:text-primary"
                >
                  {t('取消')}
                </button>
              </>
            ) : (
              <button
                onClick={() => setConfirmReset(true)}
                className="font-label-sm text-critical hover:underline"
                title={t('恢复出厂设置（Modbus 写寄存器 0x00FE）')}
              >
                {t('恢复出厂设置')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1" />

      {/* 业务数值区 */}
      <div className="flex items-center gap-2 flex-shrink-0">
        {isAngle && (
          <>
            <ValueBox label={t('倾角 X')} value={`${fmtNum(st.isConnected ? st.latestAngle?.angleX ?? null : null, 3)}°`} />
            <ValueBox label={t('倾角 Y')} value={`${fmtNum(st.isConnected ? st.latestAngle?.angleY ?? null : null, 3)}°`} />
          </>
        )}
        {isForce && (
          <>
            <ValueBox
              label={t('实时')}
              value={calibrated ? `${fmtNum(displayN, 2)} N` : t('未标定')}
              accent={calibrated ? '' : '!text-amber-600'}
            />
            <ValueBox
              label={t('系数')}
              value={
                adCal !== undefined && adCal.nPerAd !== 0
                  ? /* AD 标定路径：显示实际换算比例 N/AD */
                    adCal.nPerAd.toFixed(5)
                  : coefficient.toFixed(5)
              }
            />
          </>
        )}
        {isSwitch &&
          [1, 2].map((relay) => {
            const relayState = st.switchState?.relay === relay ? st.switchState : null
            const on = relayState?.on ?? false
            return (
              <ValueBox
                key={relay}
                label={t(relay === 1 ? '第1路' : '第2路')}
                value={relayState ? (on ? t('开') : t('关')) : '--'}
                accent={relayState ? (on ? '!text-emerald-600' : '!text-slate-400') : ''}
              />
            )
          })}
      </div>

      {/* 操作区（仅力值模块：零点校准 + 设备标定 + 系数校准） */}
      {isForce && (
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={onZero}
            disabled={!st.isConnected}
            className="ui-action-btn ui-action-btn-ghost !px-3 !py-1.5 !text-[12px]"
            title={t('零点校准：当前负载视为 0 N')}
          >
            {t('清零')}
          </button>
          <input
            value={calWeight}
            onChange={(e) => onCalWeightChange(e.target.value)}
            inputMode="decimal"
            placeholder={t('标准 N')}
            disabled={!st.isConnected}
            className="ui-input w-24 !py-1.5 text-center !text-[12px]"
            title={t('施加已知载荷（N）后填写')}
          />
          <button
            onClick={handleCalibrate}
            disabled={!st.isConnected}
            className="ui-action-btn !px-3 !py-1.5 !text-[12px]"
            title={t('施加标准载荷（N）后点击：系统自动按当前读数完成标定')}
          >
            {t('校准')}
          </button>
        </div>
      )}
    </div>
  )
}

/** 设备参数行 */
function SettingRow({
  label, hint, unit, value, onChange, onApply, applyLabel, disabled,
}: {
  label: string
  hint: string
  unit: string
  value: string
  onChange: (v: string) => void
  onApply: () => void
  applyLabel: string
  disabled: boolean
}) {
  return (
    <div className="flex items-center gap-4 py-3 border-b border-surface-variant last:border-b-0">
      <div className="flex-1 min-w-0">
        <div className="font-label-bold text-[14px] text-on-surface">{label}</div>
        <div className="font-label-sm text-outline">{hint}</div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode="decimal"
          disabled={disabled}
          className="ui-input w-28 text-center !text-[14px]"
        />
        <span className="font-label-sm text-outline w-8">{unit}</span>
        <button onClick={onApply} disabled={disabled} className="ui-action-btn !px-4 !py-2 !text-[13px]">
          {applyLabel}
        </button>
      </div>
    </div>
  )
}

export default function SettingsPage() {
  const t = useT()
  const { state, boards, actions, error } = useDevice()
  const { states: forceStates, actions: forceActions } = useForce()
  const {
    levelMethod, pulsesPerMm, pushFeed,
    forceCoefficients, adCalibration,
    setForceCoefficient, setAdZero, setAdCalibration,
    setLevelMethod, setPulsesPerMm, setPushFeed,
  } = useSettingsStore()

  const [target, setTarget] = useState<BoardSide>('A')
  const [plainConfirm, setPlainConfirm] = useState(false)
  const [forceModalOpen, setForceModalOpen] = useState(false)
  const [calWeights, setCalWeights] = useState<Record<ForceChannel, string>>({
    A: '', B: '', STEER: '', SWITCH: '', TORQUE: '',
  })
  const [netSsid, setNetSsid] = useState('')
  const [netNewPass, setNetNewPass] = useState('')
  const [netOldPass, setNetOldPass] = useState('')
  const [netResetPass, setNetResetPass] = useState('')
  const [netcfg, setNetcfg] = useState<{ ssid: string; pass: string } | null>(null)

  const connected = state.is_connected
  const targetConnected = boards[target].is_connected
  const targetPlain = boards[target].plain_mode
  const bleChannels: ForceChannel[] = BLUETOOTH_GROUPS.flatMap((g) => g.channels)
  const bleConnected = bleChannels.filter((c) => forceStates[c].isConnected).length

  const handleQueryNet = async () => {
    try {
      const cfg = await actions.netGetcfg(target)
      setNetcfg(cfg)
      setNetSsid(cfg.ssid)
    } catch { /* 错误已由 useDevice 记录 */ }
  }


  return (
    <div className="h-full overflow-y-auto p-4 space-y-3 max-w-6xl mx-auto">
      <div className="flex items-center gap-2 flex-shrink-0">
        <h1 className="text-[21px] font-black text-primary whitespace-nowrap">{t('设置')}</h1>
        <span className="px-2 py-0.5 rounded-full bg-[#0891b2]/8 border border-[#0891b2]/20 text-[9px] font-extrabold text-[#0891b2]">
          {t('参数与用户')}
        </span>
      </div>
      {error && (
        <div className="flex items-center justify-between px-4 py-2 rounded-[10px] bg-red-50 border border-red-200 text-red-700 font-label-bold">
          <span className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">error</span>
            {error}
          </span>
          <button onClick={actions.clearError} className="material-symbols-outlined text-[18px]">close</button>
        </div>
      )}

      {/* ===== 状态概览 ===== */}
      <div className="flex items-center gap-3 rounded-xl border border-surface-variant bg-white px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[20px] text-primary">bluetooth</span>
          <span className="font-label-bold text-[14px]">{t('蓝牙模块')}</span>
          <span className={`font-label-bold text-[14px] ${bleConnected > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
            {bleConnected}/{bleChannels.length} {t('已连接')}
          </span>
        </div>
        <div className="w-px h-5 bg-surface-variant" />
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[20px] text-primary">lan</span>
          <span className="font-label-bold text-[14px]">{t('WiFi 设备')}</span>
          {(['A', 'B'] as BoardSide[]).map((side) => (
            <span key={side} className="flex items-center gap-1">
              <span className={`led ${boards[side].is_connected ? 'on' : ''} !w-1.5 !h-1.5`} />
              <span
                className={`font-label-bold text-[13px] ${
                  boards[side].is_connected ? 'text-emerald-600' : 'text-slate-400'
                }`}
              >
                {t(side === 'A' ? 'A 板' : 'B 板')}
              </span>
            </span>
          ))}
        </div>
        <div className="flex-1" />
        <span className="font-label-sm text-outline">{t('蓝牙采集不依赖 WiFi 连接')}</span>
      </div>

      {/* ===== 蓝牙采集模块（按业务场景分组） ===== */}
      <IndustrialCard
        title={t('蓝牙采集模块')}
        headerRight={
          <Button variant="ghost" onClick={() => setForceModalOpen(true)} className="!py-1.5">
            {t('蓝牙模块联结')}
          </Button>
        }
      >
        <div className="p-4 space-y-4">
          {BLUETOOTH_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="flex items-baseline gap-2 mb-2">
                <span className="font-label-bold text-[13px] text-primary tracking-wide">{t(group.title)}</span>
                <span className="font-label-sm text-outline">{t(group.desc)}</span>
              </div>
              <div className="space-y-2">
                {group.channels.map((ch) => (
                  <ModuleRow
                    key={ch}
                    channel={ch}
                    st={forceStates[ch]}
                    displayN={channelForceN(
                      forceStates[ch],
                      ch,
                      forceCoefficients,
                      adCalibration
                    )}
                    coefficient={forceCoefficient(forceCoefficients, ch)}
                    adCal={adCalibration[ch]}
                    calWeight={calWeights[ch]}
                    onCalWeightChange={(v) => setCalWeights((p) => ({ ...p, [ch]: v }))}
                    onZero={() => {
                      // 记录空载 AD 零点，同时下发设备零点校准
                      const ad = forceStates[ch].latest?.adCode
                      if (ad !== undefined) setAdZero(ch, ad)
                      forceActions.zero(ch).catch(() => {})
                    }}
                    onAdCalibrate={(standardN, zeroAd) => {
                      const ad = forceStates[ch].latest?.adCode
                      if (ad === undefined) return
                      const delta = ad - zeroAd
                      if (Math.abs(delta) < 1) return
                      const nPerAd = standardN / delta
                      if (!Number.isFinite(nPerAd) || nPerAd === 0) return
                      setAdCalibration(ch, { zeroAd, nPerAd })
                    }}
                    onSetCoefficient={(c) => setForceCoefficient(ch, String(c))}
                    onFactoryReset={() => {
                      forceActions.factoryReset(ch).catch(() => {})
                      // 设备参数已恢复出厂，本地 AD 标定比例与软件系数同步清除
                      const existing = adCalibration[ch]
                      if (existing) setAdCalibration(ch, { zeroAd: existing.zeroAd, nPerAd: 0 })
                      setForceCoefficient(ch, '1')
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="rounded-[10px] bg-surface-container-low px-3 py-2.5 space-y-1">
            <div className="font-label-bold text-[12px] text-on-surface-variant">{t('力值校准使用说明')}</div>
            <div className="font-label-sm text-outline leading-relaxed">
              ① <span className="font-label-bold text-on-surface">{t('清零')}</span>
              {t('：空载状态下点击，当前负载视为 0。')}
              <br />
              ② <span className="font-label-bold text-on-surface">{t('校准')}</span>
              {t('：施加已知载荷（N）→ 填写标准 N → 点击「校准」，系统自动按当前读数完成标定（SSTS 同款流程，一步完成）。')}
              <br />
              ③ <span className="font-label-bold text-on-surface">{t('系数')}</span>
              {t('：标定后所有力值 = 当前读数 × 换算比例 × 系数；标定参数按通道保存，重启后保留。')}
            </div>
            <button
              onClick={() => {
                for (const ch of ['A', 'B', 'TORQUE'] as ForceChannel[]) {
                  setForceCoefficient(ch, '1')
                  const existing = adCalibration[ch]
                  if (existing) setAdCalibration(ch, { zeroAd: existing.zeroAd, nPerAd: 0 })
                }
              }}
              className="font-label-sm text-primary hover:underline"
            >
              {t('重置全部力值系数为 1')}
            </button>
          </div>
        </div>
      </IndustrialCard>

      <div className="grid md:grid-cols-2 gap-3 items-start">
      {/* ===== 设备参数（SET，需 WiFi 连接） ===== */}
      <IndustrialCard
        title={t('设备参数（SET）')}
        headerRight={
          <span className={`font-label-sm ${connected ? 'text-emerald-600' : 'text-amber-600'}`}>
            {connected ? t('已连接设备') : t('未连接设备 · 修改将在连接后生效')}
          </span>
        }
      >
        <div className="px-4">
          <div className="flex items-center gap-4 py-3 border-b border-surface-variant">
            <div className="flex-1 min-w-0">
              <div className="font-label-bold text-[14px] text-on-surface">{t('补正模式')}</div>
              <div className="font-label-sm text-outline">{t('1 = 一体倾角闭环，2 = 分离初始角度 ± 倾角')}</div>
            </div>
            <select
              value={levelMethod}
              onChange={(e) => setLevelMethod(e.target.value)}
              disabled={!connected}
              className="ui-input w-52 !py-2"
            >
              <option value="1">{t('1 · 一体倾角闭环')}</option>
              <option value="2">{t('2 · 分离初始角度 ± 倾角')}</option>
            </select>
            <button
              onClick={() => actions.setLevelMethod(Number(levelMethod)).catch(() => {})}
              disabled={!connected}
              className="ui-action-btn !px-4 !py-2 !text-[13px]"
            >
              {t('应用')}
            </button>
          </div>
          <SettingRow
            label={t('推杆脉冲当量')}
            hint={t('推杆位置脉冲换算毫米的比例，10–10000 脉冲/mm')}
            unit="P/mm"
            value={pulsesPerMm}
            onChange={setPulsesPerMm}
            onApply={() => actions.setPushPulsesPerMm(Number(pulsesPerMm)).catch(() => {})}
            applyLabel={t('应用（NVS）')}
            disabled={!connected}
          />
          <SettingRow
            label={t('推杆速度')}
            hint={t('推杆电机运行速度，1–500 RPM')}
            unit="RPM"
            value={pushFeed}
            onChange={setPushFeed}
            onApply={() => actions.setPushFeed(Number(pushFeed)).catch(() => {})}
            applyLabel={t('应用（NVS）')}
            disabled={!connected}
          />

        </div>
      </IndustrialCard>

      <UserManager />
      </div>

      {/* ===== 通信调试（按板） ===== */}
      <IndustrialCard
        title={t('通信调试')}
        headerRight={
          <div className="flex items-center gap-1.5">
            {(['A', 'B'] as BoardSide[]).map((side) => (
              <button
                key={side}
                onClick={() => setTarget(side)}
                className={`glass-btn !h-7 !px-3 !text-[12px] ${target === side ? 'primary' : ''}`}
              >
                {t(side === 'A' ? 'A 板' : 'B 板')}
                <span className={`led ${boards[side].is_connected ? 'on' : ''} !w-1.5 !h-1.5`} />
              </button>
            ))}
          </div>
        }
      >
        <div className="px-4 py-3 space-y-3">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <div className="font-label-bold text-[14px]">{t('传输加密模式')}</div>
              <div className="font-label-sm text-outline">
                {t('当前：')}{targetPlain ? t('明文（无加密，仅联调抓包使用）') : t('加密（AES-128-CTR + HMAC-MD5）')}
                {t('；断开重连后自动复位为加密')}
              </div>
            </div>
            {!targetPlain ? (
              plainConfirm ? (
                <div className="flex items-center gap-2">
                  <span className="font-label-bold text-critical text-[13px]">{t('确认切换明文？')}</span>
                  <Button
                    variant="critical"
                    onClick={async () => {
                      setPlainConfirm(false)
                      await actions.plainModeSet(target, true)
                    }}
                    disabled={!targetConnected}
                  >
                    {t('确认开启')}
                  </Button>
                  <Button variant="ghost" onClick={() => setPlainConfirm(false)}>{t('取消')}</Button>
                </div>
              ) : (
                <Button variant="ghost" icon="warning" onClick={() => setPlainConfirm(true)} disabled={!targetConnected}>
                  {t('开启明文模式')}
                </Button>
              )
            ) : (
              <Button onClick={() => actions.plainModeSet(target, false)} disabled={!targetConnected} icon="lock">
                {t('切回加密模式')}
              </Button>
            )}
          </div>
        </div>
      </IndustrialCard>

      {/* ===== 网络配置（NET，需 WiFi 连接） ===== */}
      <IndustrialCard
        title={t('网络配置（NET）')}
        headerRight={
          <div className="flex items-center gap-1.5">
            {(['A', 'B'] as BoardSide[]).map((side) => (
              <button
                key={side}
                onClick={() => setTarget(side)}
                className={`glass-btn !h-7 !px-3 !text-[12px] ${target === side ? 'primary' : ''}`}
              >
                {t(side === 'A' ? 'A 板' : 'B 板')}
                <span className={`led ${boards[side].is_connected ? 'on' : ''} !w-1.5 !h-1.5`} />
              </button>
            ))}
            <Button variant="ghost" onClick={handleQueryNet} disabled={!targetConnected} className="!py-1.5">
              {t('查询当前配置')}
            </Button>
          </div>
        }
      >
        <div className="p-4 space-y-4">
          {netcfg && (
            <div className="rounded-[10px] bg-surface-container-low px-3 py-2 font-label-sm monospaced-data text-on-surface-variant">
              {t('当前 SSID')}（{t(target === 'A' ? 'A 板' : 'B 板')}）：
              <span className="font-label-bold text-on-surface">{netcfg.ssid}</span>
              　{t('密码')}：{netcfg.pass}
            </div>
          )}
          <div className="grid grid-cols-3 gap-3 items-end">
            <div>
              <label className="font-label-sm text-on-surface-variant">{t('旧密码')}</label>
              <input
                value={netOldPass}
                onChange={(e) => setNetOldPass(e.target.value)}
                type="password"
                disabled={!targetConnected}
                className="ui-input mt-1 w-full !py-2"
              />
            </div>
            <div>
              <label className="font-label-sm text-on-surface-variant">{t('新 SSID（1–32）')}</label>
              <input
                value={netSsid}
                onChange={(e) => setNetSsid(e.target.value)}
                disabled={!targetConnected}
                className="ui-input mt-1 w-full !py-2"
              />
            </div>
            <div>
              <label className="font-label-sm text-on-surface-variant">{t('新密码（8–64）')}</label>
              <input
                value={netNewPass}
                onChange={(e) => setNetNewPass(e.target.value)}
                type="password"
                disabled={!targetConnected}
                className="ui-input mt-1 w-full !py-2"
              />
            </div>
          </div>
          <Button
            onClick={() => actions.netSetcfg(target, netOldPass, netSsid, netNewPass).catch(() => {})}
            disabled={!targetConnected || !netOldPass || !netSsid || !netNewPass}
          >
            {t('保存网络配置（重启后生效）')}
          </Button>

          <div className="border-t border-surface-variant pt-4">
            <div className="font-label-bold text-[14px] text-critical">{t('恢复默认配置')}</div>
            <div className="font-label-sm text-outline mb-2">
              {t('清空 WiFi 配置并恢复出厂网络设置（需当前密码或紧急密码 XDESIN2026）')}
            </div>
            <div className="flex items-end gap-3">
              <div className="w-56">
                <input
                  value={netResetPass}
                  onChange={(e) => setNetResetPass(e.target.value)}
                  type="password"
                  placeholder={t('密码')}
                  disabled={!targetConnected}
                  className="ui-input w-full !py-2"
                />
              </div>
              <Button
                variant="critical"
                onClick={() => actions.netReset(target, netResetPass).catch(() => {})}
                disabled={!targetConnected || !netResetPass}
              >
                {t('恢复默认')}
              </Button>
            </div>
          </div>
        </div>
      </IndustrialCard>

      <ForceModal open={forceModalOpen} onClose={() => setForceModalOpen(false)} />
    </div>
  )
}
