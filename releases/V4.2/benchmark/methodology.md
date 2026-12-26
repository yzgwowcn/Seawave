# Seawave V4.2 性能验证与真机跑分方法（Methodology）

## 1. 当前环境说明（诚实披露）

本次开发与自动验证环境为无物理 GPU 的远程 Linux VM（`/dev/dri` 不可用，无 `nvidia-smi`），Headless Chrome 通过 Vulkan SwiftShader 软件渲染执行 WebGL2 功能验证：

- **Renderer**: `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`
- **WebGL2 能力**: `EXT_color_buffer_float`、`EXT_color_buffer_half_float`、`EXT_disjoint_timer_query_webgl2`、`MAX_3D_TEXTURE_SIZE=2048`、`MAX_TEXTURE_IMAGE_UNITS=32`。
- **原则**：根据交付要求第 00、11、14 节，**SwiftShader 仅用于功能、着色器、回退与物理逻辑验证，绝不作为真机性能数据**。因此 `releases/V4.2/benchmark/results/` 目录故意保持为空，不填入任何虚构、样例或软件渲染跑分 JSON；A11 真机性能项标记为 **“未验证（待真机复测）”**。

---

## 2. 资源与显存增量估算（Estimated — 非驱动报告）

下表按实际纹理格式、尺寸、双缓冲与深度附件逐项核算（估算值，不包含驱动内部对齐开销）：

| 档位 | 全局泡沫 (2×RGBA16F) | 近岸 3D Rock SDF (R8 2D Atlas) | 近岸仿真 RTs (7×RGBA16F + 2×Depth) | V4.2 新增常驻 GPU 估算 | 预算上限 |
|---|---:|---:|---:|---:|---:|
| **High** | 1024² (16.00 MiB) | 480×320×32 (4.69 MiB) | 480×320 (9.38 MiB) | **14.06 MiB** | ≤ 24 MiB |
| **Medium** | 512² (4.00 MiB) | 240×160×20 (0.73 MiB) | 240×160 (2.34 MiB) | **3.08 MiB** | ≤ 12 MiB |
| **Low** | 256² (1.00 MiB) | 120×80×12 (0.11 MiB) | 120×80 (0.59 MiB) | **0.70 MiB** | ≤ 6 MiB |

- **RGBA8 回退模式**（不支持浮点 RT 时）：近岸仿真 RTs 降至 4 B/texel，High 新增估算降至 **9.96 MiB**。
- **粒子预算**：从原 `1600 / 900 / 380` 拆分出 `1200 / 675 / 285` 远海雾滴 + `400 / 225 / 95` 撞击触发岩缘飞溅，总槽位不变。

---

## 3. 真机 A/B 性能复测步骤

请在配备独立 GPU 的桌面端浏览器（建议 Chrome / Edge 最新稳定版，关闭后台高负载与省电模式）上按以下口径完成对照测试：

### 3.1 启动对比版本

```sh
# 终端 1：V4.1.1 对照基线（解压 baseline/seawave_v4_1_1_source.tar.gz 后）
npm ci && npm run build
npm run preview -- --host 127.0.0.1 --port 5173

# 终端 2：V4.2 发布版（解压 releases/V4.2/source/seawave_v4_2_source.tar.gz 后）
npm ci && npm run build
npm run preview -- --host 127.0.0.1 --port 5174
```

### 3.2 统一测试配置

1. **主基准**：浏览器窗口 `1920×1080`，系统/浏览器缩放 100%（内部 DPR = 1.0），访问 `/?quality=high&weather=sunny&fps=1`。
2. **补充基准**：`2560×1440` High，以及 `1920×1080` Medium 与 Low。
3. 按 **`B`** 键启动内置确定性跑分器（顺序固定为 `Sunny → Windy → Rainy → Storm → Sunset → Overcast`，每天气稳定 4 帧 → 预热 3 s → 采样 15 s → 排空异步 GPU 查询 ≤ 2 s）。
4. 跑分结束后点击 **“导出 JSON”**，将生成的 `seawave_v4_2_benchmark_*.json` 保存至 `releases/V4.2/benchmark/results/`。
5. 关键 `1920×1080 High` 建议连续重复 3 次取中位数。

### 3.3 指标与通道口径

- **Average FPS**: `1000 / mean(sampled frameTimeMs)`
- **1% Low FPS**: `1000 / mean(slowest 1% of sampled frameTimeMs, min 1 frame)`
- **GPU 分项（互斥时间查询，`EXT_disjoint_timer_query_webgl2` 异步单次消费队列）**：
  - `oceanGeometry`: 双级联 FFT 频谱与位移/坡度预计算
  - `coastSurface`: 近岸世界空间局部水面俯视投影（`η`、`Uin`）
  - `coastFlow`: 近岸碰撞强度 `I`、切向偏转与背浪涡流计算
  - `foamSim`: 全局 160m 广域白浪与沙滩冲刷 Ping-Pong 步进
  - `coastWetSpray`: 局部岩礁泡沫生命周期 + 岩壁干湿记忆更新
  - `skyPass`: 天空盒与体积云渲染
  - `oceanShading`: 主海面顶点位移 + 片元着色（含微法线、折射、泡沫合成）
  - `otherPasses`: 岩石、沙滩、雨滴、飞沫粒子及后处理（自动从嵌套钩子恢复统计，不丢后段）
- **查询覆盖率**：`coverageRatio = validGpu / sampled`；若 `validGpu === 0` 或扩展不可用，GPU 字段为 `null`（不补 0）。
