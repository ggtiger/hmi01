import { useAppStore } from './app-store'
import { useSettingsStore } from './settings-store'
import { useUserStore } from './user-store'
import { useI18nStore } from '@/lib/i18n'

let started: Promise<void> | null = null

/**
 * 启动时从 SQLite 恢复全部本地设置（幂等）。
 * 必须在 initAppSettings() 之后调用；各 store 的 hydrateFromPersist 内部也会等待初始化。
 */
export function hydrateAllStores(): Promise<void> {
  if (!started) {
    started = Promise.all([
      useAppStore.getState().hydrateFromPersist(),
      useSettingsStore.getState().hydrateFromPersist(),
      useUserStore.getState().hydrateFromPersist(),
    ])
      .then(() => {
        useI18nStore.getState().hydrate()
      })
      .then(() => undefined)
      .catch((err) => {
        console.warn('[hydrate] 设置恢复失败：', err)
      })
  }
  return started
}
