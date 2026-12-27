# 晴海背景预适配 · V4.8.0 预览

基于 Seawave V4.7.2。独立接入模块和测试页面，无需修改原有主页。预览用亚龙湾样例，不访问气象服务。晴海正式站尚未接入。

## 体验

打开预览包的 offline.html，或将 index.html 和 seawave.mjs 放在同一 HTTPS 目录。手机默认启用体感，系统要求授权时点击「允许体感」。首次有效姿态为中位，支持回正与关闭。若浏览器禁止传感器或系统开启减少动态效果，仍可查看静稳镜头。桌面可点「模拟手机帧率」查看预算变化。

默认冬至日落，切换夏至日出或暴雨可检查光照和海面。点「此刻」使用设备当前绝对时间，仍然是示例天气。日出 / 日落按钮使用固定测试时刻。点「看海」暂时收起面板，返回后继续阅读。

## 接入约定

在晴海面板呈现之后异步导入 seawave.mjs。画布挂载点必须有尺寸且有定位上下文，建议固定全屏、禁用指针事件并置于现有内容下方。保留原背景作为降级层。可参考 scripts/qinghai-preview.html。

```js
const { mountQinghai } = await import('./seawave.mjs');
const host = mountQinghai({
  container,
  selection: { dest, bundle, offsetSeconds: 28800 },
  onVisible(visible) { /* 交接旧背景与 RainFX，保持天气面板可用 */ }
});
```

- dest 使用晴海当前的 lat、lon、marine。宿主在导入前筛选适用海湾、检查查询序号。内陆或无基本气象数据时返回 null。切换内陆时调用 host.destroy()，恢复原背景。
- bundle 支持 forecast.current、forecast.hourly、deterministic['ECMWF IFS'].hourly 和近海 marine.hourly。默认单位为 Open-Meteo 公制。时间支持 Unix 秒、带偏移的 ISO 或带响应 utc_offset_seconds 的当地 ISO。示例 28800 仅供中国地点缺少偏移时使用。境外跨夏令时建议宿主传入绝对时间序列。
- 不传 instantMs 时按设备系统时钟每分钟校正。当前数据与系统相差超过半小时就改采对应小时。手选时传入绝对毫秒 instantMs，锁定预报时刻，可指定 source 为 ec 或 forecast。时间或数据不可用时回到轻量背景。真实夜间保留夜景。
- host.update(selection, sequence) 复用实例，忽略序号更小的迟到更新。异步导入结束后仍由宿主检查查询是否有效。host.status() 返回当前目标、帧率、太阳投影和体感状态。host.setImmersive(true/false) 切换观海和阅读。host.setMotion(true) 遇到系统权限要求时须直接在用户手势中调用。host.recenter() 回正。
- 仅嵌入模式调整预算。手机阅读目标 30 FPS，体感活动和看海目标 60 FPS，压力持续时切到 45 FPS 并调节分辨率。页面隐藏时暂停正常帧循环，以每秒一次的定时器请求可用画面更新。浏览器可能限速或冻结。使用新参数拍摄的虚拟海岸方向不代表当地真实岸线。
- 尚待实站验证查询、缓存和原 2D/RainFX 生命周期。手机真实帧率、耗电、长时间稳定性和授权情况需要真机校准。

## 复测

- npm run build:qinghai 输出 dist/qinghai，npm run build 也会同时生成晴海预览。
- npm run test:qinghai 检查适配器、384 组太阳构图、体感权限及帧率策略。
- node scripts/verify-qinghai.mjs 使用 Node Playwright 与可选 SEAWAVE_BROWSER 检查离线预览、模拟姿态和页面隐藏。该检查没有使用手机硬件。
