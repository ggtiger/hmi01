/**
 * 浏览器模式 BLE 模拟器（开发调试用）
 *
 * 在 Tauri 之外复刻三/五通道蓝牙模块的运行行为：
 * - 扫描返回固定的模拟设备列表
 * - 连接后按 10Hz 推送力值 / 倾角数据，并推送连接状态变化
 * - 清零、砝码标定、最大力值重置、二路开关控制、恢复出厂均可响应
 * - 事件名与 Rust 侧一致：force-data / force-connection-changed / force-debug /
 *   steer-angle-data / switch-state
 *
 * 仅当 isMockForceEnabled() 为真时由 force-service / use-force 动态加载。
 */
import type {
  AngleData,
  ForceChannel,
  ForceChannelState,
  ForceData,
  ForceDeviceInfo,
  SwitchState,
} from './types';

const CHANNELS: ForceChannel[] = ['A', 'B', 'STEER', 'SWITCH', 'TORQUE'];

interface MockDevice extends ForceDeviceInfo {
  channel: ForceChannel;
}

const DEVICES: MockDevice[] = [
  { channel: 'A', id: 'mock-dsx-weight-a', name: 'WEIGHT_S02', address: 'C0:FF:EE:00:00:A1', rssi: -48 },
  { channel: 'B', id: 'mock-dsx-weight-b', name: 'WEIGHT_S01', address: 'C0:FF:EE:00:00:B2', rssi: -55 },
  { channel: 'STEER', id: 'mock-dsx-angle-01', name: 'DSJH_B006', address: 'C0:FF:EE:00:00:C3', rssi: -61 },
  { channel: 'SWITCH', id: 'mock-dsx-switch-01', name: 'DSX_switch_01', address: 'C0:FF:EE:00:00:D4', rssi: -67 },
  { channel: 'TORQUE', id: 'mock-dsx-torque-01', name: 'WEIGHT_S03', address: 'C0:FF:EE:00:00:E5', rssi: -58 },
];

function emptyState(): ForceChannelState {
  return {
    isConnected: false,
    deviceName: '',
    deviceAddress: '',
    latest: null,
    maxN: 0,
    latestAngle: null,
    switchState: null,
    reconnecting: false,
    reconnectAttempts: 0,
    reconnectError: null,
  };
}

interface ChannelRuntime {
  state: ForceChannelState;
  timer: ReturnType<typeof setInterval> | null;
  t0: number;
  /** 清零时的原始力值基准（N） */
  zeroN: number;
  /** 标定系数（显示值 = (原始 - 零点) × scale） */
  scale: number;
  /** 最近一次原始力值（N），供标定计算 */
  lastRawN: number;
  rawMonitor: boolean;
  switchOn: Record<1 | 2, boolean>;
  switchTimer: ReturnType<typeof setTimeout> | null;
  seq: number;
}

const runtimes: Record<ForceChannel, ChannelRuntime> = CHANNELS.reduce(
  (acc, ch) => {
    acc[ch] = {
      state: emptyState(),
      timer: null,
      t0: 0,
      zeroN: 0,
      scale: 1,
      lastRawN: 0,
      rawMonitor: false,
      switchOn: { 1: false, 2: false },
      switchTimer: null,
      seq: 0,
    };
    return acc;
  },
  {} as Record<ForceChannel, ChannelRuntime>
);

// ============ 事件总线 ============

type Listener = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<Listener>>();

function emit(event: string, payload: unknown) {
  const set = listeners.get(event);
  if (!set) return;
  for (const fn of set) {
    try {
      fn({ payload });
    } catch {
      /* 订阅方异常不影响模拟器 */
    }
  }
}

function debug(channel: ForceChannel, message: string) {
  emit('force-debug', { channel, message });
}

/** 与 @tauri-apps/api/event 的 listen 同形态，返回取消订阅函数 */
export async function mockListen(
  event: string,
  handler: Listener
): Promise<() => void> {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(handler);
  return () => {
    listeners.get(event)?.delete(handler);
  };
}

// ============ 数据生成 ============

function noise(seq: number): number {
  // 确定性的细小抖动，避免依赖 Math.random 让曲线不可复现
  return Math.sin(seq * 12.9898) * 0.03;
}

function makeForceData(ch: ForceChannel, rt: ChannelRuntime, t: number): ForceData {
  const isTorque = ch === 'TORQUE';
  const base = isTorque ? 1.6 : 4.0;
  const amp = isTorque ? 1.4 : 2.2;
  const rawN = base + amp * Math.sin(t * 1.1) + 0.15 * Math.sin(t * 7.3) + noise(rt.seq);
  rt.lastRawN = rawN;
  const weightN = Math.max(-0.05, (rawN - rt.zeroN) * rt.scale);
  const weightG = (weightN / 9.80665) * 1000;
  const weightRaw = Math.round((weightN / 9.80665) * 1_000_000);
  return {
    weightRaw,
    weightG,
    weightN,
    adCode: Math.round((weightN * 4096) / 50),
    status: 0,
    timestamp: rt.seq++ & 0xffff,
  };
}

function tick(ch: ForceChannel) {
  const rt = runtimes[ch];
  if (!rt.state.isConnected) return;
  const t = (Date.now() - rt.t0) / 1000;

  if (ch === 'STEER') {
    const angleX = 2.5 * Math.sin(t * 0.7) + 0.05 * Math.sin(t * 11);
    const angleY = 1.2 * Math.sin(t * 0.5 + 1.1);
    const angle: AngleData = { angleX, angleY };
    rt.state.latestAngle = angle;
    emit('steer-angle-data', { channel: ch, angleX, angleY });
    return;
  }

  if (ch === 'SWITCH') {
    if (rt.seq++ % 20 === 0) {
      emit('switch-state', {
        channel: ch,
        state: { relay: 1, immediate: true, on: rt.switchOn[1], delaySecs: 0 } as SwitchState,
      });
    }
    return;
  }

  const data = makeForceData(ch, rt, t);
  rt.state.latest = data;
  rt.state.maxN = Math.max(rt.state.maxN, data.weightN);
  emit('force-data', { channel: ch, data });
}

function pushConnection(ch: ForceChannel) {
  emit('force-connection-changed', { channel: ch, state: snapshot(runtimes[ch].state) });
}

function snapshot(state: ForceChannelState): ForceChannelState {
  return {
    ...state,
    latest: state.latest ? { ...state.latest } : null,
    latestAngle: state.latestAngle ? { ...state.latestAngle } : null,
    switchState: state.switchState ? { ...state.switchState } : null,
  };
}

// ============ 命令实现 ============

function findDevice(deviceId: string, channel: ForceChannel): MockDevice | undefined {
  return DEVICES.find((d) => d.id === deviceId) ?? DEVICES.find((d) => d.channel === channel);
}

async function scan(): Promise<ForceDeviceInfo[]> {
  await new Promise((r) => setTimeout(r, 400));
  return DEVICES.map(({ channel, ...d }) => d);
}

async function connect(channel: ForceChannel, deviceId: string): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  if (rt.state.isConnected) await disconnect(channel);

  const dev = findDevice(deviceId, channel);
  rt.state = {
    ...emptyState(),
    isConnected: true,
    deviceName: dev?.name ?? 'BLE 模拟模块',
    deviceAddress: dev?.address ?? '00:00:00:00:00:00',
  };
  rt.t0 = Date.now();
  rt.zeroN = 0;
  rt.scale = 1;
  rt.seq = 0;

  pushConnection(channel);
  debug(channel, `RX ← 模拟器：${rt.state.deviceName} 已连接（${rt.state.deviceAddress}）`);
  if (channel === 'SWITCH') {
    emit('switch-state', {
      channel,
      state: { relay: 1, immediate: true, on: rt.switchOn[1], delaySecs: 0 } as SwitchState,
    });
  }
  rt.timer = setInterval(() => tick(channel), 100);
}

async function disconnect(channel: ForceChannel): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) return;
  if (rt.timer) {
    clearInterval(rt.timer);
    rt.timer = null;
  }
  if (rt.switchTimer) {
    clearTimeout(rt.switchTimer);
    rt.switchTimer = null;
  }
  rt.state = emptyState();
  pushConnection(channel);
  debug(channel, 'RX ← 模拟器：连接已断开');
}

async function zero(channel: ForceChannel): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  if (!rt.state.isConnected) throw new Error(`通道 ${channel} 未连接`);
  rt.zeroN = rt.lastRawN;
  const addr = channel === 'B' ? '02' : channel === 'TORQUE' ? '03' : '01';
  const xor = channel === 'B' ? 'A7' : channel === 'TORQUE' ? 'A6' : 'A4';
  debug(channel, `TX → AA 01 ${addr} 08 ${xor} 01 07 00（零点校准，模拟）`);
  debug(channel, `RX ← 清零完成，基准 ${rt.zeroN.toFixed(3)} N`);
}

async function calibrate(channel: ForceChannel, weight: number): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  if (!rt.state.isConnected) throw new Error(`通道 ${channel} 未连接`);
  const current = (rt.lastRawN - rt.zeroN) * rt.scale;
  if (Math.abs(current) < 0.05) throw new Error('当前读数接近 0，无法标定');
  rt.scale = weight / current;
  debug(channel, `RX ← 标定完成：标准 ${weight} N / 当前 ${current.toFixed(2)} N，系数 ${rt.scale.toFixed(4)}`);
  pushConnection(channel);
}

async function resetMax(channel: ForceChannel): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  rt.state.maxN = 0;
  pushConnection(channel);
  debug(channel, 'RX ← 会话最大力值已重置');
}

async function sendRaw(channel: ForceChannel, hex: string): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  if (!rt.state.isConnected) throw new Error(`通道 ${channel} 未连接`);
  const bytes = hex.split(/[\s:]+/).filter(Boolean);
  debug(channel, `TX(手动) → ${hex}（${bytes.length} 字节，模拟）`);
  if (channel === 'SWITCH' && bytes[0]?.toUpperCase() === 'EE') {
    const relay = (bytes[2]?.toUpperCase() === 'E2' ? 2 : 1) as 1 | 2;
    const on = bytes[3]?.toUpperCase() === 'FF' || bytes[3] === '01';
    rt.switchOn[relay] = on;
    emit('switch-state', {
      channel,
      state: { relay, immediate: true, on, delaySecs: 0 } as SwitchState,
    });
  }
}

async function rawMonitor(channel: ForceChannel, on: boolean): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  rt.rawMonitor = on;
  if (on) {
    debug(channel, 'RX ← 07 01 10 2C（原始监视已开启，模拟帧）');
  } else {
    debug(channel, 'RX ← 原始监视已关闭');
  }
}

async function switchControl(
  relay: 1 | 2,
  action: 'on' | 'off' | 'momentary' | 'query' | 'delay_on' | 'delay_off',
  seconds?: number | null
): Promise<void> {
  const rt = runtimes.SWITCH;
  if (!rt.state.isConnected) throw new Error('SWITCH 通道未连接');

  if (action === 'query') {
    debug('SWITCH', 'TX → EE 01 E0（查询开关状态，模拟）');
    emit('switch-state', {
      channel: 'SWITCH',
      state: { relay, immediate: true, on: rt.switchOn[relay], delaySecs: 0 } as SwitchState,
    });
    return;
  }

  if (action === 'momentary') {
    rt.switchOn[relay] = true;
    emit('switch-state', {
      channel: 'SWITCH',
      state: { relay, immediate: true, on: true, delaySecs: 0 } as SwitchState,
    });
    debug('SWITCH', `TX → EE 03 E1 0${relay} FF（点动，模拟 2s）`);
    if (rt.switchTimer) clearTimeout(rt.switchTimer);
    rt.switchTimer = setTimeout(() => {
      rt.switchOn[relay] = false;
      emit('switch-state', {
        channel: 'SWITCH',
        state: { relay, immediate: true, on: false, delaySecs: 0 } as SwitchState,
      });
    }, 2000);
    return;
  }

  const on = action === 'on' || action === 'delay_on';
  rt.switchOn[relay] = on;
  emit('switch-state', {
    channel: 'SWITCH',
    state: { relay, immediate: action === 'on' || action === 'off', on, delaySecs: seconds ?? 0 } as SwitchState,
  });
  debug('SWITCH', `TX → EE 03 E1 0${relay} ${on ? 'FF' : '00'}（第${relay}路${on ? '开' : '关'}，模拟）`);
}

async function factoryReset(channel: ForceChannel): Promise<void> {
  const rt = runtimes[channel];
  if (!rt) throw new Error(`未知通道: ${channel}`);
  rt.zeroN = 0;
  rt.scale = 1;
  rt.state.maxN = 0;
  if (channel === 'SWITCH') {
    rt.switchOn = { 1: false, 2: false };
    emit('switch-state', {
      channel,
      state: { relay: 1, immediate: true, on: false, delaySecs: 0 } as SwitchState,
    });
  }
  pushConnection(channel);
  debug(channel, 'RX ← 已恢复出厂设置（模拟）');
}

function getState(): Record<string, ForceChannelState> {
  return CHANNELS.reduce(
    (acc, ch) => {
      acc[ch] = snapshot(runtimes[ch].state);
      return acc;
    },
    {} as Record<string, ForceChannelState>
  );
}

// ============ invoke 路由 ============

/** 复刻 Rust 侧 force_* 命令的返回约定 */
export async function mockForceInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const a = args ?? {};
  switch (command) {
    case 'force_scan':
      return (await scan()) as unknown as T;
    case 'force_connect':
      await connect(String(a.channel) as ForceChannel, String(a.deviceId));
      return undefined as T;
    case 'force_disconnect':
      await disconnect(String(a.channel) as ForceChannel);
      return undefined as T;
    case 'force_zero':
      await zero(String(a.channel) as ForceChannel);
      return undefined as T;
    case 'force_calibrate':
      await calibrate(String(a.channel) as ForceChannel, Number(a.weight));
      return undefined as T;
    case 'force_reset_max':
      await resetMax(String(a.channel) as ForceChannel);
      return undefined as T;
    case 'force_get_state':
      return getState() as unknown as T;
    case 'force_send_raw':
      await sendRaw(String(a.channel) as ForceChannel, String(a.hex));
      return undefined as T;
    case 'force_raw_monitor':
      await rawMonitor(String(a.channel) as ForceChannel, Boolean(a.on));
      return undefined as T;
    case 'force_switch_control':
      await switchControl(
        Number(a.relay) === 2 ? 2 : 1,
        String(a.action) as 'on' | 'off' | 'momentary' | 'query' | 'delay_on' | 'delay_off',
        a.seconds == null ? null : Number(a.seconds)
      );
      return undefined as T;
    case 'force_factory_reset':
      await factoryReset(String(a.channel) as ForceChannel);
      return undefined as T;
    default:
      throw new Error(`[mock-ble] 未实现的命令: ${command}`);
  }
}
