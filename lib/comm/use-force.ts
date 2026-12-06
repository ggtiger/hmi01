'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  ForceChannel, ForceChannelState, ForceConnectionEvent, ForceDataEvent,
} from './types';
import { DEFAULT_FORCE_STATE, FORCE_CHANNEL_LABELS } from './types';
import * as ForceService from './force-service';
import { isMockForceEnabled } from './mock-force-flag';

/** 浏览器模拟模式下用 mock 事件总线，Tauri 下用真实 listen */
async function subscribe<T>(
  event: string,
  handler: (event: { payload: T }) => void
): Promise<UnlistenFn> {
  if (isMockForceEnabled()) {
    const { mockListen } = await import('./mock-force');
    return mockListen(event, handler as (e: { payload: unknown }) => void);
  }
  return listen<T>(event, handler);
}

export type ForceStates = Record<ForceChannel, ForceChannelState>;

const initialStates: ForceStates = {
  A: { ...DEFAULT_FORCE_STATE },
  B: { ...DEFAULT_FORCE_STATE },
  STEER: { ...DEFAULT_FORCE_STATE },
  SWITCH: { ...DEFAULT_FORCE_STATE },
  TORQUE: { ...DEFAULT_FORCE_STATE },
};

/**
 * 三通道 BLE 力值订阅 Hook
 * - states: 每通道连接状态 + 最新力值 + 会话最大力值
 * - actions: 扫描/连接/断开/清零/校准（统一错误处理）
 */
export function useForce() {
  const [states, setStates] = useState<ForceStates>(initialStates);
  const [error, setError] = useState<string | null>(null);
  /** 每通道诊断日志（TX/RX 帧，最近 8 条） */
  const [debugInfo, setDebugInfo] = useState<Partial<Record<ForceChannel, string[]>>>({});
  const unlistenRefs = useRef<UnlistenFn[]>([]);

  useEffect(() => {
    let mounted = true;

    const setup = async () => {
      try {
        const unlistenData = await subscribe<ForceDataEvent>('force-data', (event) => {
          if (!mounted) return;
          const { channel, data } = event.payload;
          setStates((prev) => ({
            ...prev,
            [channel]: {
              ...prev[channel],
              latest: data,
              maxN: Math.max(prev[channel].maxN, data.weightN),
            },
          }));
        });

        const unlistenConn = await subscribe<ForceConnectionEvent>('force-connection-changed', (event) => {
          if (!mounted) return;
          const { channel, state } = event.payload;
          setStates((prev) => ({ ...prev, [channel]: state }));
        });

        const unlistenDebug = await subscribe<{ channel: ForceChannel; message: string }>(
          'force-debug',
          (event) => {
            if (!mounted) return;
            const { channel, message } = event.payload;
            setDebugInfo((prev) => {
              const list = [...(prev[channel] ?? []), message];
              return { ...prev, [channel]: list.slice(-8) };
            });
          }
        );

        const unlistenAngle = await subscribe<{
          channel: ForceChannel;
          angleX: number;
          angleY: number;
        }>('steer-angle-data', (event) => {
          if (!mounted) return;
          const { channel, angleX, angleY } = event.payload;
          setStates((prev) => ({
            ...prev,
            [channel]: { ...prev[channel], latestAngle: { angleX, angleY } },
          }));
        });

        const unlistenSwitch = await subscribe<{
          channel: ForceChannel;
          state: { relay: number; immediate: boolean; on: boolean; delaySecs: number };
        }>('switch-state', (event) => {
          if (!mounted) return;
          const { channel, state } = event.payload;
          setStates((prev) => ({
            ...prev,
            [channel]: { ...prev[channel], switchState: state },
          }));
        });

        // 自动重连多次失败：前端弹提示（自动重连耗尽后不再后台重试）
        const unlistenReconnectFailed = await subscribe<{
          channel: ForceChannel;
          attempts: number;
          error: string;
        }>('force-reconnect-failed', (event) => {
          if (!mounted) return;
          const { channel, attempts, error } = event.payload;
          setError(
            `蓝牙「${FORCE_CHANNEL_LABELS[channel] ?? channel}」自动重连 ${attempts} 次失败：${error}`
          );
        });

        unlistenRefs.current = [
          unlistenData,
          unlistenConn,
          unlistenDebug,
          unlistenAngle,
          unlistenSwitch,
          unlistenReconnectFailed,
        ];

        // 获取初始全通道状态
        const all = await ForceService.forceGetState().catch(() => null);
        if (mounted && all) {
          setStates((prev) => ({
            A: all['A'] ?? prev.A,
            B: all['B'] ?? prev.B,
            STEER: all['STEER'] ?? prev.STEER,
            SWITCH: all['SWITCH'] ?? prev.SWITCH,
            TORQUE: all['TORQUE'] ?? prev.TORQUE,
          }));
        }
      } catch (e) {
        if (typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
          // 浏览器环境静默降级
        } else {
          console.error('[useForce] Setup error:', e);
        }
      }
    };

    setup();

    return () => {
      mounted = false;
      unlistenRefs.current.forEach((fn) => fn());
    };
  }, []);

  const withErrorHandling = useCallback(<T extends (...args: any[]) => Promise<any>>(fn: T) => {
    return (async (...args: Parameters<T>) => {
      try {
        setError(null);
        return await fn(...args);
      } catch (e: any) {
        const msg = typeof e === 'string' ? e : e?.message ?? String(e);
        setError(msg);
        throw new Error(msg);
      }
    }) as T;
  }, []);

  const actions = useMemo(
    () => ({
      scan: withErrorHandling(ForceService.forceScan),
      connect: withErrorHandling(ForceService.forceConnect),
      disconnect: withErrorHandling(ForceService.forceDisconnect),
      zero: withErrorHandling(ForceService.forceZero),
      calibrate: withErrorHandling(ForceService.forceCalibrate),
      resetMax: async (channel: ForceChannel) => {
        await withErrorHandling(ForceService.forceResetMax)(channel)
        // Rust reset_max 只改后端 max_n，不推送事件；重新拉取状态同步前端 maxN
        const all = await ForceService.forceGetState().catch(() => null)
        if (!all) return
        setStates((prev) => ({
          A: all['A'] ?? prev.A,
          B: all['B'] ?? prev.B,
          STEER: all['STEER'] ?? prev.STEER,
          SWITCH: all['SWITCH'] ?? prev.SWITCH,
          TORQUE: all['TORQUE'] ?? prev.TORQUE,
        }))
      },
      sendRaw: withErrorHandling(ForceService.forceSendRaw),
      rawMonitor: withErrorHandling(ForceService.forceRawMonitor),
      factoryReset: withErrorHandling(ForceService.forceFactoryReset),
      switchControl: withErrorHandling(ForceService.forceSwitchControl),
      clearError: () => setError(null),
    }),
    [withErrorHandling]
  );

  return { states, actions, error, debugInfo };
}
