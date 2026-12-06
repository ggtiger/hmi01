'use client'

import { create } from 'zustand'
import { useCallback, useEffect } from 'react'
import { EN } from './messages'
import { initAppSettings, getSetting, setSetting } from '@/lib/db/app-settings'

export type Locale = 'zh' | 'en'

const STORAGE_KEY = 'xdesin-locale'

/** 语言恢复只执行一次（异步） */
let hydratePromise: Promise<void> | null = null

interface I18nState {
  locale: Locale
  hydrated: boolean
  setLocale: (locale: Locale) => void
  hydrate: () => void
}

export const useI18nStore = create<I18nState>((set, get) => ({
  locale: 'zh',
  hydrated: false,
  setLocale: (locale) => {
    setSetting(STORAGE_KEY, locale)
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN'
      document.title = translate(locale, '汽车智能驾驶舱踏板-方向盘性能检测系统')
    }
    set({ locale })
  },
  hydrate: () => {
    if (get().hydrated || hydratePromise) return
    hydratePromise = (async () => {
      await initAppSettings()
      const saved = getSetting(STORAGE_KEY)
      const locale: Locale = saved === 'en' || saved === 'zh' ? saved : 'zh'
      if (typeof document !== 'undefined') {
        document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN'
        document.title = translate(locale, '汽车智能驾驶舱踏板-方向盘性能检测系统')
      }
      set({ locale, hydrated: true })
    })()
  },
}))

/** 中文原文直接显示；英文模式查词典，缺词回退中文 */
export function translate(locale: Locale, zh: string): string {
  if (locale === 'zh') return zh
  return EN[zh] ?? zh
}

/** 组件内使用：const t = useT(); t('开始测试') */
export function useT() {
  const locale = useI18nStore((s) => s.locale)
  return useCallback((zh: string) => translate(locale, zh), [locale])
}

/** 应用启动时从 SQLite 恢复语言（放在布局中挂载一次） */
export function useLocaleHydration() {
  const hydrate = useI18nStore((s) => s.hydrate)
  useEffect(() => {
    hydrate()
  }, [hydrate])
}
