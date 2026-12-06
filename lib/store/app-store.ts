import { create } from 'zustand'
import { loadConfig } from '../config'
import type { BoardSide } from '../comm/types'
import { initAppSettings, getJsonSetting, setJsonSetting } from '@/lib/db/app-settings'

export interface BoardConn {
  ip: string
  port: string
}

interface AppStore {
  /** A/B 双板连接参数（默认下位机 STA 固定 IP） */
  boards: Record<BoardSide, BoardConn>
  setBoardIp: (side: BoardSide, ip: string) => void
  setBoardPort: (side: BoardSide, port: string) => void
  // 兼容旧页面：等价于 A 板
  ip: string
  port: string
  setIp: (ip: string) => void
  setPort: (port: string) => void
  initFromConfig: () => Promise<void>
  /** 启动时从 SQLite 恢复连接参数 */
  hydrateFromPersist: () => Promise<void>
}

const DEFAULT_BOARDS: Record<BoardSide, BoardConn> = {
  A: { ip: '192.168.8.88', port: '10001' },
  B: { ip: '192.168.8.89', port: '10001' },
}

const BOARDS_KEY = 'xdesin-boards'

function mergeBoards(saved: Partial<Record<BoardSide, BoardConn>>): Record<BoardSide, BoardConn> {
  return {
    A: { ...DEFAULT_BOARDS.A, ...(saved.A ?? {}) },
    B: { ...DEFAULT_BOARDS.B, ...(saved.B ?? {}) },
  }
}

export const useAppStore = create<AppStore>((set, get) => {
  const initial = mergeBoards(getJsonSetting<Partial<Record<BoardSide, BoardConn>>>(BOARDS_KEY, {}))
  return {
    boards: initial,
    ip: initial.A.ip,
    port: initial.A.port,

    setBoardIp: (side, ip) => {
      const boards = { ...get().boards, [side]: { ...get().boards[side], ip } }
      setJsonSetting(BOARDS_KEY, boards)
      set({ boards, ...(side === 'A' ? { ip } : {}) })
    },
    setBoardPort: (side, port) => {
      const boards = { ...get().boards, [side]: { ...get().boards[side], port } }
      setJsonSetting(BOARDS_KEY, boards)
      set({ boards, ...(side === 'A' ? { port } : {}) })
    },

    initFromConfig: async () => {
      // 优先使用用户已保存的连接参数，避免 Rust 默认配置覆盖
      const saved = getJsonSetting<Partial<Record<BoardSide, BoardConn>>>(BOARDS_KEY, {})
      if (saved.A || saved.B) {
        const boards = mergeBoards(saved)
        set({ boards, ip: boards.A.ip, port: boards.A.port })
        return
      }
      try {
        const c = await loadConfig()
        const a = { ip: c.device.ip, port: String(c.device.port) }
        set({ boards: { ...get().boards, A: a }, ip: a.ip, port: a.port })
      } catch (err) {
        console.warn('[AppStore] initFromConfig failed:', err)
      }
    },
    hydrateFromPersist: async () => {
      await initAppSettings()
      const boards = mergeBoards(getJsonSetting<Partial<Record<BoardSide, BoardConn>>>(BOARDS_KEY, {}))
      set({ boards, ip: boards.A.ip, port: boards.A.port })
    },
    // 旧接口：写入 A 板
    setIp: (ip) => get().setBoardIp('A', ip),
    setPort: (port) => get().setBoardPort('A', port),
  }
})
