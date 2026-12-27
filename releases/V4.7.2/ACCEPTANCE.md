# Seawave V4.7.2 · 手机测试说明

[打开场景目录](https://seawave-omega.vercel.app/preview.html) · [晴天](https://seawave-omega.vercel.app/?fps=1) · [日落](https://seawave-omega.vercel.app/?weather=sunset&fps=1) · [暴风雨](https://seawave-omega.vercel.app/?weather=storm&fps=1) · [背景节能](https://seawave-omega.vercel.app/?background=1&fps=1)

## 真机测试

1. 在 Safari 或 Chrome 中先打开晴天自动档，等待约 20 秒。手机点「更多 → 性能」可显示或隐藏面板。保留第一次访问和再次访问的首帧时间。首帧提交从页面计时起点算到首次 WebGL 提交，不含屏幕最终显示的等待时间。
2. 晴天、日落、暴风雨各保持前台运行 5 分钟，记录第 20 秒和最后一分钟的档位、FPS、P95、降档次数和发热感受。P95 取预热后最近最多 300 个帧间隔，反映偶发卡顿。30 FPS 档位的初步目标为 P95 ≤ 40 ms。20 FPS 时理想帧间隔为 50 ms。降档次数从本次页面载入累计。
3. 旋转屏幕、收起地址栏、切后台再返回，试用昼夜与镜头面板。手机测试目录中可短时固定档位观察草尖、云缘、礁石、海面高光和细雨。固定档会暂停自动降档，结束后回到自动档。内置「跑分」会解除限帧，持续测试请使用「性能」。
4. 反馈时附机型、系统、浏览器、低电量模式状态和两张性能面板截图。无需登录，页面没有上传设备数据的功能。

## 实现范围

| 手机档位 | 场景倍率上限 | 输出倍率上限 | 场景像素上限 | 输出像素上限 |
| --- | ---: | ---: | ---: | ---: |
| 节能 | 0.98 | 1.15 | 34 万 | 44 万 |
| 均衡 | 1.22 | 1.60 | 53 万 | 85 万 |
| 清晰 | 1.55 | 2.00 | 82 万 | 135 万 |
| 精细 | 1.82 | 2.25 | 112 万 | 168 万 |

- 移动端自动模式以 30 FPS 为目标。iPhone 从均衡起步，根据帧间隔、CPU 和可用的 GPU 计时动态调整，稳定运行后可升至清晰和精细。内存提示 ≤ 3 GB 的设备最高自动升至均衡。持续超预算先降低场景、云图和输出尺寸，最低档仍过载才降至 20 FPS。降档后至少 22 秒再尝试回升。
- 使用低负载海面模拟与专用着色器，放大与对比度受限锐化合并到调色通道。精细档提高场景与云图分辨率，保持原移动端物理、植被和云层采样步数。默认晴天竖屏提供同机位 WebP 过渡。调试面板按需加载。暂未接入天气站。
- 手机使用 `?background=1&ui=0` 可选择最高为清晰的 20 FPS 背景模式。测试参数 `mobileTest=0` 至 `3` 固定四档。桌面端默认保留 V4.7.1 的画质和帧率策略，显式传入 `mobile=1` 可模拟手机策略。手动指定 `quality=high/medium/low` 退出手机自动限帧和分档。

## 本地验证

使用 Windows Edge 和笔记本独立 GPU 执行 WebGL2 测试。手机布局采用触屏与 iPhone UA 模拟，尚无 iOS、Android 真机上的持续性能、温度和功耗结论。

| 检查 | 结果 |
| --- | --- |
| 网页、离线版构建与 TypeScript | 通过，网页主 JS 约 258 KB gzip，仍有 Vite 大文件提示 |
| 太阳时钟、移动分档与节奏 | 通过，覆盖无 GPU 计时、过载、回升、低内存、固定档、60/90/120 Hz |
| 海岸与浏览器回归 | [7 项基础检查与 8 项浏览器检查通过](acceptance.json)，含离线、RGBA8 回退、切档、暴风雨三角形翻折检查 |
| V4.7.1 桌面同帧对照 | 1280×720、种子 4201、自动六天气及中低档晴天与暴雨共 10 组。单通道最大绝对偏差 1/255，自动档每组最多 7 个像素有差异 |
| 移动网页 | [自动晴天](screenshots/sunny.png)与[固定清晰暴雨](screenshots/storm.png)短测均为 30 FPS，背景日落 20 FPS。验证面板展开和收起、昼夜、旋转 |

复测使用 `npm run build`、`node scripts/build-preview.mjs`、`npm run build:standalone`、`npm run test:solar`、`npm run test:mobile` 和 `npm run test:coast`。后者需要 Python Playwright。另用 Node Playwright 执行 `node scripts/verify-desktop.mjs` 和 `node scripts/verify-mobile.mjs`，浏览器路径可由 SEAWAVE_BROWSER 指定。桌面对照依赖仓库内 V4.7.1 的离线版。
