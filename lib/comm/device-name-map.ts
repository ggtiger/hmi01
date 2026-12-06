/**
 * 蓝牙设备名 → 业务名称/通道 映射
 *
 * 现场设备广播名固定，扫描到后自动换算成业务名称，并按映射自动绑定通道：
 * - WEIGHT_S02 → 踏板A（加载力通道 A）
 * - WEIGHT_S01 → 踏板B（加载力通道 B）
 * - WEIGHT_S03 → 转向力（转盘力值通道 TORQUE）
 * - DSJH_B006 → 倾向角（转盘角度通道 STEER）
 *
 * 匹配规则：忽略大小写、空格，并把字母 O 与数字 0 视为等价
 * （设计稿/设备标签上存在 WEIGHT_SO3 与 WEIGHT_S03 混写的情况）。
 */
import type { ForceChannel } from './types';

export interface DeviceNameMapping {
  /** 原始广播名（用于匹配） */
  match: string;
  /** 业务显示名 */
  label: string;
  /** 自动绑定的通道 */
  channel: ForceChannel;
}

export const DEVICE_NAME_MAPPINGS: DeviceNameMapping[] = [
  { match: 'WEIGHT_S02', label: '踏板A', channel: 'A' },
  { match: 'WEIGHT_S01', label: '踏板B', channel: 'B' },
  { match: 'WEIGHT_S03', label: '转向力', channel: 'TORQUE' },
  { match: 'DSJH_B006', label: '倾向角', channel: 'STEER' },
];

/** 归一化设备名：去空格、转大写、O/0 等价 */
export function normalizeDeviceName(name: string): string {
  return (name || '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '')
    .replace(/O/g, '0');
}

/** 按设备广播名查找映射；未命中返回 null（保持原名、需手动选通道） */
export function matchDeviceName(name: string): DeviceNameMapping | null {
  const normalized = normalizeDeviceName(name);
  if (!normalized) return null;
  return (
    DEVICE_NAME_MAPPINGS.find((m) => normalizeDeviceName(m.match) === normalized) ?? null
  );
}

/** 设备名展示：命中映射时显示业务名，否则保留原广播名 */
export function mappedDeviceLabel(name: string): string {
  return matchDeviceName(name)?.label ?? name;
}
