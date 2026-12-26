# Seawave V4.2 变更日志（CHANGELOG）

> 基线版本：V4.1.1（提交 `6c6e5622fa203284aaa30df11b512364a31082fc`）  
> 本次交付合并原 V4.1.2 核心修复与 V4.2 近岸礁石物理交互升级，单次交付为 V4.2（包版本 `4.2.0`）。

---

## 1. P0 全局泡沫边界权重与历史衰减修复（M1）

- **问题**：原 `src/shaders/foam.glsl` 对 160×160 m 全局泡沫场采用四边统一 `smoothstep(0.015, 0.22)` 计算权重 `inSimBox`，且在读取历史时乘一次、混合时又作为 `mix` 权重乘一次（形成 `w²`）。岸侧边界位于 `Z = +16 m`，导致四块礁石中心原纯历史贡献仅剩 `5.3%–15.3%`。同时 `FoamSystem.ts` 将 FFT 强度硬编码为 `0.85`，且部分着色器存在 `smoothstep(大值, 小值, x)` 的非规范调用。
- **根因**：岸侧与侧/远边共用同一比例渐变，且权重重复相乘。
- **修改**：
  - 在 [`src/shaders/foam.glsl`](../../src/shaders/foam.glsl) 改为侧/远三边保持 `smoothstep(0.015, 0.22, sideFar)`、岸侧独立按米过渡 `smoothstep(2.0, 7.0, shoreMeters)`，仅在各通道最终 `mix` 中应用一次权重 `w`；原始历史视图 18 与权重视图 30 分离。
  - 在 [`src/ocean/FoamSystem.ts`](../../src/ocean/FoamSystem.ts) 接入共享 `uFftStrength` 与 `uPauseFoamInjection`，将所有修改范围内的反序 `smoothstep` 改为 `1.0 - smoothstep(小, 大, x)`。
- **证据**：`tests/results.json`（`A02_global_foam_weight_checkpoints`，18 组样本最大误差 `0.000000`，四岩外缘最小权重 `1.000000`）；同帧诊断图 `debug/foam-wetness-spray/view18_global_raw_history.png`、`view30_global_weight_w.png`、`view41_foam_composition.png`。

---

## 2. P0 真实三角形翻折诊断校正（M1）

- **问题**：原 `waves.glsl` 将水平位移与导数同乘局部缩放 `horizScale`，忽略了乘积项 `D ⊗ ∇s`，且 FFT 压缩使用近似估计，因此视图 19 仅代表解析估算值。
- **根因**：仅依赖解析雅可比无法证明实际离散网格三角形无翻折。
- **修改**：
  - 将视图 19 明确标注为“解析估算 J”。
  - 在 [`src/shaders/ocean.frag.glsl`](../../src/shaders/ocean.frag.glsl) 新增视图 45（菜单 46），基于屏幕空间重心导数实时计算精确三角形有向面积比 `Jtri = det(∂p/∂screen) / det(∂q/∂screen)`。
  - 在 [`src/ocean/Ocean.ts`](../../src/ocean/Ocean.ts) 新增仅测试模式调用的 `measureActualTriangleFolding()` 离屏顶点导出审计，剔除并单独报告原始退化面后逐三角计算 `Jtri`。
- **证据**：`tests/results.json`（`A07_storm_actual_triangle_folding`）与 `debug/triangle-stability/view19_storm_C0_analytic_J.png`、`view45_storm_C0_actual_Jtri.png`、`view45_storm_C4_actual_Jtri.png`。

---

## 3. P0/P1 礁石造型重构、海床深度锚定与 3D 水平截面距离场（M2）

- **问题**：原四块礁石由 `IcosahedronGeometry(1, 6)` 叠加 `mesh.position.y = -0.16` 构成，底部悬空于海床之上（右主岩最小间距达 2.21 m），且碰撞轮廓仅由解析谐波圆近似。
- **根因**：岩石几何与水体碰撞边界未共享同一三维实体，缺少水下扩底与海床下埋。
- **修改**：
  - 新增 [`src/ocean/CoastLayout.ts`](../../src/ocean/CoastLayout.ts) 作为地形、四岩锚点、本地交互域（`X∈[-12,12]m, Z∈[-7,9]m`）及海滩网格插值高度的单一真值源，消除模块循环依赖。
  - 新增 [`src/ocean/RockGeometry.ts`](../../src/ocean/RockGeometry.ts) 生成 4 块不同地质形态（宽岩脊、可漫顶低岩片、主断层带凹口岩冠、狭槽岩台）的严格闭合 2-流形网格，水线以下渐进外扩并沿每个顶点实际 XZ 下沉至 `min(解析海床, 海滩网格插值海床) - 0.42 m`（High 合计 21,888 三角形，0 边界边、0 非流形边）。
  - 新增 [`src/ocean/RockDistanceField.ts`](../../src/ocean/RockDistanceField.ts) 与 [`src/shaders/coastSdf.glsl`](../../src/shaders/coastSdf.glsl)，直接对最终闭合网格按半开边规则水平切片（High 480×320×32，水线 `-0.6..+0.8 m` 密集 20 层，顶层空切片支持波峰漫顶），经精确 2D EDT + 窄带点到线段求距打包为无渗色 R8 2D Atlas（4.69 MiB）。
- **证据**：`tests/results.json`（`A03_rock_anchoring_and_manifold` 全档下埋余量 `≥0.418 m`；`A03_rock_sdf_accuracy` High 3,870 个跨层截面点 `P95 = 0.344` 格距 ≤ 1.5）；`screenshots/rock-closeups/C5_rock_base_no_water.png` 与 `debug/contact-sdf/view36_*.png`。

---

## 4. P0/P1 近岸世界空间局部水面、碰撞、分流尾涡与局部泡沫生命周期（M3）

- **问题**：原版用固定解析圈/扇区叠加在岩石周围产生“常驻白圈”，与真实到浪速度、水位和岩体凹口脱节。
- **根因**：缺乏固定世界坐标 `p` 下的真实水位 `η(p,t)`、入射速度 `Uin`、绕流偏转及独立局部泡沫场。
- **修改**：
  - 新增 [`src/ocean/CoastalInteraction.ts`](../../src/ocean/CoastalInteraction.ts)，按单帧确定性顺序执行：`WaveFrame` → `coastSurface`（俯视离屏渲染真实位移海面得 `η` 与拉格朗日速度差 `Uin`，支持冷启动前后帧同步防首帧闪白）→ `coastFlow`（法向入射速度 `vIn` + 上升率 `rise` 触发碰撞 `I`，无源不注入；沿真实岩体法线去除法向分量、平滑切向分流、双反旋背浪涡核并二次投影防穿岩）→ `coastFoam`（仅水侧双线性回溯、岩内清零防复活、纯指数衰减 `exp(-dt/tau)` 与时间步无关注入 `1 - exp(-k·I·dt)`）→ `coastWet`（岩壁外偏采样邻近水侧，独立记忆最高冲刷高度 `reachY` 与指数干燥湿度）。
  - 启用局部近岸泡沫时关闭全局 `FoamSystem` 与 `foam.glsl` 的旧岩石重复源，保留独立沙滩冲刷与远海白浪；局部泡沫按 `base + max(0, 1 - base) * local * edgeFade` 零失真合成。
- **证据**：`tests/results.json`（`A04_contact_direction_decay_and_dt_invariance` 静水零源、正反向脉冲热点换侧、单斑 `e⁻¹` 衰减验证、30/60 Hz 积分差 ≤ 10%）；`screenshots/rock-closeups/wave_seq_01..05.png` 与 `debug/contact-sdf/view38..39.png`、`debug/foam-wetness-spray/view40.png`。

---

## 5. P1 真实水线湿岩、水下岩基折射与撞击触发飞溅（M4）

- **问题**：原 `Shoreline.ts` 使用独立正弦估计水线并借泡沫厚度代用湿痕；`ocean.frag.glsl` 折射仅画沙底与半径黑斑；`SeaSpray.ts` 有 25% 固定岩缘循环喷雾，静水或无浪时也会自发喷白雾。
- **根因**：岩壁材质、水下折射与喷雾粒子未绑定真实世界空间水线和碰撞事件。
- **修改**：
  - 升级 [`src/ocean/Shoreline.ts`](../../src/ocean/Shoreline.ts) 岩壁着色器：沿水平外法线偏移采样真实 `η` 与 `wetMemory`，分离干岩粗糙度（0.76–0.92）、潮湿/雨湿（0.42–0.68）与新冲刷水膜（0.18–0.34），分离独立雨湿下限与浪击湿线，并提升风暴暗面环境/海面反照可读性避免全黑贴片。
  - 升级 [`src/shaders/ocean.frag.glsl`](../../src/shaders/ocean.frag.glsl) 浅水折射段：在近岸域内沿折射方向均匀步进（High 6 步 / Med 3 步）+ 2 次二分细化命中水下岩基，按真实水下路径重算 Beer-Lambert 吸收并以 SDF 方向接触阴影替代旧半径暗斑；Low 档提供轻量岩基轮廓近似。
  - 清理 [`src/weather/SeaSpray.ts`](../../src/weather/SeaSpray.ts) 为纯远海风吹雾，新增 [`src/weather/RockSplash.ts`](../../src/weather/RockSplash.ts)（从原喷雾槽位拆出 400/225/95 槽）沿真实岩缘轮廓段执行上升沿迟滞阈值与冷却触发、9.81 m/s² 重力/风阻弹道、落水/入岩即时回收。
- **证据**：`tests/results.json`（`A06_rain_only_zero_splash_and_impact_triggers`）；`debug/contact-sdf/view37.png`、`view44.png`、`debug/foam-wetness-spray/view42_*.png`、`view43_particle_events.png`。

---

## 6. P0 性能统计归属修复、构建兼容与工具链（M0 / M5）

- **问题**：原 `PerformanceMonitor` 在多帧同时完成或无新结果时被 `BenchmarkRunner` 重复消费或漏记；`otherPasses` 被嵌套 mesh 钩子打断后丢失后段；`VITE_STANDALONE=1 vite build` 在 Windows 默认 npm shell 下存在兼容风险。
- **根因**：缺少带提交元数据的单次消费异步完成队列与嵌套 pass 恢复栈。
- **修改**：
  - 重构 [`src/core/PerformanceMonitor.ts`](../../src/core/PerformanceMonitor.ts) 与 [`src/core/BenchmarkRunner.ts`](../../src/core/BenchmarkRunner.ts)：每个查询包携带 `(runId, presetIndex, weather, phase, frameId, submitTime)`，引入单次消费队列、嵌套 `passStack` 自动恢复 8 个互斥 GPU 通道、disjoint 作废、2 s 超时与排空期、重复 `frameId` 去重、取消/重启隔离以及完整状态恢复。
  - 改造 [`vite.config.ts`](../../vite.config.ts) 为配置函数支持 `vite build --mode standalone` 并转义内联 JS 中的 `</script>`；在 [`src/core/Renderer.ts`](../../src/core/Renderer.ts) 探测硬件能力并提供完整 RGBA8 编码回退与 WebGL 上下文恢复。
  - 扩展 [`src/ui/DebugPanel.ts`](../../src/ui/DebugPanel.ts)（新增视图 36–45 及“近岸交互”分组）、[`src/ui/PerformanceHud.ts`](../../src/ui/PerformanceHud.ts)、[`src/main.ts`](../../src/main.ts)（显式 `?capture=1` 采集模式）与 `scripts/test-coast.mjs`、`scripts/capture-coast.mjs`。
- **证据**：`tests/results.json`（`A10_async_gpu_query_queue_and_benchmark`、`A10_rgba8_encoded_fallback`、`A01_standalone_html_audit`、`A09_quality_switch_and_weather_stability`）。
