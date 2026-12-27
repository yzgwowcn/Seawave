# Seawave V4.5 沙丘、植被与镜头

[海滩画廊](beach.html) · [单文件场景](seawave_live_v4_5.html) · [源码包](source/seawave_v4_5_source.tar.gz)

解压后打开 beach.html，选择一张截图进入实时场景。单独双击 seawave_live_v4_5.html 仍以原来的海面构图启动，点「海滩」即到沙径。六种天气可在所有机位切换。

## 镜头

| 机位 | 构图 | 入口 |
| --- | --- | --- |
| C7 | 沙丘之间的开阔沙径，两侧有草穗和灌木 | [晴天](screenshots/trail.png) |
| C8 | 靠近草叶的低视点 | [落日逆光](screenshots/grass.png) |
| C9 | 从侧上方俯瞰浪线和沙滩 | [大风](screenshots/overlook.png) |

按 C 或点击「镜头」打开[调节面板](screenshots/panel.png)。拖动画面转向，滚轮变焦，方向键移动，Q 升高，E 降低，Shift 加快单次移动。滑杆获得焦点时，方向键微调该项。Esc 收起，复位回到默认海景。触屏可拖动空白画面或使用[六个滑杆](screenshots/mobile.png)。观云后按「回到海面」可恢复之前的机位。

- 左右位置 X 为 −14 至 14 米，前后位置 Z 为 −4 至 24 米，Z 增大时往岸上移动。
- 离地高度 0.35 至 14 米。取沙滩网格与平均海平面中的较高值作为基准。没有逐浪避让或枝叶碰撞，极低机位可能被浪峰或草丛遮挡。
- 水平转向 ±74°，俯仰 −67° 至 55°，垂直视野 18° 至 85°。以向海构图为主，未制作完整内陆场景。

## 植被技术选择

- [al-ro 草地实例](https://github.com/al-ro/al-ro.github.io/tree/master/projects/grass) 展示用实例化和顶点动画绘制草地。[作者说明](https://al-ro.github.io/projects/grass/)介绍了叶片旋转与风动。这里使用本地生成的弯曲几何草叶、茎和穗，整丛实例化并按空间分块裁剪。
- [EZ Tree](https://github.com/dgreenheck/ez-tree) 提供程序化分枝和细节层级的实现。这里按海滨灌木的低矮轮廓生成主枝、侧枝和沿枝分布的叶片。不同画质保留不同数量的完整枝条和草叶。
- 独立实现于 Three.js 和 WebGL2。没有引入上述项目的运行时、贴图或模型。地形与根部使用相同三角形插值，沿小径保留裸沙。植被沿海面风向摆动，共用太阳、云图、雨量、雾和闪电。中高画质在沙丘附近绘制随风变化的深度阴影，低画质使用预生成的覆盖度图估算遮蔽。
- 当前版本为程序化植被原型。近距离可能看出叶片几何边缘或同一株型重复，细草在远处也可能闪烁。

## 本机检查

- [植被验证](plants.json) 共 6729 个草丛和灌木实例，含视野外实例。冻结时风动时间不推进，恢复步进后继续变化。高画质投影已启用。
- [晴天 C7 性能](performance-C7.json) 在 Edge、RTX 5070 Ti Laptop、1280×720 高画质下预热 3 秒，采集 120 帧。平均 59.95 FPS，帧间隔 P95 为 16.8 ms，GPU 计时 9.18 ms。移动端只在桌面浏览器模拟 390×844 触屏检查布局与交互，未测手机 GPU。
- 通过镜头预设、拖动、滚轮、方向键、升降、观云返回、复位、滑杆边界与画廊入口验证。[六天气](clouds.json) 和 [近岸回归](acceptance.json) 均通过。Vercel 本地构建及场景目录 27 个链接检查通过。
- 未推送 GitHub 或部署 Vercel。将源码包解压至项目目录后使用 Node 运行以下命令。自动化验证需安装 Node 与 Python 的 Playwright，可通过 SEAWAVE_BROWSER 指定支持 WebGL2 的 Chromium 浏览器。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/verify-dunes.mjs tmp/verify
node scripts/check-camera.mjs tmp/verify/screenshots
node scripts/verify-v44.mjs tmp/verify
node scripts/test-coast.mjs --out tmp/verify/acceptance.json
node scripts/measure-raf.mjs dist high sunny C7 120 1280 720
```
