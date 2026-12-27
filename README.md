# Seawave — 写实物理动态海边背景模拟系统

基于 **Three.js + TypeScript + Vite + WebGL2** 开发的电影级实时海洋与动态海岸天气模拟引擎，专为现代网页全屏沉浸式背景设计。

## V4.8.0-preview 晴海背景预适配

[在线预览](https://seawave-omega.vercel.app/qinghai/index.html) · [接入说明](docs/QINGHAI-PREVIEW.md) · [离线版与源码](releases/V4.8.0-preview/)

在独立预览页切换亚龙湾的日出、日落、暴雨和设备当前时刻。天气使用样例数据，晴海正式站尚未接入。手机体感默认开启，需要授权时点「允许体感」。阅读目标 30 FPS，晃动和看海目标 45–60 FPS，后台按每秒一次尝试更新。原海景主页保留独立画质策略。

## V4.7.2 移动端自适应画质

[正式站点](https://seawave-omega.vercel.app/) · [手机测试目录](https://seawave-omega.vercel.app/preview.html) · [晴天性能面板](https://seawave-omega.vercel.app/?fps=1) · [暴风雨](https://seawave-omega.vercel.app/?weather=storm&fps=1) · [离线版](releases/V4.7.2/seawave_live_v4_7_2.html) · [测试记录](releases/V4.7.2/ACCEPTANCE.md)

手机默认以 30 FPS 为目标，在节能、均衡、清晰、精细四档之间调整。点「更多 → 性能」查看实时档位、帧率、分辨率、帧间隔和降档次数。手机测试目录可以固定档位做同机比较。桌面端继续使用原有自动画质策略。

## V4.7.1 连续昼夜、大气与云影

[打开离线海景](releases/V4.7.1/seawave_live_v4_7_1.html) · [拖动对比](releases/V4.7.1/compare.html) · [测试记录](releases/V4.7.1/ACCEPTANCE.md) · [V4.7 首版](releases/V4.7/seawave_live_v4_7.html)

点击顶部「昼夜」启用独立太阳时钟。先选日落，再用 60 倍播放看蓝调过渡。切天气时保留太阳轨迹，点击「预设光照」回到原来的六种独立预设。按 D 选择第 51 项查看地表直射光透过率。初始使用 UTC+8 和亚龙湾附近经纬度，虚拟海岸朝向 249°，适合观察日落。将朝向改为 65° 可观察日出。

网址支持 `?hour=18.62&date=2026-03-21&camera=C10&weather=windy`。hour 使用十进制小时，范围为 [0,24)。时间只控制天光，海浪与云仍按动画时钟运行。无需联网或站点密钥。

```ts
ocean.setSceneFrame({
  instantMs: Date.parse('2026-03-21T17:30:00+08:00'),
  latitude: 18.23, longitude: 109.64, heading: 249, speed: 60,
  conditions: { cloudCoverage: 0.42, visibility: 8500, windSpeed: 7 }
});
ocean.setSceneFrame(null); // 退出独立时钟，恢复天气预设
```

`conditions` 为可选场景参数。风速用 m/s，能见度用米，云量和雨强归一化，waveHeight 为无量纲波高倍率。时间倍率范围为 0 至 3600，默认暂停。传入时刻不会发起气象请求。手动设置太阳角度将退出独立时钟。

## V4.6.1 沙丘植被与风吹飞沫

[同机位对比](releases/V4.6.1/compare.html) · [离线体验](releases/V4.6.1/seawave_live_v4_6_1.html) · [实现与验收](releases/V4.6.1/ACCEPTANCE.md)

在「镜头」面板选择「草丛」看分枝草穗，选择「灌木」看近景叶脉与雨滴。使用 `?camera=C0&weather=storm&quality=high` 观察风吹飞沫。低画质关闭空中飞沫和水雾，保留海面泡沫与礁石交互。

## V4.6 白浪、退水与湿沙

[前后拖动对比](releases/V4.6/compare.html) · [离线实时场景](releases/V4.6/seawave_live_v4_6.html) · [技术与验收记录](releases/V4.6/ACCEPTANCE.md)

用 `?camera=C7&weather=storm&quality=high` 观察暴风雨浪尖，用 `?camera=C10&weather=sunny&quality=high&debugView=49` 查看当前水面、退水薄膜与湿痕。低画质采用近似湿沙，默认机位仍为 C10。

## V4.5.1 默认岬角机位

[前后对照](releases/V4.5.1/compare.html) · [实时页面](releases/V4.5.1/seawave_live_v4_5_1.html) · [优化策划](releases/V4.5.1/ROADMAP.md)

默认启动和镜头复位均使用 C10。点击「镜头」中的「观海」切回 C0，选择「高处」可回到原来的 C9。C10 的离地高度按沙丘网格计算，水平角按面板的顺时针方向显示。

## V4.5 沙丘与镜头

[海滩画廊](releases/V4.5/beach.html) · [单文件 HTML](releases/V4.5/seawave_live_v4_5.html) · [技术与验收说明](releases/V4.5/ACCEPTANCE.md)

点击「海滩」或访问 `/?camera=C7` 进入沙丘。按 C 或点「镜头」开关面板，拖动画面转向，滚轮变焦，方向键移动，Q / E 升降，Shift 加速。触屏可用滑杆。「复位」在 V4.5.1 中回到岬角。

## V4.4.2 海岸光影

[礁石水线及八组光影对照](releases/V4.4.2/compare.html) · [离线体验](releases/V4.4.2/seawave_live_v4_4_2.html) · [验收记录](releases/V4.4.2/ACCEPTANCE.md)

海面与湿岩共用云图，按实际波面高度查询岩体遮蔽和反射。按 D 切换至第 49 项诊断，红、绿、蓝分别表示水线遮蔽、岩体倒影和太阳投影。

## 在线体验与场景预览（Vercel 持续部署适配）

> 仓库根目录已集成 `vercel.json`、`scripts/build-preview.mjs` 与 `scripts/check-preview.mjs`，每次推送均可由 Vercel 自动构建在线预览（同时保留离线双击单文件 HTML `npm run build:standalone`）。当前站点为 [seawave-omega.vercel.app](https://seawave-omega.vercel.app/)。

| 相对路径 | 用途 |
| --- | --- |
| `/` | 最新实时海面，保留原控制栏（手机在「更多」中选择「场景目录」返回） |
| `/preview.html` | 手机与电脑的测试入口，覆盖六天气、画质及近岸调试视图 |
| `/?camera=C10&weather=sunset` | 默认岬角机位，日落 |
| `/?camera=C0&weather=sunny` | 原观海机位 |
| `/?camera=C7&weather=sunny` | 晴天沙丘小径 |
| `/?camera=C8&weather=sunset` | 低位看逆光草穗 |
| `/?camera=C9&weather=windy` | 沿岸高处俯瞰 |
| `/?weather=sunny&camera=C6` | 观云机位，按 1–6 比较不同天气的云型与倒影 |
| `/?weather=storm&camera=C6&debug=1` | 风暴云底、风切变和云层参数 |
| `/?weather=windy&camera=C2` | 右侧主副岩连续拍岸 |
| `/?weather=storm&camera=C4` | 风暴低机位 |
| `/?weather=sunset&ui=0` | 日落纯净背景 |
| `/?weather=windy&camera=C2&debugView=40` | 局部礁石泡沫诊断 |
| `/?weather=sunny&quality=high&camera=C2&debugView=46` | 折射聚光图 |
| `/?weather=windy&quality=high&camera=C2&debugView=47` | 岩壁回浪位移 |
| `/?weather=sunny&camera=C2&quality=high&debugView=48` | 礁石水线遮蔽与倒影 |
| `/version.json` | 核对版本、完整提交 SHA 与部署环境 |

**首次连接 Vercel 步骤（由具备 GitHub 仓库权限的所有者执行一次）**：
1. 登录 Vercel Dashboard → **Add New… → Project** → 选择 GitHub 仓库 `yzgwowcn/Seawave`（若已存在对应项目，直接复用避免重复创建）。
2. **Root Directory** 保持仓库根 `./`，**Framework Preset** 选 `Vite`，**Production Branch** 设为 `main`；`vercel.json` 将自动应用 `installCommand: "npm ci"`、`buildCommand: "npm run build && node scripts/build-preview.mjs"` 与 `outputDirectory: "dist"`（切勿在云端设置 `VITE_STANDALONE=1`）。
3. 首次部署完成后，可在本地执行 `node scripts/check-preview.mjs <实际部署源地址> <完整提交SHA>` 验证资源、场景目录与 `/version.json` 提交号一致。

---

## 核心特性

- **多尺度海洋模拟**：
  - **大尺度涌浪（Swell, 21m–78m）**：深水色散关系驱动的周期性远洋涌浪，具备真实重量感。
  - **中尺度风浪（Wind Waves, 1.7m–17.5m）**：高画质模式启用 **双级联 GPU WebGL2 Stockham FFT**（173.0m + 29.7m 非公约尺度避免平铺重复）叠加 24 组固定波矢 JONSWAP 定向 Gerstner 波；中/低画质自动降级至 18/10 组定向 Gerstner 波。
  - **微尺度毛细波（Capillary Waves）**：6 阶风向各向异性程序化微表面法线，带距离 Nyquist 低通滤波与 Toksvig 粗糙度补偿，杜绝远处闪烁。
- **物理海水光学（Linear HDR → ACES Filmic → sRGB）**：
  - Schlick Fresnel 反射（$F_0 = 0.0204$）与动态天空/云层反射。
  - 双瓣 GGX 破碎太阳反光带（宽瓣波面高光 + 细碎跳跃微面晶光）。
  - Beer-Lambert 波长选择性水深吸收、浅海折射、礁石水下基座折射步进（含 SDF 接触阴影）、有机水下焦散（Caustics）与波峰逆光次表面散射（SSS）。
- **近岸礁石与海浪物理交互系统（V4.3）**
  - 在支持浮点渲染的中、高画质上，近岸撞击驱动阻尼波，回浪参与海面位移、法线、泡沫与湿痕计算。低画质及 RGBA8 路径沿用原有碰撞、泡沫和程序焦散。
  - 岩石网格与材质共用倾角和走向。阳光通过起伏的局部海面折射，在有坡度的海床上聚光。详见 [V4.3 验收记录](releases/V4.3/ACCEPTANCE.md)。
  - 锚固入海床（`≥ 0.42 m`）的水密 2-manifold 分层礁石几何（含主岩斜向断层裂隙、副岩潮间带平台与开放式地质节理材质）与 3D 水平截面 Signed Distance Field（SDF）图集。
  - 世界空间近岸交互管线：海面波高与上一帧 FFT 谱水平速度投影（`coastSurface`）→ 30/60/120 Hz 无关时间常数上升率滤波（`coastRise`）→ 撞击强度、切向绕流与背风双涡旋（`coastFlow`）→ 局部礁石泡沫平流/衰减与 RGBA8 随机抖动回退（`coastFoam`）→ 岩壁湿润记忆（`coastWet`）→ 64×2 统一段事件摘要与 3 槽非阻塞异步 PBO 环。
  - 统一 GPU 事件驱动的抛物线碎浪水花与水雾粒子（`RockSplash`），并分离降雨湿润与拍湿粗糙度；全局泡沫保持时间无关稳态且零三角面折叠。
- **动态天空、体积云与六种统一天气预设**：
  - **V4.4.1** 调整云团形状与阴雨天气的云底散射光。[拖动对比六种天气](releases/V4.4.1/compare.html) · [离线实时场景](releases/V4.4.1/seawave_live_v4_4_1.html) · [验收记录](releases/V4.4.1/ACCEPTANCE.md)
  - [V4.4 观云与验收说明](releases/V4.4/ACCEPTANCE.md) · [六天气截图对照](releases/V4.4/compare.html) · [离线 HTML](releases/V4.4/seawave_live_v4_4.html)
  - 点击「观云」进入 C6，再点「回到海面」返回。按 D 打开「体积云与风场」，可调节云底高度、云底补光、厚度、云团尺度、云街拉伸、风切变、抬升、涡旋、侵蚀、卷云、弧状云底、速度和光学厚度。预设切换会重新应用对应天气参数。
  - 天空和水面共享全景云图，水面根据粗糙度过滤反射，使用太阳方向的云图透明度估算遮光。调整天气时连续插值，风移按时间步积分。体积噪声在本地生成，无需远程纹理。
  - Rayleigh + Mie 物理大气散射 + 光线步进（Ray-Marched）3D 体积云（Beer-Powder 多重散射、太阳银边、日落暖色轮廓光、风向同步漂移）。
  - **晴朗 Sunny / 大风 Windy / 阴天 Overcast / 下雨 Rainy / 暴风雨 Storm / 日落 Sunset** 六种天气共享统一 `EnvironmentState`，支持 8–20 秒分阶段物理惯性平滑过渡（云层 → 光照 → 风速 → 风浪/泡沫 → 远洋涌浪 → 降雨），切换全程零跳变、零相位重置。
  - GPU Instancing 3D 雨滴与溅射水花、海面动态圆形雨涟漪、海雾飞沫（Spindrift）、远海雨幕及可关闭的随机暴风雨闪电。
- **确定性调试与性能度量**：
  - 内置 `0–47` 号全链路调试视图（含 `36–45` 近岸 SDF、撞击、流场、湿润记忆、水下折射与真实三角形 `Jtri` 折叠检测）及 8 Pass 异步 GPU 计时归因。

---

## 安装与启动

```bash
npm ci               # 依据 package-lock.json 安装依赖
npm run dev          # 本地开发预览（默认 http://localhost:5173）
npm run typecheck    # TypeScript 严格类型检查
npm run build        # 生产构建（输出 dist/）
npm run build:standalone  # 离线单文件 HTML 构建（输出 dist-standalone/index.html）
node scripts/build-preview.mjs  # 构建场景目录与 version.json
npm run preview      # 预览生产构建产物
npm run test:coast   # 运行近岸几何/SDF/物理/折叠/回退全量测试
node scripts/verify-v44.mjs  # 六种天气与云层交互测试，需 Node Playwright
npm run capture:coast -- --seed 4201 --weather windy --camera C2 --fps 15 --seconds 2 --out ./out
```

URL 快捷参数：
- `?weather=sunny|windy|overcast|rainy|storm|sunset`
- `?quality=auto|high|medium|low`
- `?ui=0`（纯净背景模式，隐藏全部控制 UI）
- `?fps=1` / `?debug=1` / `?debugView=0..47`
- `?capture=1&seed=4201&camera=C0..C6`（确定性离线/逐帧采集模式）
- `?forceNoFloatRT=1`（强制测试 RGBA8 编码回退路径）

快捷键：`1`–`6` 切换天气、`H` 切换纯净背景、`D` 开关 `lil-gui` 调试面板、`F` 开关 FPS/GPU HUD、`B` 启动/取消真机基准测试、`Esc` 退出基准测试。

---

## 网页背景集成示例

### 原生 HTML / TypeScript

```html
<div id="background" aria-hidden="true"></div>
<main class="page-content">
  <h1>Your Website</h1>
</main>
```

```ts
import { OceanBackground } from './src/OceanBackground';

const ocean = new OceanBackground({
  container: document.querySelector('#background'),
  weather: 'sunny',
  quality: 'auto',
  interactive: true,
});

// 平滑天气切换（默认 12s，推荐 8~20s）
ocean.setWeather('rainy', { duration: 12 });
ocean.setWeather('windy', { duration: 10 });
ocean.setWeather('sunset', { duration: 15 });

// 实时覆盖单个物理参数
ocean.setWindSpeed(12);
ocean.setSunElevation(15);
ocean.setRainIntensity(0.8);

// 生命周期控制
ocean.pause();
ocean.resume();
ocean.destroy();
```

### React 集成示例

```tsx
import { useEffect, useRef } from 'react';
import { OceanBackground } from './OceanBackground';

export function OceanCanvas({ weather = 'sunny' as const }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const oceanRef = useRef<OceanBackground | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    oceanRef.current = new OceanBackground({
      container: containerRef.current,
      weather,
      quality: 'auto',
      interactive: true,
    });
    return () => oceanRef.current?.destroy();
  }, []);

  useEffect(() => {
    oceanRef.current?.setWeather(weather, { duration: 12 });
  }, [weather]);

  return <div ref={containerRef} style={{ position: 'fixed', inset: 0, pointerEvents: 'none' }} />;
}
```

### Vue 3 集成示例

```vue
<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { OceanBackground } from './OceanBackground';
import type { WeatherPresetName } from './environment/EnvironmentState';

const props = defineProps<{ weather: WeatherPresetName }>();
const bgRef = ref<HTMLElement | null>(null);
let ocean: OceanBackground | null = null;

onMounted(() => {
  ocean = new OceanBackground({ container: bgRef.value, weather: props.weather, quality: 'auto' });
});
watch(() => props.weather, (w) => ocean?.setWeather(w, { duration: 12 }));
onBeforeUnmount(() => ocean?.destroy());
</script>

<template>
  <div ref="bgRef" style="position: fixed; inset: 0; pointer-events: none" />
</template>
```

---

## 后续可调参数说明 (`EnvironmentState`)

| 参数 | 范围 / 单位 | 视觉与物理作用 |
| --- | --- | --- |
| `windSpeed` | `1 ~ 28 m/s` | 驱动 FFT/JONSWAP 风浪能量、毛细波振幅、白浪覆盖与雨滴倾斜 |
| `windDirection` | `-π ~ π rad` | 统一控制风浪传播、云层漂移、泡沫漂移、飞沫与降雨方向 |
| `waveHeight` / `swellStrength` | `0.2 ~ 2.8` | 控制中尺度风浪波高与远洋长周期涌浪幅度 |
| `waveSteepness` | `0.15 ~ 0.92` | 控制波峰尖锐度与 Jacobian 破碎倾向 |
| `foamCoverage` / `sprayIntensity` | `0 ~ 1.5` | 调节白浪泡沫阈值、Langmuir 风纹泡沫与海雾飞沫浓度 |
| `sunElevation` / `sunAzimuth` | 高度 `-90° ~ 90°`，方位 `-180° ~ 180°` | 控制太阳高度/方位、Rayleigh/Mie 散射色温及海面反光光带位置 |
| `cloudCoverage` / `cloudDensity` | `0 ~ 1` / `0 ~ 1.5` | 控制体积云覆盖率、云体厚度、云影遮挡与阴天漫射光 |
| `fogDensity` / `visibility` | `0 ~ 1.5` / `250 ~ 18000m` | 控制海面水汽雾霭、远景岛屿大气透视与能见度 |
| `rainIntensity` | `0 ~ 1` | 同步驱动 3D 雨滴粒子、海面雨涟漪、水面微溅射及远处雨幕 |
| `waterAbsorption` / `waterScattering` | RGB `m⁻¹` / Linear RGB | 控制浅水青绿到深海靛蓝的 Beer-Lambert 透射与散射色调 |
| `exposure` / `colorTemperature` | `0.4 ~ 1.8` / `3200K ~ 8400K` | 控制 ACES Filmic 曝光与整体冷暖白平衡 |
| `lightningEnabled` | `boolean` | 开关暴风雨远景闪电（默认开启，自然随机间隔） |
