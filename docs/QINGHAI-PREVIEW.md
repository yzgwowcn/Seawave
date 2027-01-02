# 晴海背景 · V4.8.2 启动与帧率优化

基于 Seawave V4.7.2。独立接入模块和测试页面，无需修改原有主页。预览用亚龙湾样例，不访问气象服务。

## 体验

打开预览包的 offline.html，或将 index.html 和 seawave.mjs 放在同一 HTTPS 目录。手机默认启用体感，系统要求授权时点击「海况模拟」。进入时将当前姿态设为中位。若浏览器禁止传感器或系统开启减少动态效果，仍可查看静稳镜头。桌面可点「模拟手机帧率」查看预算变化。

默认冬至日落，切换夏至日出或暴雨可检查光照和海面。点「此刻」使用设备当前绝对时间，仍然是示例天气。日出 / 日落按钮使用固定测试时刻。点「海况模拟」暂时收起面板，返回后继续阅读。

## 接入约定

已确认的海边预设点可以在请求天气时低优先级预载 seawave.mjs。自选点先确认海格距离。面板呈现之后再异步导入并挂载。画布挂载点必须有尺寸且有定位上下文，建议固定全屏、禁用指针事件并置于现有内容下方。保留原背景作为降级层。可参考 scripts/qinghai-preview.html。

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
- 手机阅读以 30 FPS 起步，稳定后尝试 45 或 60 FPS。每 8 帧抽样一次 GPU 时间，无计时扩展时根据实际帧间隔和 CPU 开销逐级尝试。过载后逐级降至 30 FPS，至少 22 秒后再尝试升档。体感活动和看海目标 45–60 FPS。页面隐藏时暂停正常帧循环，每秒最多请求一次更新。浏览器可能限速或冻结。
- 支持并行编译时，动态预览与完整海面共用几何、泡沫历史和当前光照。host.status().refining 表示暂时使用预览材质。移动端将两种海面噪声预计算为 1024² RG8 纹理，增加 2 MiB，存在平铺和量化误差。桌面保持解析噪声。使用新参数拍摄的虚拟海岸方向不代表当地真实岸线。
- 尚待实站验证查询、缓存和原 2D/RainFX 生命周期。手机真实帧率、耗电、长时间稳定性和授权情况需要真机校准。

## 降雨背板

晴海可选传入 `glassPanels()`。返回容器的 CSS 像素宽高和可见圆角矩形，原点在容器左上，向右向下为正。每个矩形需要稳定且唯一的 id。仅在下雨或仍有水珠时读取。返回空列表或进入海况模拟会清空水珠。若接口缺省、页面隐藏或系统要求减少动态效果，不开启此效果。

```js
glassPanels: () => ({
  width: 390, height: 844,
  panels: [{id: 'hero', x: 10, y: 184, width: 370, height: 264, radius: 20}]
})
```

借鉴 [SardineFish/raindrop-fx v1.0.8](https://github.com/SardineFish/raindrop-fx/tree/bae4081) 的质量、滑落、分裂、合并与法线折射思路，保留 MIT 许可于 `licenses/raindrop-fx.txt`。使用同一 WebGL2 上下文，在实际渲染帧创建一张稀疏实例绘制的 RGBA8 法线图。最终调色着色器直接采样同帧 HDR 场景，完成折射后只进行一次色调映射。启用背板时关闭旧镜头水滴。

- 仿真使用实际帧间隔，单步最多 100 ms。按设备档位限制为 80 / 128 / 192 / 240 / 384 滴，每帧最多生成 4 或 8 滴（含拖尾）。法线图预算为 27 / 40 / 56 / 72 / 125 万像素。
- 可用 `host.status().drops` 查看当前滴数。零雨量且无残留时跳过背板测量和法线绘制。测试页面点击暴雨，切换到日落观察水珠渐干。真机性能以晴海 PR 预览为准。

## 复测

- npm run build:qinghai 输出 dist/qinghai，npm run build 也会同时生成晴海预览。
- npm run test:qinghai 检查适配器、384 组太阳构图、体感权限及帧率策略。
- node scripts/verify-qinghai.mjs 使用 Node Playwright 与可选 SEAWAVE_BROWSER 检查离线预览、模拟姿态和页面隐藏。该检查没有使用手机硬件。
