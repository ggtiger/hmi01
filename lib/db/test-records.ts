import { isTauri } from '@/lib/tauri'
import type { MeasurePoint } from '@/lib/store/pedal-store'
import { parseSessionData, type TestSession } from '@/lib/session-record'

/** 测试记录（SQLite 宽表 + JSON 测量数据） */
export interface TestRecord {
  id: number
  timestamp: string
  side: string
  summary: string           // 摘要（如「A 侧 · 5 个记录点」）
  measureData: MeasurePoint[]
  /** 踏板合并测试的 A/B 数据与趋势；旧记录为空 */
  session?: TestSession
  createdAt: string
}

// 数据库单例
let db: any = null
let initPromise: Promise<void> | null = null

// 初始化数据库连接 + 建表（共享 Promise，避免并发 ALTER/提前使用未迁移连接）
export async function initTestDB(): Promise<void> {
  if (!isTauri()) return
  if (!initPromise) {
    initPromise = (async () => {
      const Database = (await import('@tauri-apps/plugin-sql')).default
      const conn = await Database.load('sqlite:xdesin_records.db')
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS test_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp TEXT NOT NULL,
          side TEXT NOT NULL,
          summary TEXT NOT NULL,
          measure_data TEXT NOT NULL,
          session_data TEXT,
          created_at TEXT DEFAULT (datetime('now','localtime'))
        )
      `)
      // 旧版本数据库没有 session_data 列，启动时补列并保留历史记录
      const columns = await conn.select(
        "SELECT name FROM pragma_table_info('test_records')"
      ) as Array<{ name: string }>
      if (!columns.some((c) => c.name === 'session_data')) {
        await conn.execute('ALTER TABLE test_records ADD COLUMN session_data TEXT')
      }
      db = conn
    })().catch((err) => {
      // 失败后允许下次重试
      initPromise = null
      throw err
    })
  }
  await initPromise
}

// 保存一条记录
export async function saveTestRecord(record: {
  timestamp: string
  side: string
  summary: string
  measureData: MeasurePoint[]
  session?: TestSession
}): Promise<number | null> {
  if (!db) await initTestDB()
  if (!db) return null
  const result = await db.execute(
    'INSERT INTO test_records (timestamp, side, summary, measure_data, session_data) VALUES (?, ?, ?, ?, ?)',
    [
      record.timestamp,
      record.side,
      record.summary,
      JSON.stringify(record.measureData),
      record.session ? JSON.stringify(record.session) : null,
    ]
  )
  return result.lastInsertId ?? null
}

// 获取所有记录（时间倒序）
export async function getAllTestRecords(): Promise<TestRecord[]> {
  if (!db) await initTestDB()
  if (!db) return []
  const rows: any[] = await db.select('SELECT * FROM test_records ORDER BY id DESC')
  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    side: row.side,
    summary: row.summary,
    measureData: JSON.parse(row.measure_data),
    session: parseSessionData(row.session_data),
    createdAt: row.created_at,
  }))
}

// 删除指定记录
export async function deleteTestRecord(id: number): Promise<boolean> {
  if (!db) await initTestDB()
  if (!db) return false
  const result = await db.execute('DELETE FROM test_records WHERE id = ?', [id])
  return result.rowsAffected > 0
}
