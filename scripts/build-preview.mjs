// Run after the standard web build from the repository root. No extra dependencies.
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/)
const sha = process.env.VERCEL_GIT_COMMIT_SHA || ''
const commit = /^[0-9a-f]{40}$/i.test(sha) ? sha : null
const environment = ['production', 'preview', 'development'].includes(process.env.VERCEL_ENV)
  ? process.env.VERCEL_ENV : 'local'
const info = { version, commit, environment }
const index = await readFile('dist/index.html', 'utf8')
assert.ok(index.includes('id="background"') && index.includes('/assets/'), 'Expected Vite web output in dist/')
const groups = [
  ['手机实测 · 带性能面板', [
    ['晴天 · 自动', 'fps=1'],
    ['日落 · 自动', 'weather=sunset&fps=1'],
    ['暴风雨 · 自动', 'weather=storm&fps=1'],
    ['背景节能 · 20 FPS', 'background=1&fps=1'],
    ...['节能', '均衡', '清晰', '精细'].map((label, i) =>
      ['固定' + label + ' · 晴天', 'mobileTest=' + i + '&fps=1'])
  ]],
  ['日常浏览', [
    ['默认岬角', ''],
    ['岬角日落 · C10', 'weather=sunset&camera=C10'],
    ['经典观海 · C0', 'weather=sunny&camera=C0'],
    ['晴天 · 纯净背景', 'weather=sunny&ui=0'],
    ['日落 · 纯净背景', 'weather=sunset&ui=0'],
    ['阴天 · 浅水俯视', 'weather=overcast&camera=C1'],
    ['雨天 · 右侧礁石', 'weather=rainy&camera=C2'],
    ['大风 · 右侧礁石', 'weather=windy&camera=C2'],
    ['风暴 · 左侧礁石', 'weather=storm&camera=C3'],
    ['风暴 · 低机位', 'weather=storm&camera=C4']
  ]],
  ['昼夜 · 亚龙湾时间示意', [
    ['晨光', 'hour=6.4&camera=C10'], ['正午', 'hour=12.8&camera=C10'],
    ['日落', 'hour=18.62&camera=C10'], ['蓝调', 'hour=19.2&camera=C10'],
    ['夜间', 'hour=22&camera=C10'], ['雨夜', 'hour=22&camera=C10&weather=rainy']
  ]],
  ['海滩与植被', [
    ['晴天草穗 · C8', 'weather=sunny&camera=C8&quality=high'],
    ['灌木叶脉 · C11', 'weather=sunny&camera=C11&quality=high'],
    ['雨后叶面 · C11', 'weather=rainy&camera=C11&quality=high'],
    ['风暴飞沫 · C0', 'weather=storm&camera=C0&quality=high'],
    ['沙丘小径 · C7', 'weather=sunny&camera=C7'],
    ['日落草丛 · C8', 'weather=sunset&camera=C8'],
    ['海岸高处 · C9', 'weather=windy&camera=C9'],
    ['雨中沙丘 · C7', 'weather=rainy&camera=C7']
  ]],
  ['云层与倒影 · C6', [
    ['晴朗 · 分散积云', 'weather=sunny&camera=C6'],
    ['大风 · 云街', 'weather=windy&camera=C6'],
    ['阴天 · 层积云', 'weather=overcast&camera=C6'],
    ['下雨 · 雨层云', 'weather=rainy&camera=C6'],
    ['暴风雨 · 弧状云', 'weather=storm&camera=C6'],
    ['日落 · 高空卷云', 'weather=sunset&camera=C6']
  ]],
  ['画质与调试', [
    ['云影 · 直射透过率', 'hour=14.5&camera=C10&weather=windy&debugView=50'],
    ['手机低画质 · 大风', 'quality=low&weather=windy&camera=C2'],
    ['高画质 · 性能面板', 'quality=high&weather=storm&camera=C2&fps=1'],
    ['撞击强度 · 39', 'weather=windy&camera=C2&debugView=39'],
    ['局部泡沫 · 40', 'weather=windy&camera=C2&debugView=40'],
    ['岩壁湿痕 · 42', 'weather=windy&camera=C2&debugView=42'],
    ['水下岩基 · 44', 'weather=sunny&camera=C2&debugView=44'],
    ['水底聚光 · 46', 'weather=sunny&camera=C2&quality=high&debugView=46'],
    ['岩壁回浪 · 47', 'weather=windy&camera=C2&quality=high&debugView=47'],
    ['潮线与湿痕 · 49', 'weather=sunny&camera=C10&quality=high&debugView=49'],
    ['风暴白浪 · C7', 'weather=storm&camera=C7&quality=high'],
    ['礁石水线 · 48', 'weather=sunny&camera=C2&quality=high&debugView=48']
  ]]
]
const sections = groups.map(([title, links]) =>
  '<section><h2>' + title + '</h2><div>' + links.map(([label, params]) =>
    '<a href="/' + (params ? '?' + params.replaceAll('&', '&amp;') : '') + '">' +
    label + '<span aria-hidden="true">↗</span></a>').join('') + '</div></section>'
).join('')
const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='14' fill='%230d5c75'/%3E%3Cpath d='M5 18q5-5 11 0t11 0' stroke='%239ee6f5' stroke-width='2.5' fill='none'/%3E%3C/svg%3E">
<title>Seawave · 场景预览</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#071c26;color:#f0fbfc;font:16px/1.6 system-ui,sans-serif}
main{width:min(920px,91%);margin:6vh auto}h1{font-size:clamp(34px,7vw,58px);margin:.1em 0;letter-spacing:-.04em}
p,small{color:#add0d8}small{font:14px ui-monospace,monospace}h2{font-size:18px;margin:2em 0 .7em}
div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr));gap:10px}
a{color:inherit;display:flex;justify-content:space-between;gap:10px;align-items:center;padding:16px;border-radius:10px;background:#10313e;border:1px solid #274d5a;text-decoration:none}
a:hover,a:focus-visible{background:#174b55;outline:2px solid #72daca}span{color:#8ce0d2}
</style></head><body><main><small>SEAWAVE / ${version} · ${environment} · ${commit?.slice(0,8) || '未提供提交号'}</small>
<h1>海岸场景预览</h1><p>选择场景开始实时渲染。用浏览器返回键切换场景。手机默认自动调档，固定档仅用于短时对比。桌面沿用原画质。</p>
<section><h2>晴海 · 背景预适配</h2><div><a href="/qinghai/index.html">亚龙湾 · 模拟天气与体感镜头<span aria-hidden="true">↗</span></a></div></section>
${sections}<p>电脑快捷键　1–6 切换天气　H 隐藏控制　F 查看性能　D 调试</p>
</main></body></html>`
await writeFile('dist/preview.html', page)
await writeFile('dist/version.json', JSON.stringify(info, null, 2) + '\n')
console.log('Seawave preview ready', info)
