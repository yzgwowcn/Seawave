# Seawave V4.6.1 · 海岸植被与风吹飞沫

[12 组同机位对照](compare.html) · [离线实时场景](seawave_live_v4_6_1.html) · [雨天灌木](seawave_live_v4_6_1.html?quality=high&weather=rainy&camera=C11) · [暴风雨](seawave_live_v4_6_1.html?quality=high&weather=storm&camera=C0)

## 看哪里

- C10 默认岬角保留斜向潮线。沿海第一道沙脊增加枯草，沙径边缘增加贴坡生长的匍匐植物。C7 从小径看海，能看到前景灌木和中景浪尖。
- C8 草丛适合观察逆光和侧风。每个草穗由主穗、短分枝和细芒组成。草叶有长短、扭转、枯黄比例及弯曲程度的区别。阵风按风向扫过多个草丛，根部保持固定。
- C11 灌木为新增机位。近处保留中脉、侧脉和卷边，逆光与阴影处分别考虑透光和环境补光。雨滴按叶片坐标绘制，跟随叶片摆动，未模拟雨珠滚落。
- C0 暴风雨下观察浪峰。GPU 先读取泡沫密度和新鲜度，再根据海面位移、挤压及曲率筛选发射点。两张 128 × 64 半浮点纹理保存发射位置及强度，约 128 KiB。喷起的水滴按重力回落，水雾沿风向扩散，薄泡沫沿下风向消散。水雾和飞沫用带透明度的面片近似。海面拖尾复用既有泡沫历史，不额外增加全屏渲染。
- 植被按区域分成三个细节等级，切换时保留距离缓冲。阴影使用同一骨架的简化几何。高、中档分别使用 8192 和 4096 个候选喷溅点。低画质或无浮点渲染目标时关闭空中喷溅，保留泡沫拖尾和独立礁石撞浪。晴天不更新空中喷溅。

## 参考实现

- [GrassSimulation](https://github.com/gzatravkin/GrassSimulation) 的草叶成熟度、穗头和叶片差异。
- [EZ-Tree](https://github.com/dgreenheck/ez-tree) 的分级几何共享枝干结构与风动。
- [GodotOceanWaves](https://github.com/2Retr0/GodotOceanWaves) 按泡沫分布筛选飞沫、再让粒子消散的思路。
- [Ultra-Water](https://github.com/IanCadle/Ultra-Water) 的碎浪泡沫、拖尾与喷溅表现。

以上思路在现有 Three.js/WebGL2 管线中独立实现。未引入第三方仓库的代码、模型或材质文件。

## 验收数据

同一台 RTX 5070 Ti Laptop、Edge、高画质固定机位，预热 3 秒。720p 每个场景各采样 150 帧，1080p 暴风雨各 180 帧。每个配置单轮采样，GPU 数值为各计时阶段的帧均总和，不宜据此推断其他硬件的帧率。

| 场景 | V4.6 GPU ms | V4.6.1 GPU ms | V4.6.1 FPS | P95 帧间隔 |
|---|---:|---:|---:|---:|
| 720p 晴天 C10 | 10.07 | 9.38 | 59.95 | 16.8 ms |
| 720p 暴风雨 C7 | 8.27 | 7.85 | 59.94 | 16.9 ms |
| 720p 日落 C8 | 10.79 | 10.51 | 59.95 | 16.8 ms |
| 1080p 暴风雨 C7 | 10.57 | 11.07 | 59.95 | 16.8 ms |

植被种类和批次数增加，720p 三个机位的 CPU 帧均耗时增加约 0.35–0.58 ms。高分辨率暴风雨场景 GPU 开销增加约 0.50 ms。极细草芒在远处可能出现轻微闪烁。竖屏验证在桌面模拟，未进行手机真机性能测试。

[旧版](before.json) · [植被开发阶段](vegetation.json) · [最终版](after.json) · [1080p 暴风雨](storm1080.json) · [专项检查](checks.json) · [近岸回归](acceptance.json)

专项测试确认 7345 个植被实例、三级几何范围、C11 入口、12 组图片、飞沫生成和清空、暂停不变及画质切换。镜头面板和 35 个本地预览链接已验证。Vercel 仅验证本地构建。正式对照使用 before 和 after 文件夹，vegetation 为中间调试截图。

## 复现

在仓库根目录运行。浏览器测试需要 Node 和 Python 的 Playwright 以及 WebGL2 浏览器，可设置 SEAWAVE_BROWSER 和 PYTHON。基线页面位于 releases/V4.6。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/verify-461.mjs before
node scripts/verify-461.mjs after
node scripts/check-camera.mjs
node scripts/test-coast.mjs --out releases/V4.6.1/acceptance.json
node scripts/measure-raf.mjs dist-standalone high storm C7 180 1920 1080
```

将 dist-standalone/index.html 复制为 releases/V4.6.1/seawave_live_v4_6_1.html 后运行 node scripts/check-461.mjs。旧版性能测试使用相同命令，将第一参数替换为存放 V4.6 单文件的目录，并将其中的文件命名为 index.html。
