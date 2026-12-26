# Seawave V4.2.1 发布说明

本目录为 **Seawave V4.2.1** 的完整离线/源码交付包，包含：

| 文件 / 目录 | 说明 |
|---|---|
| `seawave_live_v4_2_1.html` | 双击即开的零外部请求离线单文件 HTML（约 947 KB，已隐藏 `/preview.html` 入口杜绝 `file://` 断链） |
| `source/seawave_v4_2_1_source.tar.gz` | 完整干净源码包（含 `vercel.json`、`scripts/build-preview.mjs`、`scripts/check-preview.mjs`、`package-lock.json` 等，已通过 A12 干净解压重建验证） |
| `ACCEPTANCE.md` | 完整 A01–A13 验收报告（含每项证据路径、实测数据、以及 A11 真机跑分与 A13 云端在线地址的诚实“未验证”声明） |
| `CHANGELOG.md` | V4.2 → V4.2.1 完整变更记录 |
| `LICENSE` | MIT 开源许可证 |
| `tests/results.json` | `npm run test:coast` 全套 14 项单元 + WebGL2 浏览器集成测试原始 JSON 报告 |
| `tests/build-log.txt` | 完整 TypeScript 检查、生产构建、预览目录生成与离线单文件构建日志 |
| `screenshots/v42-vs-v421/` | 同种子（`4201`）、同时间步（`8 / 12` 步 @ `dt=1/60s`）V4.2 vs V4.2.1 A/B 对比图（6 组） |
| `screenshots/six-weathers/` | 六种天气主视图（`01_sunny`–`06_sunset` + `07_sunny_t_plus`） |
| `screenshots/rock-closeups/` | 近岸礁石特写、同段事件驱动 5 阶段自然波图（`wave_seq_01..05`）、逐段遥测曲线 `wave_event_curve.json` 及 HUD/调试面板展示图 |
| `screenshots/capture_manifest.json` | 全部截图的真实 `canvasSize` / PNG 像素尺寸 / `simTime` / `simulationStepId` 清单 |
| `debug/` | 近岸 SDF 切片、水线、速度箭头、撞击注入、水下岩基折射、View 41 五模式泡沫分解（`ComposeRGB / localAdd / webMask / finalAlpha / localDiff`）、5 阶段同帧 `View 39/40/42/43` 与 Storm `View 19/45` 网格稳定性诊断图 |
| `recordings/` | 连续自然波序列（`C2_windy_seq`、`C2_storm_seq`、`C0_sunny_seq`、`transition_sunny_to_storm`、`parallax_C0`）及真实分辨率/步进元数据 `metadata.json` |
| `benchmark/methodology.md` | 真机 GPU A/B 跑分规范与显存估算说明（`benchmark/results/` 故意留空，不伪造真机数据） |

## 本地快速启动与 Vercel 在线预览

```bash
# 从源码包干净重建（含在线场景目录 /preview.html 与 /version.json）
npm ci
npm run build && node scripts/build-preview.mjs
npm run preview -- --host 127.0.0.1 --port 4173

# 校验在线预览产物（14 入口、/version.json 与静态资源）
node scripts/check-preview.mjs http://127.0.0.1:4173

# 构建离线单文件 HTML（输出 dist-standalone/index.html）
npm run build:standalone

# 运行完整自动化验收套件（单元测试 + Headless Chrome WebGL2）
npm run test:coast
```

> **在线体验说明**：仓库根目录已完整适配 Vercel 自动构建（`vercel.json`），当前远程开发 VM 无 Vercel 账号授权，因此在线部署地址状态为 **已完成本地构建，尚未线上验证**；请仓库所有者按根 `README.md` 顶部步骤在 Vercel Dashboard 一次性连接 `yzgwowcn/Seawave` 仓库即可获得自动更新的线上预览地址。
