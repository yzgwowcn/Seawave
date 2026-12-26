# Seawave V4.2 — 写实实时海洋与近岸礁石交互模拟

**版本**: `V4.2`（软件包版本 `4.2.0`，基于 V4.1.1 提交 `6c6e5622fa203284aaa30df11b512364a31082fc`）  
**技术栈**: Three.js 0.174.0 · TypeScript 5.8 · Vite 6 · WebGL2 · GLSL · lil-gui  
**许可证**: MIT（详见同目录 `LICENSE`）

---

## 1. 快速启动与构建

### 1.1 离线直接运行
直接双击打开 `seawave_live_v4_2.html`（零 CDN、零外链请求，完整内联 CSS/JS/GLSL，支持断网打开）。

### 1.2 从源码构建（跨平台支持 Windows / macOS / Linux）

```sh
tar -xzf source/seawave_v4_2_source.tar.gz -C seawave-v42
cd seawave-v42
npm ci
npm run typecheck
npm run build
npm run build:standalone
npm run dev -- --host 127.0.0.1 --port 5173
```

- 普通构建产物：`dist/`
- 离线单文件产物：`dist-standalone/index.html`（使用 `vite build --mode standalone`，不再依赖 POSIX 环境变量前缀，同时兼容 `VITE_STANDALONE=1`）。

---

## 2. URL 参数与快捷键

### 2.1 URL 查询参数
- `weather`: `sunny | windy | overcast | rainy | storm | sunset`
- `quality`: `auto | high | medium | low`
- `ui`: `0` 隐藏控制栏（纯净背景）
- `fps`: `1` 打开实时性能 HUD
- `debug`: `1` 打开调试面板
- `forceNoFloatRT`: `1` 强制启用 RGBA8 偏置比例编码回退路径（兼容性自检用）
- `capture`: `1` 显式确定性采集模式（禁用实时 RAF 竞争、隐藏全部 UI、绑定固定相机 `camera=C0..C5` 与种子 `seed=4201`，普通访问不进入此模式）

### 2.2 键盘快捷键
- **`1` – `6`**：平滑过渡切换六种天气（默认 12 s 多阶段滞后过渡）
- **`H`**：切换纯净背景（隐藏/显示控制 UI）
- **`D`**：开关 V4.2 调试面板（含“近岸交互”分组）
- **`F`**：开关实时性能 HUD（含 8 项异步 GPU 通道统计与近岸资源估算）
- **`B`**：启动/取消本地确定性 6 天气跑分（固定相机/分辨率/画质，支持导出 JSON）
- **`Esc`**：取消进行中的跑分并完整恢复跑分前状态

---

## 3. V4.2 新增调试视图（内部编号 0–45）

保留原有 `0–35` 号视图全部兼容（面板菜单从 `01` 开始编号），追加 `36–45`：

| 内部值 | 面板项 | 用途与观察点 |
|---:|---|---|
| `36` | `37. Rock Slice & Zero Contour` | 真实网格烘焙 3D SDF 水平切片（高度可调 `coastSliceHeight`）、内外符号与白色零等值线 |
| `37` | `38. Real Waterline & Base` | 真实世界空间水线 `η`、岩体与海床交界剖面 |
| `38` | `39. Local Coastal Velocity` | 绕流偏转速度场、方向箭头与背浪涡旋 |
| `39` | `40. Collision Injection` | `R=vIn`、`G=rise`、`B=I` 碰撞触发强度（强撞击白高亮） |
| `40` | `41. Local Rock Foam History` | 局部岩礁泡沫 `R/G/B/A` 分通道历史查看 |
| `41` | `42. Foam Composition` | `R=全局历史×w`、`G=即时解析源`、`B=局部岩礁泡沫` 及 `w=0.5` 等值线 |
| `42` | `43. Rock Wetness Memory` | 实时水线、最高冲刷记忆线、干燥湿度与独立雨湿分离 |
| `43` | `44. Particle Events` | 撞击触发飞溅粒子出生/年龄色阶与触发段高亮 |
| `44` | `45. Underwater Rock Hit` | 折射射线命中水下岩基、透射路径长度与方向接触阴影 |
| `45` | `46. Actual Triangle Area Ratio` | 真实三角形有向面积比 `Jtri`（品红=`Jtri≤0` 翻折，红=`<0.05` 近退化） |

---

## 4. 画质档位与硬件回退

| 项目 | High | Medium | Low |
|---|---:|---:|---:|
| 全局泡沫 | 1024² | 512² | 256² |
| 近岸仿真网格 / SDF | 480×320×32 (5 cm) | 240×160×20 (10 cm) | 120×80×12 (20 cm) |
| 岩缘撞击飞溅 / 远海雾滴 | 400 / 1200 | 225 / 675 | 95 / 285 |
| 水下岩基折射步数 | 6 步 + 2 次二分细化 | 3 步 + 2 次二分细化 | 岩基轮廓近似 |
| 岩石总三角面数（4 块闭合流形） | 21,888 | 10,816 | 5,184 |
| V4.2 新增常驻显存估算 | ~14.1 MiB | ~3.1 MiB | ~0.7 MiB |

- **无浮点 RT 硬件回退**：自动检测 `EXT_color_buffer_float` / `EXT_color_buffer_half_float`，缺失时自动切换为显式偏置比例 RGBA8 编码（高度 `[-3,+3]m`、速度 `[-6,+6]m/s`、湿线 `[-1.5,+2.5]m`），并带低精度衰减防卡死保护，同时在 HUD 中明示回退原因。
- **WebGL 上下文恢复**：自动监听 `webglcontextlost`/`webglcontextrestored` 并安全重置历史缓冲。

---

## 5. 自动化测试与复测命令

```sh
# 完整自动验收（单元测试 + 无头 Chrome 真 WebGL2 集成测试）
npm run test:coast

# 仅运行 Node 数值与队列单元测试（无需浏览器）
node scripts/test-coast.mjs --unit-only

# 确定性固定步长采集序列（示例：大风、右侧礁石 C2、30fps、20秒）
npm run capture:coast -- --seed 4201 --weather windy --camera C2 --fps 30 --seconds 20
```

真机独立 GPU 性能跑分口径详见 `benchmark/methodology.md`，A01–A12 逐项验收结论详见 `ACCEPTANCE.md`。
