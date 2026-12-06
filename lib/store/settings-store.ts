import { create } from 'zustand'
import type { ForceChannelState } from '@/lib/comm/types'
import {
  initAppSettings,
  getSetting,
  setSetting,
  getJsonSetting,
  setJsonSetting,
} from '@/lib/db/app-settings'

const COEF_KEY = 'xdesin-force-coefficients'
const AD_CAL_KEY = 'xdesin-force-ad-calibration'

/** 各设备参数的持久化 key */
const PARAM_KEYS = {
  reportHz: 'xdesin-settings-report-hz',
  levelMethod: 'xdesin-settings-level-method',
  pulsesPerMm: 'xdesin-settings-pulses-per-mm',
  pushFeed: 'xdesin-settings-push-feed',
  levelSpeed: 'xdesin-settings-level-speed',
  levelTol: 'xdesin-settings-level-tol',
  levelRatio: 'xdesin-settings-level-ratio',
} as const

const DEFAULTS = {
  reportHz: '10',
  levelMethod: '1',
  pulsesPerMm: '787.4',
  pushFeed: '60',
  levelSpeed: '120',
  levelTol: '0.05',
  levelRatio: '1.0',
}

/** AD 内码标定：zeroAd = 空载零点 AD，nPerAd = 每 AD 内码对应的牛顿数 */
export interface AdCalibration {
  zeroAd: number
  nPerAd: number
}

/** 读取通道校正系数（非法值回退 1） */
export function forceCoefficient(coefs: Record<string, string>, channel: string): number {
  const n = Number(coefs[channel])
  return Number.isFinite(n) && n > 0 ? n : 1
}

/**
 * 计算通道力值（N）。
 *
 * 优先使用设备回传重量（mg → N，SSTS 方式）：weightN × 软件系数；
 * 设备重量无效（≈0）且有 AD 标定时，回退到 AD 内码换算：
 *   (adCode − zeroAd) × nPerAd × 系数
 */
export function channelForceN(
  st: ForceChannelState,
  channel: string,
  coefficients: Record<string, string>,
  adCalibration: Record<string, AdCalibration>
): number | null {
  if (!st.isConnected || !st.latest) return null
  const coef = forceCoefficient(coefficients, channel)
  // 设备重量字段有效（mg 换算后非零）→ SSTS 方式
  if (Math.abs(st.latest.weightN) >= 0.01) {
    return st.latest.weightN * coef
  }
  // 重量无效 → AD 内码标定兜底
  const cal = adCalibration[channel]
  if (cal && Number.isFinite(cal.nPerAd) && cal.nPerAd !== 0) {
    return (st.latest.adCode - cal.zeroAd) * cal.nPerAd * coef
  }
  return st.latest.weightN * coef
}

interface SettingsStore {
  /** 遥测上报频率 Hz（1-50） */
  reportHz: string
  /** 补正模式：1 一体倾角闭环 / 2 分离初始角度 ± 倾角 */
  levelMethod: string
  /** 推杆脉冲当量（10-10000） */
  pulsesPerMm: string
  /** 推杆速度 RPM（1-500） */
  pushFeed: string
  /** 调平速度（1-360） */
  levelSpeed: string
  /** 调平死区（0.001-5） */
  levelTol: string
  /** 调平传动比（0.01-100） */
  levelRatio: string
  /** 力值校正系数（按蓝牙通道，默认 1） */
  forceCoefficients: Record<string, string>
  /** 力值 AD 内码标定（按通道） */
  adCalibration: Record<string, AdCalibration>
  /** 是否已从 SQLite 恢复 */
  hydrated: boolean
  setReportHz: (v: string) => void
  setLevelMethod: (v: string) => void
  setPulsesPerMm: (v: string) => void
  setPushFeed: (v: string) => void
  setLevelSpeed: (v: string) => void
  setLevelTol: (v: string) => void
  setLevelRatio: (v: string) => void
  setForceCoefficient: (channel: string, v: string) => void
  /** 记录空载零点 AD（保留已标定的 nPerAd） */
  setAdZero: (channel: string, zeroAd: number) => void
  /** 设置完整 AD 标定 */
  setAdCalibration: (channel: string, cal: AdCalibration) => void
  /** 启动时从 SQLite 恢复全部设置 */
  hydrateFromPersist: () => Promise<void>
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  reportHz: getSetting(PARAM_KEYS.reportHz) ?? DEFAULTS.reportHz,
  levelMethod: getSetting(PARAM_KEYS.levelMethod) ?? DEFAULTS.levelMethod,
  pulsesPerMm: getSetting(PARAM_KEYS.pulsesPerMm) ?? DEFAULTS.pulsesPerMm,
  pushFeed: getSetting(PARAM_KEYS.pushFeed) ?? DEFAULTS.pushFeed,
  levelSpeed: getSetting(PARAM_KEYS.levelSpeed) ?? DEFAULTS.levelSpeed,
  levelTol: getSetting(PARAM_KEYS.levelTol) ?? DEFAULTS.levelTol,
  levelRatio: getSetting(PARAM_KEYS.levelRatio) ?? DEFAULTS.levelRatio,
  forceCoefficients: getJsonSetting<Record<string, string>>(COEF_KEY, {}),
  adCalibration: getJsonSetting<Record<string, AdCalibration>>(AD_CAL_KEY, {}),
  hydrated: false,

  setReportHz: (v) => {
    setSetting(PARAM_KEYS.reportHz, v)
    set({ reportHz: v })
  },
  setLevelMethod: (v) => {
    setSetting(PARAM_KEYS.levelMethod, v)
    set({ levelMethod: v })
  },
  setPulsesPerMm: (v) => {
    setSetting(PARAM_KEYS.pulsesPerMm, v)
    set({ pulsesPerMm: v })
  },
  setPushFeed: (v) => {
    setSetting(PARAM_KEYS.pushFeed, v)
    set({ pushFeed: v })
  },
  setLevelSpeed: (v) => {
    setSetting(PARAM_KEYS.levelSpeed, v)
    set({ levelSpeed: v })
  },
  setLevelTol: (v) => {
    setSetting(PARAM_KEYS.levelTol, v)
    set({ levelTol: v })
  },
  setLevelRatio: (v) => {
    setSetting(PARAM_KEYS.levelRatio, v)
    set({ levelRatio: v })
  },
  setForceCoefficient: (channel, v) => {
    const next = { ...get().forceCoefficients, [channel]: v }
    setJsonSetting(COEF_KEY, next)
    set({ forceCoefficients: next })
  },
  setAdZero: (channel, zeroAd) => {
    const prev = get().adCalibration[channel]
    const next = {
      ...get().adCalibration,
      [channel]: { zeroAd, nPerAd: prev?.nPerAd ?? 0 },
    }
    setJsonSetting(AD_CAL_KEY, next)
    set({ adCalibration: next })
  },
  setAdCalibration: (channel, cal) => {
    const next = { ...get().adCalibration, [channel]: cal }
    setJsonSetting(AD_CAL_KEY, next)
    set({ adCalibration: next })
  },
  hydrateFromPersist: async () => {
    await initAppSettings()
    set({
      reportHz: getSetting(PARAM_KEYS.reportHz) ?? DEFAULTS.reportHz,
      levelMethod: getSetting(PARAM_KEYS.levelMethod) ?? DEFAULTS.levelMethod,
      pulsesPerMm: getSetting(PARAM_KEYS.pulsesPerMm) ?? DEFAULTS.pulsesPerMm,
      pushFeed: getSetting(PARAM_KEYS.pushFeed) ?? DEFAULTS.pushFeed,
      levelSpeed: getSetting(PARAM_KEYS.levelSpeed) ?? DEFAULTS.levelSpeed,
      levelTol: getSetting(PARAM_KEYS.levelTol) ?? DEFAULTS.levelTol,
      levelRatio: getSetting(PARAM_KEYS.levelRatio) ?? DEFAULTS.levelRatio,
      forceCoefficients: getJsonSetting<Record<string, string>>(COEF_KEY, {}),
      adCalibration: getJsonSetting<Record<string, AdCalibration>>(AD_CAL_KEY, {}),
      hydrated: true,
    })
  },
}))
