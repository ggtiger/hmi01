import { isTauri } from '@/lib/tauri'

/**
 * 应用设置持久化（SQLite 键值表）。
 *
 * 生产模式下 Next sidecar 每次启动端口随机，WebView 的 origin 随之变化，
 * localStorage 按 origin 隔离 → 每次启动都是空存储，设置会丢失。
 * SQLite 落在应用数据目录，与 origin 无关，因此统一用它持久化本地设置。
 *
 * 非 Tauri（浏览器调试）仍回退 localStorage，行为不变。
 */

const DB_URL = 'sqlite:xdesin_settings.db'
const TABLE = 'app_settings'

let db: any = null
/** 内存缓存：同步读取，供 Zustand 初始化/渲染使用 */
let cache: Map<string, string> | null = null
let initPromise: Promise<void> | null = null
let writeChain: Promise<unknown> = Promise.resolve()

export function isSettingsDbReady(): boolean {
  return cache !== null
}

/** 初始化数据库并加载全部设置；重复调用返回同一个 Promise */
export async function initAppSettings(): Promise<void> {
  if (typeof window === 'undefined') return
  if (initPromise) return initPromise

  initPromise = (async () => {
    if (!isTauri()) {
      cache = new Map()
      return
    }
    try {
      const Database = (await import('@tauri-apps/plugin-sql')).default
      db = await Database.load(DB_URL)
      await db.execute(`
        CREATE TABLE IF NOT EXISTS ${TABLE} (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        )
      `)
      const rows: any[] = await db.select(`SELECT key, value FROM ${TABLE}`)
      const next = new Map<string, string>()
      for (const row of rows) next.set(row.key, row.value)

      // 一次性迁移：旧版本写在 localStorage 的设置（同 origin 调试/升级场景）补写进 SQLite
      const pending: [string, string][] = []
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i)
          if (!key || !key.startsWith('xdesin')) continue
          if (next.has(key)) continue
          const value = localStorage.getItem(key)
          if (value != null) {
            next.set(key, value)
            pending.push([key, value])
          }
        }
      } catch { /* localStorage 不可用时忽略 */ }

      cache = next
      for (const [key, value] of pending) enqueueWrite(key, value)
    } catch (err) {
      // 数据库不可用时退回 localStorage，不阻塞应用
      console.warn('[settings-db] SQLite 初始化失败，回退 localStorage：', err)
      cache = new Map()
      db = null
    }
  })()

  return initPromise
}

/** 同步读取配置（初始化前回退 localStorage） */
export function getSetting(key: string): string | null {
  if (cache?.has(key)) return cache.get(key)!
  if (typeof window !== 'undefined') {
    try {
      return localStorage.getItem(key)
    } catch { /* ignore */ }
  }
  return null
}

/** 同步写缓存 + 异步落 SQLite（同时写 localStorage 兜底） */
export function setSetting(key: string, value: string): void {
  if (cache) cache.set(key, value)
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(key, value)
    } catch { /* ignore */ }
  }
  enqueueWrite(key, value)
}

export function removeSetting(key: string): void {
  if (cache) cache.delete(key)
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(key)
    } catch { /* ignore */ }
  }
  enqueueDelete(key)
}

export function getJsonSetting<T>(key: string, fallback: T): T {
  const raw = getSetting(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function setJsonSetting(key: string, value: unknown): void {
  setSetting(key, JSON.stringify(value))
}

function enqueueWrite(key: string, value: string): void {
  const handle = db
  if (!handle) return
  writeChain = writeChain
    .then(() =>
      handle.execute(
        `INSERT OR REPLACE INTO ${TABLE} (key, value, updated_at) VALUES (?, ?, datetime('now','localtime'))`,
        [key, value]
      )
    )
    .catch((err: unknown) => {
      console.warn('[settings-db] 写入失败：', key, err)
    })
}

function enqueueDelete(key: string): void {
  const handle = db
  if (!handle) return
  writeChain = writeChain
    .then(() => handle.execute(`DELETE FROM ${TABLE} WHERE key = ?`, [key]))
    .catch((err: unknown) => {
      console.warn('[settings-db] 删除失败：', key, err)
    })
}
