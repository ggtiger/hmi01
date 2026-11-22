use serde::{Deserialize, Serialize};
use std::fmt;

// ============ 帧常量 ============

const FRAME_HEADER: u8 = 0xAA;
const METHOD_WEIGHT_DATA: u8 = 0x22;
const METHOD_ZERO_CAL: u8 = 0x07;
#[allow(dead_code)]
const METHOD_ZERO_RESPONSE: u8 = 0x08;
const METHOD_WEIGHT_CAL: u8 = 0x09;

// ============ ScaleFrame ============

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaleFrame {
    pub method: u8,
    pub module_id: u8,
    pub ad_code: i32,
    /// 设备回传的重量原始值，单位 **mg**
    ///（实测：空载 ≈ -1 mg，按压后 ≈ 981270 mg ≈ 9.62 N，符合 SSTS 协议定义）
    pub weight_raw: i64,
    pub status: u8,
    pub timestamp: u16,
}

// ============ ScaleData ============

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaleData {
    /// 设备回传的重量原始值（单位 mg）
    pub weight_raw: i64,
    /// 克数（mg / 1000）
    pub weight_g: f64,
    /// 力值（N）= mg / 1e6 × 9.80665
    pub weight_n: f64,
    pub ad_code: i32,
    pub status: u8,
    pub timestamp: u16,
}

impl From<ScaleFrame> for ScaleData {
    fn from(frame: ScaleFrame) -> Self {
        // 设备重量字段单位 mg（SSTS 协议定义，实测符合）
        let weight_g = frame.weight_raw as f64 / 1000.0;
        let weight_n = (frame.weight_raw as f64 / 1_000_000.0) * 9.80665;
        Self {
            weight_raw: frame.weight_raw,
            weight_g,
            weight_n,
            ad_code: frame.ad_code,
            status: frame.status,
            timestamp: frame.timestamp,
        }
    }
}

// ============ ScaleError ============

#[derive(Debug)]
pub enum ScaleError {
    InvalidHeader,
    InsufficientData,
    ChecksumError,
    UnknownMethod(u8),
}

impl fmt::Display for ScaleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ScaleError::InvalidHeader => write!(f, "无效帧头（期望 0xAA）"),
            ScaleError::InsufficientData => write!(f, "数据长度不足"),
            ScaleError::ChecksumError => write!(f, "XOR 校验失败"),
            ScaleError::UnknownMethod(m) => write!(f, "未知方法号: 0x{:02X}", m),
        }
    }
}

// ============ 公共函数 ============

/// 计算帧 XOR 校验：对除校验字节本身之外的所有字节进行异或
fn calculate_xor(data: &[u8]) -> u8 {
    // 校验字节位于索引 4（第 5 个字节）
    let mut xor: u8 = 0;
    for (i, &b) in data.iter().enumerate() {
        if i == 4 {
            continue; // 跳过校验字节本身
        }
        xor ^= b;
    }
    xor
}

/// 解析称重模块上报帧
///
/// 帧格式（23 字节）：
/// AA 03 01 [总长度] [XOR] [参数长度] [方法号] [模块ID]
/// [AD内码4B] [重量8B] [状态1B] [时间戳2B]
pub fn parse_scale_frame(data: &[u8]) -> Result<ScaleFrame, ScaleError> {
    if data.len() < 8 {
        return Err(ScaleError::InsufficientData);
    }

    // 检查帧头
    if data[0] != FRAME_HEADER {
        return Err(ScaleError::InvalidHeader);
    }

    // 总长度字段
    let total_len = data[3] as usize;
    if data.len() < total_len {
        return Err(ScaleError::InsufficientData);
    }

    // XOR 校验
    let expected_xor = data[4];
    let calculated_xor = calculate_xor(&data[..total_len]);
    if expected_xor != calculated_xor {
        return Err(ScaleError::ChecksumError);
    }

    // 方法号
    let method = data[6];
    if method != METHOD_WEIGHT_DATA {
        return Err(ScaleError::UnknownMethod(method));
    }

    // 确保数据足够解析完整的重量数据帧
    if data.len() < 23 {
        return Err(ScaleError::InsufficientData);
    }

    let module_id = data[7];

    // AD 内码：4 字节大端序（索引 8..12）
    let ad_code = i32::from_be_bytes([data[8], data[9], data[10], data[11]]);

    // 重量数据：8 字节大端序（索引 12..20），单位 N（本平台 WEIGHT_SO3 实测）
    let weight_raw = i64::from_be_bytes([
        data[12], data[13], data[14], data[15],
        data[16], data[17], data[18], data[19],
    ]);

    // 状态：1 字节（索引 20）
    let status = data[20];

    // 时间戳：2 字节（索引 21..23）
    let timestamp = u16::from_be_bytes([data[21], data[22]]);

    Ok(ScaleFrame {
        method,
        module_id,
        ad_code,
        weight_raw,
        status,
        timestamp,
    })
}

/// 从通知缓冲中解析一帧力值帧（处理 BLE 透传的**分帧/粘包**）。
///
/// WCH/nRF52 透传模块在 MTU=23 时单次通知只有 20 字节，而力值帧是 23 字节，
/// 必然被拆成 20+3；也可能一次通知带多帧。这里用与 STEER 相同的流式策略：
///
/// 返回：
/// - `Ok(None)`：缓冲不足一帧（等待续传）
/// - `Ok(Some(frame, consumed))`：解析成功，consumed 含帧头前的噪声字节
/// - `Err((dropped, msg))`：该段无法成帧，调用方应丢弃 `dropped` 字节后重试
pub fn parse_scale_stream(buf: &[u8]) -> Result<Option<(ScaleFrame, usize)>, (usize, String)> {
    // 帧头前可能有噪声（如模块配置应答），先定位 0xAA
    let start = match buf.iter().position(|&b| b == FRAME_HEADER) {
        Some(i) => i,
        None => return Err((buf.len(), "未找到 0xAA 帧头".to_string())),
    };
    let f = &buf[start..];

    // 需要至少 4 字节才能读到总长度字段
    if f.len() < 4 {
        if start > 0 {
            return Err((start, "丢弃帧头前噪声".to_string()));
        }
        return Ok(None);
    }

    let total_len = f[3] as usize;
    // 力值帧长度合理范围：8（校准命令最小）~ 64（防异常长度拖死缓冲）
    if !(8..=64).contains(&total_len) {
        return Err((start + 1, format!("非法帧长度: {}", total_len)));
    }
    if f.len() < total_len {
        // 不足一帧：帧头前若有噪声先丢弃，避免噪声一直卡在缓冲头部
        if start > 0 {
            return Err((start, "丢弃帧头前噪声".to_string()));
        }
        return Ok(None);
    }

    match parse_scale_frame(&f[..total_len]) {
        Ok(frame) => Ok(Some((frame, start + total_len))),
        Err(e) => Err((start + 1, e.to_string())),
    }
}

/// 力值模块编号地址（帧内 `AA 01 <编号> ...` 的第 3 字节）
///
/// 现场配置：踏板 A = 01、踏板 B = 02、转向力(TORQUE) = 03。
/// 板载力值模块与转向力模块协议一致，仅编号不同。
pub fn channel_address(channel: &str) -> u8 {
    match channel.to_uppercase().as_str() {
        "B" => 0x02,
        "TORQUE" => 0x03,
        _ => 0x01,
    }
}

/// 构建零点校准命令
///
/// 发送帧: AA 01 <模块编号> 08 [XOR] 01 07 00
/// 例：转向力(03) → `AA 01 03 08 A6 01 07 00`；踏板 A(01) → `AA 01 01 08 A4 01 07 00`
pub fn build_zero_command(module_addr: u8) -> Vec<u8> {
    let mut cmd = vec![
        FRAME_HEADER, // 帧头
        0x01,         // 源地址（上位机）
        module_addr,  // 目的地址（模块编号）
        0x08,         // 总长度
        0x00,         // XOR 校验（占位）
        0x01,         // 参数长度
        METHOD_ZERO_CAL, // 方法号 0x07
        0x00,         // 参数
    ];
    cmd[4] = calculate_xor(&cmd);
    cmd
}

/// 构建砝码标定命令
///
/// 帧格式: AA 01 <模块编号> 0C [XOR] 05 09 00 00 00 [重量4字节大端]
pub fn build_calibrate_command(module_addr: u8, weight_g: u32) -> Vec<u8> {
    let weight_bytes = weight_g.to_be_bytes();
    let mut cmd = vec![
        FRAME_HEADER,     // 帧头
        0x01,             // 源地址（上位机）
        module_addr,      // 目的地址（模块编号）
        0x0C,             // 总长度 12
        0x00,             // XOR 校验（占位）
        0x05,             // 参数长度
        METHOD_WEIGHT_CAL, // 方法号 0x09
        0x00,             // 模块ID
        0x00,
        0x00,
        weight_bytes[2],  // 重量高字节（单位g，取低2字节）
        weight_bytes[3],  // 重量低字节
    ];
    cmd[4] = calculate_xor(&cmd);
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_zero_command() {
        let cmd = build_zero_command(0x03);
        assert_eq!(cmd[0], FRAME_HEADER);
        assert_eq!(cmd[2], 0x03);
        assert_eq!(cmd[6], METHOD_ZERO_CAL);
        assert_eq!(cmd.len(), 8);
        // 转向力编号 03 的文档向量
        assert_eq!(cmd, vec![0xAA, 0x01, 0x03, 0x08, 0xA6, 0x01, 0x07, 0x00]);
        // 验证 XOR 校验正确
        assert_eq!(cmd[4], calculate_xor(&cmd));
    }

    /// 通道编号：踏板 A=01、踏板 B=02、转向力=03
    #[test]
    fn test_channel_address() {
        assert_eq!(channel_address("A"), 0x01);
        assert_eq!(channel_address("B"), 0x02);
        assert_eq!(channel_address("TORQUE"), 0x03);
        assert_eq!(channel_address("torque"), 0x03);
        // 踏板 A/B 清零帧地址字节不同、XOR 同步
        let a = build_zero_command(channel_address("A"));
        let b = build_zero_command(channel_address("B"));
        assert_eq!(&a[..4], &[0xAA, 0x01, 0x01, 0x08]);
        assert_eq!(&b[..4], &[0xAA, 0x01, 0x02, 0x08]);
        assert_eq!(a[4], calculate_xor(&a));
        assert_eq!(b[4], calculate_xor(&b));
    }

    #[test]
    fn test_build_calibrate_command_500g() {
        let cmd = build_calibrate_command(0x03, 500);
        assert_eq!(cmd[0], FRAME_HEADER);
        assert_eq!(cmd[6], METHOD_WEIGHT_CAL);
        assert_eq!(cmd.len(), 12);
        // 500 = 0x01F4
        assert_eq!(cmd[10], 0x01);
        assert_eq!(cmd[11], 0xF4);
        assert_eq!(cmd[4], calculate_xor(&cmd));
    }

    /// 设备重量字段单位 mg：500 g = 500000 mg ≈ 4.903325 N
    #[test]
    fn test_scale_data_conversion() {
        let frame = ScaleFrame {
            method: METHOD_WEIGHT_DATA,
            module_id: 0x01,
            ad_code: 100000,
            weight_raw: 500_000,
            status: 0x01,
            timestamp: 1000,
        };
        let data: ScaleData = frame.into();
        assert_eq!(data.weight_raw, 500_000);
        assert!((data.weight_g - 500.0).abs() < f64::EPSILON);
        assert!((data.weight_n - 4.903325).abs() < 0.0001);
    }

    /// 实测场景：按压后回传 981270 mg = 981.27 g ≈ 9.62 N
    #[test]
    fn test_measured_press_weight() {
        let frame = ScaleFrame {
            method: METHOD_WEIGHT_DATA,
            module_id: 0x01,
            ad_code: -493,
            weight_raw: 981_270,
            status: 0x01,
            timestamp: 1000,
        };
        let data: ScaleData = frame.into();
        assert!((data.weight_g - 981.27).abs() < 0.01);
        assert!((data.weight_n - 9.6228).abs() < 0.001);
    }

    // ============ 流式解析（BLE 分帧/粘包） ============

    /// 构造一帧合法的 23 字节力值上报帧
    fn make_frame(weight_raw: i64) -> Vec<u8> {
        let mut frame = vec![0u8; 23];
        frame[0] = FRAME_HEADER;
        frame[1] = 0x03;
        frame[2] = 0x01;
        frame[3] = 23; // 总长度
        frame[5] = 0x0D; // 参数长度（解析不校验）
        frame[6] = METHOD_WEIGHT_DATA;
        frame[7] = 0x01; // 模块 ID
        frame[8..12].copy_from_slice(&(-493i32).to_be_bytes());
        frame[12..20].copy_from_slice(&weight_raw.to_be_bytes());
        frame[20] = 0x01; // 状态
        frame[21..23].copy_from_slice(&1000u16.to_be_bytes());
        let xor = calculate_xor(&frame);
        frame[4] = xor;
        frame
    }

    /// 整帧一次到达
    #[test]
    fn test_scale_stream_full_frame() {
        let frame = make_frame(981_270);
        let (parsed, consumed) = parse_scale_stream(&frame).unwrap().expect("should parse");
        assert_eq!(consumed, 23);
        assert_eq!(parsed.weight_raw, 981_270);
    }

    /// 关键回归：MTU=23 时 23 字节帧被拆成 20+3，必须能重组
    #[test]
    fn test_scale_stream_fragmented_20_3() {
        let frame = make_frame(981_270);
        let (first, rest) = frame.split_at(20);
        // 第一包不足一帧 → 等待续传
        assert!(parse_scale_stream(first).unwrap().is_none());
        let mut buf = first.to_vec();
        buf.extend_from_slice(rest);
        let (parsed, consumed) = parse_scale_stream(&buf).unwrap().expect("should parse after reassembly");
        assert_eq!(consumed, 23);
        assert_eq!(parsed.weight_raw, 981_270);
    }

    /// 一次通知粘两帧：第一帧解析后剩余缓冲仍可继续解析第二帧
    #[test]
    fn test_scale_stream_two_frames() {
        let mut buf = make_frame(1000);
        buf.extend_from_slice(&make_frame(2000));
        let (first, consumed) = parse_scale_stream(&buf).unwrap().expect("first");
        assert_eq!(consumed, 23);
        assert_eq!(first.weight_raw, 1000);
        let (second, consumed2) = parse_scale_stream(&buf[consumed..]).unwrap().expect("second");
        assert_eq!(consumed2, 23);
        assert_eq!(second.weight_raw, 2000);
    }

    /// 帧头前夹带噪声（模块配置帧/串口杂散字节）
    #[test]
    fn test_scale_stream_prefix_noise() {
        let mut buf = vec![0x88, 0x07, 0x00, 0xFF, 0x12];
        buf.extend_from_slice(&make_frame(500_000));
        let (parsed, consumed) = parse_scale_stream(&buf).unwrap().expect("should parse");
        assert_eq!(consumed, buf.len());
        assert_eq!(parsed.weight_raw, 500_000);
    }

    /// XOR 错误的帧丢弃后不阻塞后续正常帧
    #[test]
    fn test_scale_stream_bad_xor() {
        let mut bad = make_frame(1000);
        bad[4] ^= 0xFF;
        let mut buf = bad;
        buf.extend_from_slice(&make_frame(2000));
        let mut offset = 0;
        let mut parsed_weight = None;
        loop {
            match parse_scale_stream(&buf[offset..]) {
                Ok(Some((f, consumed))) => {
                    parsed_weight = Some(f.weight_raw);
                    offset += consumed;
                    break;
                }
                Ok(None) => break,
                Err((dropped, _)) => {
                    assert!(dropped >= 1);
                    offset += dropped;
                }
            }
        }
        assert_eq!(parsed_weight, Some(2000));
    }
}
