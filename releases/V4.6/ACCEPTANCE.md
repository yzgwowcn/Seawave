# Seawave V4.6 · 白浪与退水

[拖动对照](compare.html) · [实时场景](seawave_live_v4_6.html) · [暴风雨小径](seawave_live_v4_6.html?camera=C7&weather=storm&quality=high) · [调试视图](seawave_live_v4_6.html?camera=C10&weather=sunny&quality=high&debugView=49)

## 如何看差异

对比页默认显示暴风雨下的 C7 小径。选择第 4 秒，观察左侧浪脊和下方的深色浪坡。切换到「日落 · 潮线」，依次查看三个时间点。最亮的反光跟随水线，后面留下一层逐渐变暗的湿沙。实际动画请打开实时场景。每组对照固定种子 4201、关闭闪电、每秒 30 步。用户截图来自 V4.5，使用最接近的 C7 复现构图，正式基线用 [V4.5.1 的 815f1b2](https://github.com/yzgwowcn/Seawave/commit/815f1b22052705396fb56a005b17038995212369)。

## 原因与实现

- 旧版即时白沫将浪高、坡度、挤压、弯曲与风力叠加。暴风雨同时有较高的覆盖率、密度和光学厚度，大块浪坡触发饱和。现在 `breakers.glsl` 让波面水平挤压、凸起与浪高共同筛选破碎区。即时着色与历史更新共享核心公式，限制注入增益。用历史平流、稀疏泡丝、水色透射和远距衰减保留不同阶段。
- 近岸从两条循环条带改为沿岸错相的上冲与回落。海面几何、近岸表面采样、泡沫历史及着色都使用相同的冲滩相位。白沫受局部水深和冲滩方向限制，极薄水边渐隐。
- 中、高画质新增 `SwashMemory.ts`，在 X 为 −12 至 12 米、Z 为 4 至 9 米的区域，用投影后的浪面高度和沙面三角网格高度比较。两张 512 × 128 RGBA8 纹理交替更新，R 存水膜，G 与 A 合存含水量，B 存淹没程度。网格高度使用一张 R32F 纹理，三张合计约 0.75 MiB。原有全局泡沫历史 A 仍存厚度。
- 水膜按局部坡向回流，浅沟调整排水速度，沙粒含水量留在原位。水膜反射天空和太阳，湿沙主要改变底色，降雨另设湿润下限。调试视图 49 的蓝色表示水面，绿色表示水膜，棕色表示湿痕。低画质沿用旧版湿沙近似，调试请选高画质。
- GitHub 上的 [Ultra-Water](https://github.com/IanCadle/Ultra-Water) 提供了白沫随时间破开、岸边薄膜和湿痕分离的思路。[Crest 的泡沫更新着色器](https://github.com/wave-harmonic/crest/blob/master/crest/Assets/Crest/Crest/Shaders/Resources/UpdateFoam.compute) 参考点是波面位移驱动生成、浅水补充和按时间衰减。这里基于 Seawave 现有 WebGL2 管线独立实现，未引入外部代码或贴图。

## 验收结果

[断面与独立退水测试](swash.json) · [截图统计](compare.json) · [三轮性能](performance.json) · [近岸回归](acceptance.json)

| 项目 | 结果 |
|---|---|
| C7 暴风雨 | 六张 1440 × 810 截图的固定远浪区域，亮像素平均占比从 23.0% 降至 6.6% |
| 晴天水线往返范围 | 五断面由 0.31–0.39 米增至 0.94–1.05 米 |
| 暴风雨水线往返范围 | 五断面由 0.31–0.63 米增至 1.45–1.88 米 |
| 水膜与湿痕分离 | 晴天、日落、大风、暴风雨各 12 秒，每种天气的五个断面均出现分离 |
| 晴天 30 / 60 / 120 Hz | 同时刻水线最大差约 3.9 厘米，水膜与湿痕最远位置在采样精度内一致 |
| 人工退水脉冲 | 五点水膜 0.97–1.70 秒消退，含水量 11.47–21.23 秒归零，暂停与清空通过 |
| 720p 高画质 C10 晴天 | RTX 5070 Ti Laptop、Edge，预热 3 秒，每轮 150 帧，交替各三轮。GPU 帧耗时中位数 9.88 → 10.12 ms，增加 0.24 ms，两版均约 59.95 FPS |
| 浏览器验收 | 31 个预览入口、32 对截图、相机操作、画质切换、RGBA8 回退和近岸回归均通过，风暴网格抽测未发现翻面 |

亮像素在 x 395–1044、y 267–339 范围统计，阈值为 0.21R + 0.72G + 0.07B 大于 95。它反映局部泛白程度，无法直接换算为泡沫面积。断面位于 X 为 −8、−4、0、4、8 米处，纵向间隔约 3.9 厘米，每秒记录 30 次。CSV 的 foamHistoryZ 是有效水面内历史密度超过 0.2 的最远位置，未计入即时着色和礁石局部泡沫。旧版没有独立水膜和湿痕纹理，对应列留空。人工脉冲单独控制水位，正常海浪可能提前覆盖旧湿痕。

**适用范围**　海面仍使用高度场，冲滩由程序波形驱动，回流水膜为近似平流。没有求解翻卷浪腔、沙粒输运或完整浅水方程。GPU 结果来自一台笔记本，尚无手机实机数据。本地检查通过不代表已部署至 Vercel。

## 复现

在仓库根目录执行。渲染测试需要支持 WebGL2 的 Chromium 浏览器、Node 22.18+、Node 与 Python 的 Playwright，可通过 SEAWAVE_BROWSER 和 PYTHON 指定路径。旧版对照依赖 releases/V4.5.1 下的单文件 HTML。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/verify-surf.mjs --both
node scripts/trace-swash.mjs --baseline
node scripts/trace-swash.mjs
node scripts/check-swash.mjs
node scripts/check-surf-preview.mjs
node scripts/test-coast.mjs --out releases/V4.6/acceptance.json
node scripts/check-camera.mjs releases/V4.6/camera
node scripts/measure-raf.mjs dist-standalone high sunny C10 150 1280 720
```

性能基线可将 V4.5.1 单文件复制到独立目录并命名为 index.html，用该目录替换最后一行的 dist-standalone。两版均使用独立页面和相同浏览器设置。
