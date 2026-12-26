# Seawave V4.2.1 性能验证与真机跑分方法（Methodology）

## 1. 当前环境说明（诚实披露）

本次开发与自动验证环境为无物理 GPU 的远程 Linux VM（`/dev/dri` 不可用，无 `nvidia-smi`），Headless Chrome 通过 Vulkan SwiftShader 软件渲染执行 WebGL2 功能验证：

- **Renderer**: `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`
- **WebGL2 能力**: `EXT_color_buffer_float`、`EXT_color_buffer_half_float`、`EXT_disjoint_timer_query_webgl2`、`MAX_3D_TEXTURE_SIZE=2048`、`MAX_TEXTURE_IMAGE_UNITS=32`。
- **原则**：**SwiftShader 仅用于功能、着色器、回退、同步与物理逻辑验证，绝不作为真机性能数据**。因此 `releases/V4.2.1/benchmark/results/` 目录故意保持为空，不填入任何虚构、样例或软件渲染跑分 JSON；A11 真机性能项诚实标记为 **“未验证（待真机复测）”**。

---

## 2. 资源与显存增量估算（Estimated — 非驱动报告）

下表按实际纹理格式、尺寸、双缓冲与深度附件逐项核算（估算值，不包含驱动内部对齐开销）：

| 档位 | 全局泡沫 (2×RGBA16F) | 近岸 3D Rock SDF (R8 2D Atlas) | 近岸仿真 RTs (9×RGBA16F + 2×Depth + 64×2 Event RT) | V4.2.1 新增常驻 GPU 估算 | 预算上限 |
|---|---:|---:|---:|---:|---:|
| **High** | 1024² (16.00 MiB) | 480×320×32 (4.69 MiB) | 480×320 (11.72 MiB) | **16.41 MiB** | ≤ 24 MiB |
| **Medium** | 512² (4.00 MiB) | 240×160×20 (0.73 MiB) | 240×160 (2.93 MiB) | **3.66 MiB** | ≤ 12 MiB |
| **Low** | 256² (1.00 MiB) | 120×80×12 (0.11 MiB) | 120×80 (0.73 MiB) | **0.84 MiB** | ≤ 6 MiB |

- **V4.2.1 增量说明**：新增双缓冲 `risePing/risePong`（时间常数上升率滤波，支撑 30/60/120 Hz 无关性）与 `64×2` 紧凑事件摘要 RT（约 2 KiB）+ 3 槽 WebGL2 异步 PBO 环（3×2 KiB），以及 High 档位双级联上一帧 FFT 位移 RT（用于精确谱水平速度差分）。
- **RGBA8 回退模式**（`?forceNoFloatRT=1` 或不支持浮点 RT 时）：近岸仿真 RTs 降至 4 B/texel，并启用确定性时空 IGN 随机抖动量化，消除低速/高刷衰减平台停滞。
- **粒子预算**：`1200 / 675 / 285` 远海雾滴 + `400 / 225 / 95` 撞击触发岩缘飞溅（总槽位维持不变）。

---

## 3. 真机 A/B 性能复测步骤

请在配备独立 GPU 的桌面端浏览器（建议 Chrome / Edge 最新稳定版，关闭后台高负载与省电模式）上按以下口径完成 V4.2 vs V4.2.1 对照测试：

### 3.1 启动对比版本

```sh
# 终端 1：V4.2 基线（解压 releases/V4.2/source/seawave_v4_2_source.tar.gz 后）
npm ci && npm run build
npm run preview -- --host 127.0.0.1 --port 5173

# 终端 2：V4.2.1 发布版（解压 releases/V4.2.1/source/seawave_v4_2_1_source.tar.gz 后）
npm ci && npm run build && node scripts/build-preview.mjs
npm run preview -- --host 127.0.0.1 --port 5174
```

### 3.2 统一测试配置

1. **主基准**：浏览器窗口 `1920×1080`，系统/浏览器缩放 100%（内部 DPR = 1.0），访问 `/?quality=high&weather=sunny&fps=1`。
2. **补充基准**：`2560×1440` High，以及 `1920×1080` Medium 与 Low。
3. 按 **`B`** 键启动内置确定性跑分器（顺序固定为 `Sunny → Windy → Rainy → Storm → Sunset → Overcast`，每天气稳定 4 帧 → 预热 3 s → 采样 15 s → 排空异步 GPU 查询 ≤ 2 s；V4.2.1 支持取消或完成后自动恢复进入跑分前的相机预设/姿态及天气覆盖参数）。
4. 跑分结束后点击 **“导出 JSON”**，将生成的 `seawave_v4_2_1_benchmark_*.json` 保存至 `releases/V4.2.1/benchmark/results/`。
5. 关键 `1920×1080 High` 建议连续重复 3 次取中位数。
