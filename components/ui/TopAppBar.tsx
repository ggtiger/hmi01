"use client"

import { useState, useEffect, useRef, useCallback } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { invoke } from '@tauri-apps/api/core'
import { WindowControls } from './WindowControls'
import SettingsModal from './SettingsModal'
import UpdateNotification from './UpdateNotification'
import { AutoUpdater, checkServerDelta, checkForUpdate } from '@/lib/updater'
import { useUpdaterStore } from '@/lib/store'
import { useT, useI18nStore, useLocaleHydration } from '@/lib/i18n'

// 导航顺序对齐《软件UI》PPT：踏板测试 / 转盘测试 / 手动及状态检测 / 数据记录 / 设置 / 帮助
const navItems = [
  { label: '踏板测试', icon: 'footprint', href: '/pedal-test' },
  { label: '转盘测试', icon: 'rotate_right', href: '/steering-test' },
  { label: '手动及状态检测', icon: 'settings_input_component', href: '/motor-debug' },
  { label: '数据记录', icon: 'storage', href: '/records' },
  { label: '设置', icon: 'tune', href: '/settings' },
  { label: '帮助', icon: 'help', href: '/help' },
]

export default function TopAppBar() {
  const pathname = usePathname()
  useLocaleHydration()
  const t = useT()
  const locale = useI18nStore((s) => s.locale)
  const setLocale = useI18nStore((s) => s.setLocale)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [langOpen, setLangOpen] = useState(false)
  const langRef = useRef<HTMLDivElement>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const setAvailable = useUpdaterStore((s) => s.setAvailable)
  const setServerReady = useUpdaterStore((s) => s.setServerReady)
  const showServerUpdatedToast = useUpdaterStore((s) => s.showServerUpdatedToast)
  const updaterRef = useRef<AutoUpdater | null>(null)

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [])

  const closeMenu = useCallback(() => setContextMenu(null), [])

  // Close on Escape key
  useEffect(() => {
    if (!contextMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu() }
    const onClick = () => closeMenu()
    window.addEventListener('keydown', onKey)
    window.addEventListener('click', onClick)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('click', onClick) }
  }, [contextMenu, closeMenu])

  const menuItems = [
    { label: '刷新页面', action: () => window.location.reload() },
    { label: '开发者工具', action: () => invoke('open_devtools') },
    { label: '检查热更新', action: () => checkServerDelta() },
    { label: '检查全量更新', action: () => checkForUpdate() },
  ]

  // 语言下拉：Esc 关闭；点击外部关闭（延迟注册 mousedown，避免同一次点击把自己关掉）
  useEffect(() => {
    if (!langOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLangOpen(false) }
    const onOutside = (e: MouseEvent) => {
      if (!langRef.current?.contains(e.target as Node)) setLangOpen(false)
    }
    window.addEventListener('keydown', onKey)
    const timer = window.setTimeout(() => document.addEventListener('mousedown', onOutside), 0)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onOutside)
    }
  }, [langOpen])

  useEffect(() => {
    const updater = new AutoUpdater()
    updaterRef.current = updater
    updater.start({
      onTauriUpdate: (info) => {
        console.log('[TopAppBar] 发现全量更新:', info.version)
        setAvailable(info)
      },
      onUpdateReady: (version, localPath) => {
        console.log('[TopAppBar] 热更新已下载:', version, localPath)
        setServerReady(version, localPath)
      },
      onServerUpdated: (newVersion) => {
        console.log('[TopAppBar] Server 已更新到:', newVersion)
        showServerUpdatedToast(newVersion)
      },
      onError: (err) => {
        console.warn('[TopAppBar] 更新检查出错:', err)
      },
    })
    return () => updater.stop()
  }, [setAvailable, setServerReady, showServerUpdatedToast])

  return (
    <header
      className="flex-shrink-0 z-50 flex items-center justify-between px-4 h-14 w-full bg-white/60 backdrop-blur-xl border-b border-white/70 shadow-[0_8px_30px_rgba(31,86,130,0.08)] font-inter text-body-md text-primary antialiased select-none draggable-region relative"
      data-tauri-drag-region
      onContextMenu={handleContextMenu}
    >
      <Link
        href="/"
        className="text-lg font-black text-primary tracking-tighter flex items-center flex-shrink-0 min-w-0"
        title={t('命令监测')}
      >
        <img src="/icon.png" alt={t('汽车智能驾驶舱踏板-方向盘性能检测系统')} className="w-7 h-7 mr-2 rounded flex-shrink-0" />
        <span className={`truncate max-w-[260px] ${locale === 'en' ? 'hidden xl:inline' : ''}`}>
          {t('汽车智能驾驶舱踏板-方向盘性能检测系统')}
        </span>
      </Link>

      {/* 导航胶囊（右对齐，参考 PPT 设计稿） */}
      <div className="flex items-center gap-2">
        <nav className="hidden md:flex items-center gap-1.5">
          {navItems.map((item) => {
            const isActive = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href)
            return (
              <Link
                key={item.href + item.label}
                href={item.href}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-[10px] font-label-bold text-[13px] transition-colors ${
                  isActive
                    ? 'text-white shadow-[0_4px_18px_rgba(8,145,178,0.3)] bg-[linear-gradient(135deg,rgba(8,145,178,0.92),rgba(37,99,235,0.92))]'
                    : 'text-slate-600 hover:bg-white/70 hover:text-primary'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">{item.icon}</span>
                {t(item.label)}
              </Link>
            )
          })}
          {/* 语言切换：简体中文 / English（标记 no-drag，避免窗口拖拽区域吞掉点击） */}
          <div
            className="relative"
            ref={langRef}
            data-tauri-no-drag
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            <button
              onClick={() => setLangOpen((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] font-label-bold text-[13px] text-slate-600 hover:bg-white/70 hover:text-primary transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">language</span>
              {locale === 'zh' ? '简体中文' : 'English'}
              <span className={`material-symbols-outlined text-[14px] transition-transform ${langOpen ? 'rotate-180' : ''}`}>
                expand_more
              </span>
            </button>
            {langOpen && (
              <div
                className="absolute right-0 top-full mt-1 min-w-[150px] rounded-xl bg-white/95 backdrop-blur-xl border border-white/80 shadow-[0_14px_40px_rgba(31,86,130,0.12)] py-1 text-[13px] z-[9999]"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  className={`w-full text-left px-4 py-2 hover:bg-white/80 flex items-center justify-between ${
                    locale === 'zh' ? 'text-primary font-label-bold' : 'text-slate-600'
                  }`}
                  onClick={() => {
                    setLocale('zh')
                    setLangOpen(false)
                  }}
                >
                  简体中文
                  {locale === 'zh' && <span className="material-symbols-outlined text-[16px]">check</span>}
                </button>
                <button
                  className={`w-full text-left px-4 py-2 hover:bg-white/80 flex items-center justify-between ${
                    locale === 'en' ? 'text-primary font-label-bold' : 'text-slate-600'
                  }`}
                  onClick={() => {
                    setLocale('en')
                    setLangOpen(false)
                  }}
                >
                  English
                  {locale === 'en' && <span className="material-symbols-outlined text-[16px]">check</span>}
                </button>
              </div>
            )}
          </div>
        </nav>
        <WindowControls />
      </div>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <UpdateNotification />
      {contextMenu && (
        <div
          className="fixed z-[9999] min-w-[160px] rounded-lg bg-slate-800 border border-slate-700 shadow-xl py-1 text-sm text-slate-100"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {menuItems.map((item) => (
            <button
              key={item.label}
              className="w-full text-left px-4 py-2 hover:bg-slate-700 transition-colors"
              onClick={() => { item.action(); closeMenu() }}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
      )}
    </header>
  )
}
