# Seawave V4.3 交付与验收

基于 [b0137fc](https://github.com/yzgwowcn/Seawave/commit/b0137fcae896bc9d5d84ab5a3656143558e2222f) 的本地工作树。包版本为 4.3.0。本次验证覆盖本机 WebGL2、离线页面和 Vercel 构建产物。尚未推送或部署。

## 查看效果

- [实时海面](seawave_live_v4_3.html) 可用浏览器离线打开。按 D 进入调试面板，按 F 查看性能。
- [拖动对照页](compare.html) 与 screenshots 目录一起使用。前两组为晴天同帧焦散，第四、五组为大风同帧的撞击和回浪。右侧岩石特写、左右岩群采用不同机位。
- [浅水开启](screenshots/shallow.png) · [浅水关闭](screenshots/shallow-off.png) · [折射聚光](screenshots/shallow-46.png) · [岩面特写](screenshots/rock-detail.png) · [撞击](screenshots/impact-39.png) · [回浪](screenshots/reflection-47.png)
- [源码包](source/seawave_v4_3_source.tar.gz) 含 TypeScript、GLSL、锁文件、测试脚本和 Vercel 配置。截图与离线 HTML 单独交付。

## 设计与取舍

### 折射聚光

参考 Evan Wallace 的 [WebGL Water 渲染器](https://github.com/evanw/webgl-water/blob/73eda8be832b649367b25ea5690c1f0181bb56ad/renderer.js) 的投影面积思路，独立实现于 src/ocean/CoastResponse.ts。海面高度取自现有近岸渲染目标。中心差分斜率叠加短波，折射率取 1.333。光线与局部海床切平面求交，在投影后通过导数行列式计算相对平静水面的面积变化。折叠光束用加法混合累积，固体和露滩区由水域掩码排除。

海面着色器使用折射落点采样。遇到水下礁石时改用命中位置的水平坐标，并衰减亮度。光照强度受太阳高度、云层、降雨、浑浊度和光程控制。视图 46 展示聚光贴图，便于观察局部能量分布。它与透过水面观察时的最终亮纹会有折射偏移。局部切平面与岩壁水平投影均为近似，未求解多次折射或完整三维岩壁光输运。

### 造型与材质

RockGeometry.ts 在主副岩增加不对称岬角、V 形凹槽和交叉节理。水下裙边起始高度沿用上方台面的下切量，避免跨越水线时突然反向抬升。雕刻后的网格继续用于碰撞距离场和水花采样。每块岩石按自身走向、倾角和最终顶点生成层理属性。Shoreline.ts 据此处理暗层、浅矿脉、矿粒、节理和潮间带斑块，保留动态湿痕。

### 浪岩交互

评估过 [cozywater](https://github.com/LeanEntropy/cozywater)、[swek-webgl2-water](https://github.com/HowdyKeith/swek-webgl2-water) 和 [ultra-water](https://github.com/robhawkes/ultra-water)。这些项目有可参考的水面、泡沫或高度场实现，未找到能直接复用当前三维岩石距离场、撞击纹理和多档画质的独立组件。V4.3 沿用原有海面与碰撞管线，未增加运行时依赖。

上一帧完成的撞击强度与水域掩码驱动二维阻尼波。岩壁采用零法向通量，区域外缘吸收出射波。波速 1.6 m/s，最细格距 0.1 m，每步不超过 1/30 s，单帧最多追赶 0.1 s。高度限制在 ±0.12 m。回浪高度同时进入海面顶点与近岸水位，坡度进入海面法线。关闭接触、绕流或宏观波时清除回浪。冻结时保持历史不变。视图 47 的橙色为抬升，蓝色为下凹。岩石保持固定，未模拟岩石移动、侵蚀或三维破碎流体。

| 画质 | 回浪网格 | 聚光贴图 | 新增渲染目标显存估算 |
| --- | --- | --- | --- |
| 高 | 240×160 | 960×640 | 2.93 MiB |
| 中 | 120×80 | 240×160 | 0.29 MiB |
| 低或无浮点渲染 | 关闭 | 原程序焦散 | 无新增有效目标 |

显存估算只计两张 RGBA16F 回浪纹理和一张 RGBA8 聚光纹理，不含网格、着色器及驱动开销。低档仍保留原撞击、泡沫、湿痕和水花，查看 46、47 时建议手动切高画质。

## 测试结果

| 项目 | 结果 |
| --- | --- |
| [基础回归](acceptance.json) | 7 项静态和单元检查，8 项浏览器检查通过，包含 HTTP、离线、冻结、风暴折叠、画质切换及 RGBA8 回退 |
| 几何与碰撞 | 三档水密性和锚定通过。高档 4,713 个采样点的距离误差 P95 为 0.677 格，约 3.4 cm。最大误差 17.79 cm，位于右侧副岩。细槽附近仍有距离场离散误差 |
| 烘焙一致性 | 同一份 V4.3 几何分别输入旧版和现版距离场算法，三档体积、图集与水花轮廓一致，另 80 组网格边界用例通过 |
| [回浪与焦散](response.json) | 静水回浪为零。持续 8 帧的测试脉冲后，有效格点从 975 扩散至 2,928。停止激励再过 22+240 帧，峰值降至 0.385 mm。冻结读回逐值一致。低档回退、中档恢复均通过 |
| [实时性能](performance.json) | Edge 无头模式，RTX 5070 Ti Laptop，1280×720，高画质，大风 C2。预热 3 秒后采样 180 帧，平均 59.95 FPS，帧间隔 P95 为 16.9 ms，平均 GPU 耗时 5.78 ms。未测手机和集显 |
| 本地预览 | 生产页面、资源与版本校验通过，预览目录 16 个入口。离线对照页 6 组图片及键盘滑块通过 |

有效格点阈值为绝对高度大于 0.1 mm。脉冲测试使用受控输入，另以自然大风 150 帧确认真实海面存在回浪。性能数据是整帧实测，未把合并计时项当作新增成本。Vite 仍会提示主 JS 块超过 500 kB，压缩后约 264 kB。

## 复现与发布

在仓库根目录运行以下命令。浏览器测试需要 Python Playwright，新增截图与性能测试还需要 Node Playwright。可用 SEAWAVE_BROWSER 指向本机 Edge 或 Chromium，PYTHON 指向 Python 解释器。距离场历史比较依赖完整 Git 历史。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/test-coast.mjs --out releases/V4.3/acceptance.json
node scripts/test-rock-bake.mjs
node scripts/verify-v43.mjs
node scripts/measure-raf.mjs dist high windy C2 180 1280 720
```

Vercel 沿用根目录 vercel.json，构建输出为 dist。部署后访问 /preview.html，查看 /version.json 是否有 4.3.0 和实际 Git 提交号。用 node scripts/check-preview.mjs 加部署地址与完整提交号核对。离线对照页随发布目录交付，Vercel 预览目录提供实时场景。

## V4.4 云层可行性

[Cloud Lab](https://github.com/lovisdotio/cloud-lab/tree/ca81df11147cdfc32b9a65cac83fc8c7dc6e5ba3) 与当前项目都使用 WebGL2。建议先在现有 Clouds.ts 低分辨率通道移植密度与风切变，再测试抬升、旋涡和光照。保留现有相机、天气过渡和低画质回退。海面反射中的云量、风向与漂移速度需要同步。原项目涉及外部着色器与噪声加载，离线版应打包这些资源，移植代码时保留 MIT 声明并单独核对素材许可。先验证晴天、日落、风暴的画面与 GPU 预算，再决定默认开启范围。本版没有引入 Cloud Lab。

