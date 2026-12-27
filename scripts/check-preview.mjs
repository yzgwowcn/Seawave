// HTTP smoke test only. Validate WebGL rendering in a browser separately.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const [origin, expectedCommit] = process.argv.slice(2)
assert.ok(origin, 'node scripts/check-preview.mjs <origin> [full-commit-sha]')
const base = new URL(origin)
assert.ok(['http:', 'https:'].includes(base.protocol) && !base.username && !base.password)
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
async function check(path, type) {
  const url = new URL(path, base)
  assert.equal(url.origin, base.origin)
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  assert.equal(new URL(res.url).origin, base.origin, 'Redirected outside expected deployment. Check access protection.')
  assert.equal(res.status, 200, 'HTTP error for ' + path + ' (protected preview may require a browser login)')
  assert.match(res.headers.get('content-type') || '', type, path)
  const text = await res.text()
  assert.ok(text.length, 'Empty resource: ' + path)
  return text
}
const html = await check('/', /text\/html/i)
assert.ok(html.includes('id="background"') && html.includes('id="ui-root"'), 'Unexpected page or login screen')
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:css|js))"/g)].map(m => m[1])
for (const ext of ['js','css']) assert.ok(assets.some(a => a.endsWith('.' + ext)), 'Missing ' + ext)
for (const a of assets) await check(a, a.endsWith('.css') ? /text\/css/i : /javascript/i)
const info = JSON.parse(await check('/version.json', /application\/json/i))
assert.equal(info.version, version)
if (expectedCommit) assert.equal(info.commit, expectedCommit)
const page = await check('/preview.html', /text\/html/i)
assert.ok(page.includes('海岸场景预览') && page.includes(version))
const links = [...page.matchAll(/<a href="([^"]+)"/g)].map(m => m[1].replaceAll('&amp;', '&'))
assert.ok(links.length >= 35)
const queries = links.map(link => new URL(link,base).searchParams)
for (const level of ['0','1','2','3']) {
  assert.ok(queries.some(q => q.get('mobileTest') === level && q.get('fps') === '1'))
}
assert.ok(queries.some(q => q.get('background') === '1' && q.get('fps') === '1'))
for(const id of ['C0','C7','C8','C9','C10','C11']) assert.ok(links.some(l=>new URL(l,base).searchParams.get('camera')===id))
const clouds = links.map(link => new URL(link,base).searchParams).filter(p=>p.get('camera')==='C6')
for (const w of ['sunny','windy','overcast','rainy','storm','sunset']) assert.ok(clouds.some(p=>p.get('weather')===w))
for (const view of ['46','47','48','49']) assert.ok(links.some(link => new URL(link,base).searchParams.get('debugView') === view))
const embedded = '/qinghai/index.html'
assert.ok(links.includes(embedded))
const app = await check(embedded, /text\/html/i)
assert.ok(app.includes('模拟数据') && app.includes('./seawave.mjs'))
await check('/qinghai/seawave.mjs', /javascript/i)
const weathers = new Set()
for (const link of links) {
  if (link === embedded) continue
  const u = new URL(link, base)
  assert.equal(u.pathname, '/')
  assert.ok(!u.searchParams.has('capture'))
  weathers.add(u.searchParams.get('weather'))
}
for (const w of ['sunny','windy','overcast','rainy','storm','sunset']) assert.ok(weathers.has(w))
for (const link of links.filter(l => l.includes('camera=C2') && l.includes('weather=windy'))) {
  assert.ok((await check(link, /text\/html/i)).includes('id="background"'))
}
console.log('HTTP check passed. WebGL needs separate verification.', info, { assets, links: links.length })
