# Seawave V4.2.1 完整验收报告（A01–A13）

- **版本号**：`V4.2.1`（`package.json` & `package-lock.json` 同步为 `4.2.1`）
- **阶段一部署适配提交（Commit #1）**：`c97b86d1b3198de802f1e6fab34fbf92914475a7`
- **阶段二主体升级提交（Commit #2）**：见 Git 仓库 `main` 分支最新提交（推送后可在最终交付报告核对完整 SHA）
- **验证环境**：Linux x86_64 远程开发 VM，Node.js `v22.23.5`，Headless Google Chrome + `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`（无物理 GPU、无 Vercel 账号授权）。
- **诚实声明**：
  - **A11（真机 GPU 性能与 A/B 跑分）**：当前 VM 无独立物理 GPU，**未验证**；`releases/V4.2.1/benchmark/results/` 故意留空，绝不将 SwiftShader 数据充当真机基准。
  - **A13（Vercel 线上部署预览）**：仓库根目录部署适配、本地 `npm run build && node scripts/build-preview.mjs`、`check-preview.mjs` 及桌面/移动端/降级/离线浏览器核验已全部通过，因当前环境无 Vercel 授权，线上真实域名状态为 **已完成本地构建，尚未线上验证**。

---

## 1. A01–A13 验收总表

| 编号 | 验收项 | 状态 | 实测关键指标与证据路径 |
|---|---|---|---|
| **A01** | 构建、离线单文件与零报错加载 | **通过** | `npm run typecheck / build / build:standalone` 0 错误（`tests/build-log.txt`）；HTTP `meanLuma=156.23`、离线 `file://` `seawave_live_v4_2_1.html`（947 KB，0 外部请求，0 `/preview.html` 断链，`meanLuma=155.22`），0 控制台错误（`tests/results.json`）。 |
| **A02** | 全局泡沫单次权重 `w` 与岩礁周界覆盖 | **通过** | 18 个解析检验点最大绝对误差 `maxAbsErr = 0`，四块礁石水线周界最小权重 `minRockPerimeterWeight = 1.000000`（`tests/results.json`、`debug/foam-wetness-spray/view30_global_weight_w.png`、`view18_global_raw_history.png`）。 |
| **A03** | 礁石水密 2-Manifold、海床锚固与 3D SDF 精度 | **通过** | 新雕塑（`right_main` 斜向断层裂隙、`right_sub` 柔化顶冠与潮间带平台）在 High/Medium/Low 全档位 `boundaryEdges = 0`、`nonManifoldEdges = 0`；最小海床埋深 `≥ 0.417 m`（远超 `≥ 0.15 m`）；High SDF `480×320×32` 烘焙 `955.7 ms`、`P95 = 0.548 cells`（≤ 1.5）；`signOk = true`（`screenshots/rock-closeups/C5_rock_base_no_water.png`、`debug/contact-sdf/view36_*.png`、`view37_waterline_profile.png`、`view44_underwater_rock_hit.png`）。 |
| **A04** | 近岸碰撞方向性、指数衰减与 30/60/120 Hz 无关性 | **通过** | 静水 10 s：`calmMaxImpact = 0`、`calmMaxFoam = 0`、`calmSplashBorn = 0`；脉冲正向/反向反转热点完全翻转（`33.86 vs 3.07` → `0.00 vs 28.30`）；无扩散纯衰减 `decayRatio = 0.3687`（理论 `e^-1 = 0.3679`）；`30/60/120 Hz` 恒速斜坡（`0.50 m/s`）`filteredRise = 0.5000 / 0.5005 / 0.5005`（最大偏差 **`0.10%`** ≤ 5%）、局部泡沫积分 `169.80 / 169.45 / 169.02`（最大偏差 **`0.25%`** ≤ 10%）。 |
| **A05** | 冻结帧 `dt = 0` 诊断一致性 & View 41 泡沫诊断 | **通过** | 冻结帧连续切换 `39/40/42/43/41/0` 等 10 次调试视图，`simulationStepId` 恒定不变（`478 == 478`）、`renderFrameId` 递增 10、5 个近岸 RT 校验和 bit-for-bit 完全一致（`mismatches = []`）。View 41 五模式诊断分解（`view41_mode0_compose_rgb.png` ~ `view41_mode4_local_diff.png`）证实局部新鲜迎浪增强仅作用于岩礁接触带，远海零增益。 |
| **A06** | 统一 GPU 事件驱动飞溅同步（High FFT / Med / Low + 异步 PBO） | **通过** | `RockSplash` 移除独立 CPU 波浪估算，统一消费 `CoastalInteraction` Pass 5（`64×2`）段事件批：纯雨 `0` 出生、漫顶 `0` 出生；自然 Storm 波在 Low（`155`）、Medium（`252`）、High+FFT（`183`）均 100% 有效触发（`allBornValid = true`）；实时 3 槽异步 PBO 环（`lowAsync`）实测 `asyncReadbackActive = true`、`totalBorn = 120`、`p95LatencySteps = 2` 步（≤ 2）、`droppedEvents = 2`。 |
| **A07** | Storm 真实三角面折叠审计（≥ 201 步 + 细扫） | **通过** | High 档位 Storm 覆盖 `t = 10.0..30.0 s` 共 `201` 粗步（`dt = 0.1 s`）+ 围绕最差时刻 `t = 16.3 s` 的 `21` 细步（`dt = 0.02 s`），总计 `222` 次真实 GPU 网格全三角面（`90,388` 有效三角面）审计：`maxFoldedCount = 0`、`maxNearZeroCount = 0`、`minJtri = 0.1335`、`minP01Jtri = 0.5540`（`debug/triangle-stability/view45_storm_*.png`）。 |
| **A08** | 时间线对齐、同段 5 阶段自然波与 V4.2 vs V4.2.1 A/B | **通过** | 全部主图与 A/B 对比图均从 `t = 0` 固定步进，清单如实记录真实 `canvasSize` / PNG 像素尺寸（`1152×648` / `624×351`）。同段事件筛选在 `right_sub` 第 53 段成功捕获 **5/5 完整物理阶段**（接近 `0.2667s` → 峰值撞击 `0.4667s, impact=0.6499` → 侧向分流 `0.5333s` → 持续负 `rise=-1.2646` 退水 `2.2333s` → 零注入残留湿痕 `wetReach=0.9434 > eta=-0.0386`），附同帧 `View 39/40/42/43` 与完整曲线 `screenshots/rock-closeups/wave_event_curve.json`。6 组同时间步 V4.2 vs V4.2.1 A/B 对比图存放在 `screenshots/v42-vs-v421/`。 |
| **A09** | 10 次画质切换、平滑天气过渡与跑分状态恢复 | **通过** | 10 次 `high/medium/low` 往返切换后 `geomDelta = 0`、`texDelta = 0`；Sunny→Storm→Sunset 过渡及中断重目标正常；进入 `windy + C2 + coastFoamLifetime=4.8` 后启动跑分无论 **中途取消** 或 **正常结束** 均精确恢复 `C2` 机位与全部覆盖参数（`M2_benchmark_camera_and_override_restore = PASS`）。 |
| **A10** | 异步 GPU 计时队列 & RGBA8 多刷新率无平台衰减 | **通过** | 7 类异步 GPU 计时单元测试全通过；`?forceNoFloatRT=1` 强制 RGBA8 编码回退零报错（`meanLuma = 107.38`）；时空 IGN 随机抖动量化通过 `initD ∈ {0.2, 0.5, 0.85} × {30, 60, 120} Hz` 全 9 组衰减矩阵（`tau = 1.2 s` 处比值 `0.3685..0.3843`，继续衰减 `0.5*tau` 全部单调下降，彻底消除 8-bit 量化停滞）。 |
| **A11** | 真机独立 GPU 性能与 A/B 帧率基准 | **未验证** | 当前远程 VM 无物理 GPU，按规范禁止以 SwiftShader 充当性能跑分。真机复测流程见 `benchmark/methodology.md`，`benchmark/results/` 目录保持为空。 |
| **A12** | 干净源码包解压与端到端重建验证 | **通过** | 将 `source/seawave_v4_2_1_source.tar.gz`（220 KB）解压至 `/tmp/seawave-v421-a12` 干净目录执行 `npm ci && npm run build && node scripts/build-preview.mjs && npm run build:standalone && node scripts/test-coast.mjs --unit-only` 及 `node scripts/check-preview.mjs http://127.0.0.1:4174`，全部通过（`14` 个场景链接、`/version.json` `4.2.1`、0 漏洞）。 |
| **A13** | Vercel 持续部署适配与在线场景目录 | **部分通过（本地通过 / 线上未验证）** | 仓库根目录 `vercel.json`、`scripts/build-preview.mjs`、`scripts/check-preview.mjs`、顶栏「场景目录」入口、WebGL2 不可用降级页、手机竖/横屏适配与离线 `file://` 隐藏目录链接均已在本地 `vite preview` + Chrome 实测通过（`/preview.html` 0 控制台报错、0 404）；因 VM 无 Vercel 授权，线上真实部署 URL **尚未线上验证**（需由仓库所有者首次在 Vercel Dashboard 导入 `yzgwowcn/Seawave`）。 |

---

## 2. 关键实测数据摘录

### 2.1 高刷新率恒速斜坡（30 / 60 / 120 Hz，线性上升 `0.50 m/s`）
| 刷新率 | `filteredRise` (m/s) | 相对 60 Hz 偏差 | 局部泡沫积分 | 相对 60 Hz 偏差 |
|---|---:|---:|---:|---:|
| 30 Hz | `0.5000` | `0.10%` | `169.80` | `0.21%` |
| 60 Hz | `0.5005` | 基准 | `169.45` | 基准 |
| 120 Hz | `0.5005` | `0.00%` | `169.02` | `0.25%` |

### 2.2 RGBA8 编码回退随机抖动衰减矩阵（`tau = 1.2 s`，理论 `e^-1 = 0.3679`）
| 初始密度 `initD` | 30 Hz (`t=tau` 比值 / `1.5*tau`) | 60 Hz (`t=tau` 比值 / `1.5*tau`) | 120 Hz (`t=tau` 比值 / `1.5*tau`) | 结论 |
|---|---:|---:|---:|---|
| `0.20` | `0.3796` / `0.0482` | `0.3843` / `0.0480` | `0.3812` / `0.0463` | 零平台停滞，全部通过 |
| `0.50` | `0.3709` / `0.1129` | `0.3728` / `0.1159` | `0.3784` / `0.1161` | 零平台停滞，全部通过 |
| `0.85` | `0.3685` / `0.1912` | `0.3701` / `0.1914` | `0.3711` / `0.1951` | 零平台停滞，全部通过 |

### 2.3 事件驱动同段 5 阶段自然波实测（`right_sub` 第 53 段，`pXZ = [5.686, 2.705]`）
| 阶段 | 仿真时刻 | `eta` (m) | `rise` (m/s) | `impact` | `foamAdded` | `wetReach` (m) | 截图文件 |
|---|---:|---:|---:|---:|---:|---:|---|
| 1. 接近上升 | `0.2667 s` | `-0.2825` | `+1.7959` | `0.1637` | `0.0552` | `-0.2100` | `screenshots/rock-closeups/wave_seq_01_approach.png` |
| 2. 峰值撞击 | `0.4667 s` | `+0.0704` | `+1.9414` | `0.6499` | `0.1952` | `+0.3914` | `screenshots/rock-closeups/wave_seq_02_peak_impact.png` |
| 3. 侧向分流与泡沫扩散 | `0.5333 s` | `+0.1743` | `+1.9619` | `0.1936` | `0.0483` | `+0.4229` | `screenshots/rock-closeups/wave_seq_03_split_flow_foam.png` |
| 4. 持续负斜率退水 | `2.2333 s` | `+0.0421` | `-1.2646` | `0.2079` | `0.0811` | `+0.9438` | `screenshots/rock-closeups/wave_seq_04_recession.png` |
| 5. 零注入残留湿痕与泡沫 | `2.3000 s` | `-0.0386` | `-1.2197` | `0.0000` | `0.0000` | `+0.9434` | `screenshots/rock-closeups/wave_seq_05_lingering_wet_foam.png` |

> **说明**：受限于 CPU SwiftShader 吞吐，`C2_windy_seq` / `C2_storm_seq` / `C0_sunny_seq` / `transition_sunny_to_storm` / `parallax_C0` 录制序列采用 `low` 档位（实际渲染画布及 PNG 像素尺寸 `624×351`）与连续固定步长录制，全部真实帧率、时长与像素尺寸均在 `recordings/metadata.json` 如实登记，未做任何夸大或伪造。
