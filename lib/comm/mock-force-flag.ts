/**
 * BLE 模拟开关（仅浏览器调试用）
 *
 * 启用方式（任一）：
 *   1. URL 带 ?mockBle=1 —— 会写入 sessionStorage，站内路由跳转后保持
 *   2. .env.local 设 NEXT_PUBLIC_MOCK_BLE=1
 *   3. sessionStorage 里 xdesin-mock-ble=1
 * ?mockBle=0 可关闭
 *
 * 独立成小模块，让 force-service / use-force 只做一次同步判断，
 * 真正的模拟实现走动态 import，未启用时不会加载。
 */

const STORAGE_KEY = 'xdesin-mock-ble';

let cached: boolean | null = null;

export function isMockForceEnabled(): boolean {
  if (cached !== null) return cached;
  if (typeof window === 'undefined') return false;

  // Tauri 桌面壳内默认禁用，避免现场测试台出现伪造的力值/角度数据；
  // 确需在桌面端演示时，构建前设 NEXT_PUBLIC_MOCK_BLE=1。
  const inTauri = '__TAURI_INTERNALS__' in window;
  if (inTauri && process.env.NEXT_PUBLIC_MOCK_BLE !== '1') {
    cached = false;
    return cached;
  }

  if (process.env.NEXT_PUBLIC_MOCK_BLE === '1') {
    cached = true;
    return cached;
  }

  try {
    const q = new URLSearchParams(window.location.search).get('mockBle');
    if (q === '1') {
      sessionStorage.setItem(STORAGE_KEY, '1');
      cached = true;
    } else if (q === '0') {
      sessionStorage.removeItem(STORAGE_KEY);
      cached = false;
    } else {
      cached = sessionStorage.getItem(STORAGE_KEY) === '1';
    }
  } catch {
    cached = false;
  }
  return cached;
}
