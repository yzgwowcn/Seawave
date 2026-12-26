# Seawave V4.4 云层与天气验收记录

在本地 V4.3 工作树上继续开发，最近一次远端基线为 b0137fc。构建版本 4.4.0。本记录覆盖本地测试，未发布到 GitHub 或 Vercel。

## 查看

- [离线实时海面](seawave_live_v4_4.html) 可单独打开。点击「观云」进入 C6，点击「回到海面」恢复原机位。按 1–6 依次切换六种天气，H 隐藏界面，F 查看性能，D 打开调试面板。
- [六种天气对照](compare.html) 使用本目录 screenshots 下的同机位截图。选择天气并点击「实时观云」可进入对应的动态场景。
- [源码包](source/seawave_v4_4_source.tar.gz) 含工程源码、构建配置、脚本及说明。实时页面和截图随发布目录单独提供。

## 六种天气

下表的高度与厚度是程序化云层的建模参数，实际云底和云顶随局部湿度与对流变化。速度为视觉演示倍率。

| 预设与截图 | 主层基准高度 | 垂直范围厚度 | 速度倍率 | 造型和光照目标 |
| --- | ---: | ---: | ---: | --- |
| [晴朗](screenshots/sunny.png) | 1280 m | 1550 m | 0.42 | 分散积云，保留蓝天和海面太阳反射 |
| [大风](screenshots/windy.png) | 1050 m | 1220 m | 1.85 | 云街沿风拉长，上层受风切变影响，水面反射随云移动 |
| [阴天](screenshots/overcast.png) | 890 m | 920 m | 0.58 | 连片层积云，较浅云层和冷灰漫射光 |
| [下雨](screenshots/rainy.png) | 580 m | 1720 m | 1.05 | 低云底、碎云和雨幕，直射光减弱 |
| [暴风雨](screenshots/storm.png) | 480 m | 3950 m | 2.45 | 弧状低云、强对流、涡旋扰动，闪电照亮云体与倒影 |
| [日落](screenshots/sunset.png) | 1610 m | 980 m | 0.34 | 高空冰晶卷云、间断低层云与金橙色逆光 |

## 实现取舍

参考 [Cloud Lab 的云型与流动参数](https://github.com/lovisdotio/cloud-lab/blob/ca81df11147cdfc32b9a65cac83fc8c7dc6e5ba3/engine/README.md) 及[光线步进方法](https://github.com/lovisdotio/cloud-lab/blob/ca81df11147cdfc32b9a65cac83fc8c7dc6e5ba3/engine/trace.glsl)。沿用 Three.js 的单一 WebGL2 上下文、天气系统和后期处理，自行实现密度场、噪声与全景投影。无需额外引擎、下载纹理或外部着色器。

- 在 src/environment/CloudProfiles.ts 配置各天气的云底、厚度、尺度、云街、风切变、抬升、涡旋、侵蚀、卷云和弧状云底。调试面板还提供云速、光学厚度。云量仍位于「环境与画质」。
- WeatherSystem 按天气过渡进度插值，逐帧累计沿风位移、高空卷云位移和对流相位。中途改选天气时，从当前状态继续。曝光和风速沿用先前分阶段过渡。快照保存和恢复云形、位移。
- CloudNoise 在启动时生成可平铺的 48³ RGBA8 噪声体，约 432 KiB。clouds.frag.glsl 将风移、云底起伏、细节侵蚀、厚度衰减、朝向太阳的采样、闪电和大气消光合并为线性预乘颜色与不透明度。
- Clouds 和 cloudMap.glsl 生成覆盖上半球的方向贴图，在低仰角分配更多采样。海面使用同一张贴图按粗糙度选择过滤层级，并沿太阳方向估计云影。该云影采用主云底高度做视差修正，未求解完整三维光传输。云体是天气驱动的视觉模拟。
- 高、中、低档分别最多步进 40、22、12 次。1280×720 画布下云图依次为 2304×461、1536×307、832×166。低档保留云型，减少光照探针和细节采样。高档半浮点全景含多级纹理约 10.8 MiB。局部云缘因分辨率和抗抖过滤会显得偏软。

## 验收数据

| 项目 | 结果 |
| --- | --- |
| [专项测试](clouds.json) | 六种天气均有有效画面，天空与海面引用同一张纹理。验证天气过渡、中断、快照恢复、云速归零、无云时清除倒影、画质切换和 RGBA8 回退 |
| GPU 冻结测试 | 对 128×48 区域逐值比较，零步长和零云速保持不变。大风前进 30 帧后有 20,567 个通道值变化 |
| [基础回归](acceptance.json) | 7 项静态和单元检查、8 项 WebGL 浏览器检查通过。包含 10 次画质切换、风暴三角形折叠、泡沫和水花、性能计时、HTTP 和离线测试 |
| [V4.3 回归](response.json) | 回浪脉冲传播、衰减、冻结、低画质回退、中画质恢复和聚光读回均通过 |
| 预览与控件 | 本地预览目录共 22 个入口。观云按钮、返回原机位、调试面板首尾滚动和 390 像素宽度下的离线对照页均通过 |
| [大风性能](performance.json) | 59.95 FPS，帧间隔 P95 为 16.9 ms，GPU 平均 5.97 ms，其中天空通道 2.40 ms |
| [暴风雨性能](performance-storm.json) | 59.96 FPS，帧间隔 P95 为 16.8 ms，GPU 平均 5.72 ms，其中天空通道 1.86 ms |

性能采用本机 Edge 无头模式，NVIDIA GeForce RTX 5070 Ti Laptop，C6 高画质，1280×720，预热 3 秒后各采样 180 帧。为便于比较，截图与性能测试关闭随机闪电。截图为固定种子 4401，步进 30 帧，每帧 1/60 秒。未在手机或集成显卡上实测。Vite 构建仍会提示主 JS 块超过 500 kB，gzip 后约 266 kB。

## 复现

在工程根目录执行。新增截图和实时性能脚本需要 Node Playwright，完整近岸测试还使用 Python Playwright。按需提供 SEAWAVE_BROWSER 和 PYTHON 环境变量。回归 V4.3 时请指定单独的输出目录，避免覆盖历史截图。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/verify-v44.mjs
node scripts/test-coast.mjs --out releases/V4.4/acceptance.json
node scripts/verify-v43.mjs out/v44-coast
node scripts/measure-raf.mjs dist high windy C6 180 1280 720
node scripts/measure-raf.mjs dist high storm C6 180 1280 720
```

Vercel 沿用根目录 vercel.json，输出 dist。部署后访问 /preview.html，在「V4.4 云层与倒影」选择天气。/version.json 用于核对 4.4.0 和线上提交号。可运行 node scripts/check-preview.mjs 并依次传入部署地址与完整提交号。
