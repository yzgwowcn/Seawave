# Seawave V4.4.2 海岸光影验收

[八组同机位对照](compare.html) · [实时场景](seawave_live_v4_4_2.html) · [源码](source/seawave_v4_4_2_source.tar.gz)

## 先看右侧岩脚

[原版](baseline/detail.png) 与 [新版](screenshots/detail.png) 使用相同镜头、种子 4201、晴天高画质和第 15 帧。对照页的「水线特写」采用 14° 视角，实时按钮进入较宽的 C2 机位。[第 45 帧](screenshots/detail-later.png) 展示浪涌时下方副礁被淹没的过程。拍摄关闭闪电。

V4.4.1 的岩体遮蔽主要作用在水下沙床。迎镜头的水面依然反射被礁石挡住的天空，低角度时亮纹能一直延伸到岩脚。新版在位移后的水面查询礁石水平截面的有符号距离，分开计算近处天空遮蔽、沿反射方向的岩体命中和沿阳光方向的投影。离开岸区或超过岩体高度时跳过。水线处的薄泡由局部流速、撞击强度和已有泡沫驱动，湿岩下沿随水面高度变化。

[水线诊断图](screenshots/detail-contact.png) 的红、绿、蓝通道分别表示环境遮蔽、岩体倒影、太阳投影，叠加时会出现白色。岩面本身保留材质。按 D 在第 49 项查看，或打开场景目录里的「礁石水线 · 48」。

| 迎镜头的水线 | 采样像素 | V4.4.1 平均亮度 | V4.4.2 平均亮度 |
| --- | ---: | ---: | ---: |
| 右侧主礁 | 8286 | 112.3 | 40.1 |
| 右侧副礁 | 7899 | 104.5 | 48.8 |

在主副礁前缘固定矩形内选取诊断图红通道高于 165 的像素，两版按相同坐标统计 0–255 显示亮度。左上方 220 × 120 的开阔水面三通道均为零。统计用于发现漏光或误遮蔽，包含所有光照调整的影响，不能当作实际光照或照片真实度评分。[检测结果](contact.json)

## 摄影质感

- [晴天](screenshots/open.png) 和 [日落](screenshots/dusk.png) 共用随方向变化的天空散射、太阳光晕与近海薄雾。海面、湿岩和沙滩读取同一张云图，日光强度随云团遮挡变化。
- 海面按距离和像素内的法线变化过滤反射，保留独立的太阳闪光。局部倒影使用近场岩体轮廓与估算的岩石辐射颜色。细小岩纹不会逐像素镜像，远离岩脚约 1.5 米后局部效果淡出。
- 缩小飞溅水滴的显示尺寸，降低水雾不透明度，低太阳高度时加入暖色。保留原有碰撞与粒子轨迹。

## 验证

本地 Windows、Edge、RTX 5070 Ti Laptop，1280 × 720 高画质，预热 3 秒后各采集 180 帧。两场景的帧间隔 P95 均为 16.8 ms。

| 场景 | FPS | GPU 帧耗时 |
| --- | ---: | ---: |
| [晴天 C2](performance-right.json) | 59.95 | 9.45 ms |
| [大风 C6](performance.json) | 59.95 | 10.33 ms |

[近岸回归](acceptance.json) 与 [六天气测试](clouds.json) 通过。验证了低中高画质、RGBA8 回退、天气过渡、冻结恢复、近岸碰撞、风暴网格、离线单文件与本地 Vercel 构建的 23 个入口。桌面浏览器 390 像素宽度检查了八组对照图和实时诊断入口，未做手机 GPU 实测。未推送或部署。

复现需要 Node、Python、对应的 Playwright、支持 WebGL2 的 Chromium 浏览器，以及 Pillow 和 NumPy。可通过 SEAWAVE_BROWSER 指定浏览器。历史截图依赖仓库内的 V4.4.1 离线 HTML，也可直接使用发布包中的 baseline 目录。

```sh
npm ci
npm run build
node scripts/build-preview.mjs
npm run build:standalone
node scripts/verify-photo.mjs tmp/photo --baseline
node scripts/verify-photo.mjs tmp/photo
python scripts/check-waterline.py tmp/photo
node scripts/verify-v44.mjs tmp/photo
node scripts/test-coast.mjs --out tmp/photo/acceptance.json
```
