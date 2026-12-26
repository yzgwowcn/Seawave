# Seawave V4.2.1 变更日志（CHANGELOG）

## [4.2.1] — 2026-12-26

### 阶段一：Vercel 持续部署适配与在线场景目录（Commit #1: `c97b86d1b3198de802f1e6fab34fbf92914475a7`）
- 合入仓库根目录 Vercel 静态部署配置 `vercel.json`（`installCommand: npm ci`、`buildCommand: npm run build && node scripts/build-preview.mjs`、`outputDirectory: dist`，严禁云端设置 `VITE_STANDALONE=1`）。
- 新增 `scripts/build-preview.mjs`（构建后自动生成 `/preview.html` 14 入口场景目录页与 `/version.json`，内联 SVG favicon 实现零 404）与 `scripts/check-preview.mjs`（构建与部署地址自动化校验脚本）。
- 顶栏控制条新增移动端与桌面端均可直接点击的「场景目录」链接（仅在非 `file://`、非 `?ui=0`、非 `?capture=1` 模式下展示，保证离线单文件零断链）。
- 新增 WebGL2 不可用降级界面（提供「重试」「低画质重试」「场景目录」按钮）与手机竖屏/横屏紧凑自适应布局。
- 仓库根 `README.md` 顶部补充「在线体验与场景预览」相对路径表与 Vercel 首次连接指南，`.gitignore` 增加 `.vercel/`。

### 阶段二：核心同步修复、时间一致性、视觉打磨与对齐动态验收（Commit #2）
- **统一 GPU 撞击事件同步（Section 3.1）**：
  - `CoastalInteraction` 新增 Pass 5（`64×2` 紧凑 GPU 段事件摘要 RT），按 64 个岩礁轮廓段采样真实 GPU `eta / rise / impact / foamAdded / uFlowX / uFlowZ / wetReach / validWater`；在线运行采用 3 槽 WebGL2 非阻塞异步 PBO 环（`gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED` + `gl.flush()`，实测 `p95LatencySteps = 2` 步、零阻塞），确定性采集模式支持零延迟同步回读。
  - `RockSplash` 完全移除独立的 CPU 波浪/撞击估算器，直接消费统一 GPU 段事件批并输出结构化逐段遥测日志 `{ rockId, segmentId, stepId, simTime, pXZ, eta, rise, impact, foamAdded, splashBorn, wetReach }`，保持独立的强撞击阈值、迟滞重武装与冷却机制。
- **高刷新率时间常数上升率与冻结帧一致性（Section 3.2）**：
  - `CoastalInteraction` Pass 1.5 引入指数时间常数滤波（`tau = 0.045 s`，实测 `30 / 60 / 120 Hz` 恒速斜坡 `rise` 偏差仅 `0.10%`、注入量偏差仅 `0.25%`），移除 `max(rawDt, 1/60)` 钳制。
  - 拆分 `simulationStepId` 与 `renderFrameId`；`dt <= 0` 冻结帧重绘（含切换 `39/40/42/43/41/0` 等调试视图）严格跳过表面历史交换、FFT 覆盖、泡沫/湿痕步进与粒子积分（10 次视图切换 5 个近岸 RT 校验和 bit-for-bit 一致）。
  - `WaveSpectrum` 保留上一帧双级联 FFT 位移贴图，为 `COAST_SURFACE_VERT` 提供可开关（`useFftVelocity`）的精确谱水平速度差分。
  - `BenchmarkRunner` / `Camera` / `WeatherSystem` 补全跑分前快照与恢复，确保无论中途取消还是正常结束均恢复原相机预设（如 `C2`）、姿态与天气覆盖参数。
- **局部泡沫诊断与礁石雕塑/材质优化（Section 5）**：
  - View 41 新增 `coastFoamDiagMode` 五模式诊断分解（`0=ComposeRGB`、`1=localAdd`、`2=webMask`、`3=finalAlpha`、`4=localDiff` 同帧开关差分），并仅在局部新鲜迎浪撞击处进行精准清晰度强化（远海零增益、无常驻白环）。
  - `RockGeometry` 为 `right_main` 雕刻变深度斜向断层裂隙打破平坦顶部，柔化 `right_sub` 尖顶/光滑穹顶并强化低位潮间带平台（全档位维持 0 边界边、0 非流形边、海床锚固 `≥ 0.417 m`、High SDF `P95 = 0.548 cells`）。
  - `Shoreline` 将闭合环状标量噪声裂纹替换为开放式跨面岩层节理与交叉断缝，以连续三维地质岩层带和差异化风化粗糙度打破大块纯蓝灰侧面（不整体拉亮 Storm）。
  - RGBA8 回退路径（`?forceNoFloatRT=1`）引入确定性时空 IGN 随机抖动量化，通过 `0.2 / 0.5 / 0.85 × 30 / 60 / 120 Hz` 全 9 组衰减测试，彻底消除 8-bit 量化平台停滞。
- **对齐验收升级（Section 4）**：
  - `A07` Storm 真实三角面折叠审计升级为 `201` 粗步（`dt = 0.1 s` 覆盖 20 s）+ `21` 细步（`dt = 0.02 s` 围绕最差时刻精扫），实测 `maxFoldedCount = 0`、`minJtri = 0.1335`。
  - 证据脚本全面采用固定步进时间线与真实运行时 `canvasWidth × canvasHeight` / PNG IHDR 像素尺寸记录，新增事件驱动同岩礁段 5 阶段自然波筛选（`right_sub` 第 53 段 5/5 阶段全捕获）及同种子同时间步 V4.2 vs V4.2.1 A/B 对比图。
