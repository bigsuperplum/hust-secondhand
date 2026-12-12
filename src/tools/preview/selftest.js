'use strict'
// 预览器自测：node tools/preview/selftest.js
//
// 第一部分在真实项目上验证编译结果（模板、样式、模块打包、HTTP 服务）；
// 第二部分在临时目录里搭一个最小工程验证热重载和路径安全，不改动项目里的任何文件。
// 浏览器里的渲染和交互由 smoke.js 验证。

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const vm = require('vm')
const { createServer, build, resolveModule, ROOT } = require('./server.js')
const wxml = require('./wxml.js')

let failed = 0
function check(name, cond, detail) {
  if (cond) {
    console.log('  ok   ' + name)
  } else {
    failed++
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + detail : ''))
  }
}

function request(port, pathname, options) {
  const o = options || {}
  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1', port: port, path: pathname, method: o.method || 'GET',
      headers: o.headers || {}
    }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', function () { resolve(server.address().port) })
  })
}

function waitFor(predicate, timeout) {
  const start = Date.now()
  return new Promise(function (resolve) {
    const tick = function () {
      if (predicate()) { resolve(true); return }
      if (Date.now() - start > timeout) { resolve(false); return }
      setTimeout(tick, 40)
    }
    tick()
  })
}

function openEvents(port) {
  return new Promise(function (resolve, reject) {
    const events = []
    const req = http.get({ host: '127.0.0.1', port: port, path: '/__preview/events' }, function (res) {
      let buffer = ''
      res.on('data', function (chunk) {
        buffer += chunk.toString('utf8')
        let idx
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          const name = /^event: (.+)$/m.exec(block)
          const data = /^data: (.+)$/m.exec(block)
          if (name) events.push({ event: name[1], data: data ? JSON.parse(data[1]) : null })
        }
      })
      resolve({ events: events, close: function () { req.destroy() } })
    })
    req.on('error', reject)
  })
}

/* ---------- 1. 真实项目 ---------- */

async function testProject() {
  console.log('[WXML 解析]')
  const ast = wxml.parse([
    '<!-- 注释 -->',
    '<view class="a {{ok ? \'on\' : \'\'}}" data-id="{{item.id}}" bindtap="onTap">',
    '  <text>价格 {{price}}</text>',
    '  <input value="{{v}}" disabled />',
    '  <image src="/a.png" mode="aspectFill" />',
    '  <view wx:if="{{a > 1}}">A</view><view wx:elif="{{a === 1}}">B</view><view wx:else>C</view>',
    '  <view wx:for="{{list}}" wx:key="id">{{item.name}} - {{index}}</view>',
    '  <view wx:for="{{nums}}" wx:for-item="n" wx:for-index="i" wx:key="*this">{{n}}</view>',
    '</view>'
  ].join('\n'))
  const root = ast.children[0]
  check('注释不进入节点', ast.children.length === 1 && root.tag === 'view')
  check('属性保留原始 {{}} 文本', root.attrs.class === "a {{ok ? 'on' : ''}}" && root.attrs['data-id'] === '{{item.id}}')
  check('事件名作为属性保留', root.attrs.bindtap === 'onTap')
  const kids = root.children.filter(function (n) { return n.t === 'el' })
  const byTag = function (tag) { return kids.filter(function (n) { return n.tag === tag }) }
  const input = byTag('input')[0]
  const image = byTag('image')[0]
  check('void 标签没有子节点', kids.length === 8 && input && image &&
    input.children.length === 0 && image.children.length === 0 &&
    input.attrs.disabled === '' && image.attrs.src === '/a.png', kids.map(function (k) { return k.tag }).join(','))
  const ifIdx = kids.findIndex(function (n) { return n.attrs['wx:if'] !== undefined })
  check('wx:if / elif / else 是相邻兄弟', ifIdx >= 0 &&
    kids[ifIdx + 1].attrs['wx:elif'] !== undefined && kids[ifIdx + 2].attrs['wx:else'] !== undefined &&
    kids[ifIdx + 1].attrs['wx:if'] === undefined && kids[ifIdx + 2].attrs['wx:if'] === undefined)
  const listFor = kids.find(function (n) { return n.attrs['wx:for'] === '{{list}}' })
  check('wx:for 指令保留', !!listFor && listFor.attrs['wx:key'] === 'id')
  const numsFor = kids.find(function (n) { return n.attrs['wx:for'] === '{{nums}}' })
  check('wx:for-item / wx:for-index', !!numsFor && numsFor.attrs['wx:for-item'] === 'n' &&
    numsFor.attrs['wx:for-index'] === 'i' && numsFor.attrs['wx:key'] === '*this')
  const priceText = byTag('text')[0].children
  check('元素内的文本是一个节点', priceText.length === 1 && priceText[0].v === '价格 {{price}}', JSON.stringify(priceText))
  const merged = wxml.parse('<view>甲<!-- 注释 -->乙</view>').children[0].children
  check('隔着注释的相邻文本合并', merged.length === 1 && merged[0].t === 'text' && merged[0].v === '甲乙', JSON.stringify(merged))
  check('未闭合标签不会吞掉后面的节点', wxml.parse('<view><text>甲</view><view>乙</view>').children.length === 2)
  check('表达式里的 < 不算标签', wxml.parse('<text>{{a < b ? "x" : "y"}}</text>').children[0].children[0].v === '{{a < b ? "x" : "y"}}')
  check('HTML 实体解码', wxml.parse('<text>a &amp; b &lt; c</text>').children[0].children[0].v === 'a & b < c')
  check('placeholder-class 提取', wxml.placeholderClasses('<input placeholder-class="input-placeholder ph" />').has('ph'))

  console.log('[模块路径解析]')
  const rm = resolveModule
  check('同级模块', rm('pages/index/index.js', './x.js') === 'pages/index/x.js' && rm('pages/index/index.js', './x') === 'pages/index/x.js')
  check('上级模块', rm('pages/index/index.js', '../../services/dataService.js') === 'services/dataService.js')
  check('根目录模块', rm('app.js', './services/dataService.js') === 'services/dataService.js')
  check('路径里的 . 和 .. 被折叠', rm('a/b/c.js', './d/../e.js') === 'a/b/e.js')
  check('越出项目目录返回 null', rm('a/b.js', '../../../etc/passwd') === null && rm('a.js', '../../x.js') === null)
  check('非相对路径返回 null', rm('a/b.js', 'lodash') === null && rm('a/b.js', '/etc/passwd') === null)

  console.log('[真实项目编译]')
  const state = build()
  check('编译无问题', state.problems.length === 0, state.problems.join('; '))
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
  check('app.json 里的页面都有模板', app.pages.every(function (r) { return state.pages[r] && state.pages[r].template }))
  let leaked = []
  let missingDir = []
  let hasPlaceholder = false
  app.pages.forEach(function (route) {
    const src = fs.readFileSync(path.join(ROOT, route + '.wxml'), 'utf8')
    const json = JSON.stringify(state.pages[route].template)
    if (json.indexOf('<!--') >= 0) leaked.push(route + ' 注释')
    const used = wxml.placeholderClasses(src)
    const css = state.css[route]
    used.forEach(function (cls) {
      if (css.indexOf('.' + cls + '::placeholder') >= 0) hasPlaceholder = true
      else missingDir.push(route + ' ' + cls)
    })
    if (/[0-9]rpx/.test(css)) leaked.push(route + ' rpx')
    if (/(^|[ ,}])(view|text|image|button|input|textarea|picker|navigator|scroll-view|swiper|swiper-item)\s*[,{]/.test(css)) leaked.push(route + ' 标签选择器')
  })
  check('模板里没有残留注释', leaked.indexOf('pages/index/index 注释') === -1, leaked.join('; '))
  check('样式里没有残留 rpx 和标签选择器', leaked.length === 0, leaked.join('; '))
  check('页面用到的 placeholder-class 都有对应规则', missingDir.length === 0 && hasPlaceholder, missingDir.join('; '))
  check('app.wxss 的变量定义在每个页面的样式里', app.pages.every(function (r) { return state.css[r].indexOf('--color-primary') >= 0 }))
  check('共享样式只出现一次', state.css['pages/index/index'].split('.filter-row {').length === 2)
  check('页面专属样式在共享样式之后', state.css['pages/index/index'].indexOf('.search-entry') > state.css['pages/index/index'].indexOf('.goods-card'))

  const ids = Array.from(state.modules.keys())
  check('模块图包含 app.js、数据层和各页面', ['app.js', 'services/dataService.js', 'data/mockData.js', 'utils/searchUtil.js']
    .concat(app.pages.map(function (r) { return r + '.js' })).every(function (id) { return ids.indexOf(id) >= 0 }))
  check('没有打进项目外的模块', ids.every(function (id) {
    const abs = path.resolve(ROOT, id)
    return abs.startsWith(ROOT + path.sep) && fs.existsSync(abs)
  }), ids.join(','))
  check('脚本包是合法 JS', (function () {
    try { new Function(state.js); return true } catch (err) { return false }
  })())
  check('脚本包不含样式（样式单独下发）', state.js.indexOf('--color-primary') === -1)

  // 在沙箱里执行脚本包：只提供 App / Page 两个全局，其余走数据层的内存存储分支
  const sandbox = { console: console, setTimeout: setTimeout, clearTimeout: clearTimeout, Promise: Promise }
  sandbox.window = sandbox
  let appDef = null
  const pageDefs = []
  sandbox.App = function (def) { appDef = def }
  sandbox.Page = function (def) { pageDefs.push(def) }
  let bundleError = ''
  try {
    vm.runInNewContext(state.js, sandbox, { timeout: 5000 })
    const bundle = sandbox.__PREVIEW_BUNDLE
    // 小程序脚本通过调用 App() / Page() 注册，模块本身不导出，这里检查注册到的定义
    bundle.require('app.js')
    check('入口模块按绝对 ID 解析', !!appDef && !!appDef.globalData && appDef.globalData.ready === false && typeof appDef.onLaunch === 'function')
    bundle.app.pages.forEach(function (route) { bundle.require(route + '.js') })
    check('页面脚本按绝对 ID 解析', pageDefs.length === bundle.app.pages.length, pageDefs.length + ' / ' + bundle.app.pages.length)
    const ds = bundle.require('services/dataService.js')
    check('相对 require 可达数据层', typeof ds.listGoods === 'function' && ds === bundle.require('services/dataService.js'))
    const page = pageDefs.find(function (d) { return Array.isArray(d.data.districts) })
    check('页面脚本注册了页面定义', !!page && typeof page.onShow === 'function' && typeof page.onReachBottom === 'function')
    let threw = ''
    try { bundle.require('fs') } catch (err) { threw = err.message }
    check('入口上不存在的模块被拒绝', threw.indexOf('找不到模块 fs') >= 0, threw)
    const listed = await ds.init().then(function () { return ds.listGoods({ pageSize: 5 }) })
    check('打包后的数据层可运行（没有 wx 时走内存存储）', listed.items.length === 5 && listed.hasMore === true, listed.items.length)
  } catch (err) {
    bundleError = err.message
  }
  check('脚本包在沙箱里执行无异常', bundleError === '', bundleError)

  console.log('[HTTP 服务]')
  const preview = createServer({ watch: false, memoryDb: true, silentApiLog: true })
  const port = await listen(preview.server)
  try {
    const page = await request(port, '/')
    check('首页返回 HTML', page.status === 200 && /text\/html/.test(page.headers['content-type']) && page.body.toString('utf8').indexOf('wx-phone') >= 0)
    const health = await request(port, '/api/health')
    const healthJson = JSON.parse(health.body.toString('utf8'))
    check('挂载的后端健康检查返回 200', health.status === 200 && healthJson.ok === true && healthJson.mode === 'server')
    const bundle = await request(port, '/__preview/bundle.js')
    check('脚本包返回 JS', bundle.status === 200 && /javascript/.test(bundle.headers['content-type']) && bundle.body.length > 10000)
    check('脚本包不缓存', bundle.headers['cache-control'] === 'no-store')
    const styles = await request(port, '/__preview/styles.json')
    const styleMap = JSON.parse(styles.body.toString('utf8'))
    check('样式接口返回每个页面的样式', styles.status === 200 && /application\/json/.test(styles.headers['content-type']) &&
      app.pages.every(function (r) { return typeof styleMap[r] === 'string' && styleMap[r].indexOf('--color-primary') >= 0 }))
    const runtime = await request(port, '/__preview/runtime/shell.js')
    check('运行时脚本可访问', runtime.status === 200 && runtime.body.toString('utf8').indexOf('__preview') >= 0)
    const img = await request(port, '/images/tabbar/home.png')
    check('图片可访问且带 MIME', img.status === 200 && img.headers['content-type'] === 'image/png' && img.body.length > 100)
    const missing = await request(port, '/images/nope.png')
    check('不存在的图片返回 404', missing.status === 404)
    const head = await request(port, '/images/tabbar/home.png', { method: 'HEAD' })
    check('HEAD 请求没有正文', head.status === 200 && head.body.length === 0)
    const traversal = await request(port, '/..%2f..%2fWindows%2fwin.ini')
    check('路径穿越被拒绝', traversal.status === 404)
    const encoded = await request(port, '/images/%2e%2e/%2e%2e/Windows/win.ini')
    check('编码后的路径穿越被拒绝', encoded.status === 404)
    const source = await request(port, '/app.js')
    check('源码文件不对外提供', source.status === 404)
    const hidden = await request(port, '/.tmp_isbn/cookies.txt')
    check('隐藏目录不对外提供', hidden.status === 404)
    const outside = await request(port, '/__preview/runtime/../../server.js')
    check('运行时目录只提供白名单文件', outside.status === 404)
    const runtimeTraversal = await request(port, '/__preview/runtime/..%2fserver.js')
    check('运行时目录的编码穿越被拒绝', runtimeTraversal.status === 404)
    const foreign = await request(port, '/', { headers: { Host: 'evil.example.com' } })
    check('非本机 Host 被拒绝', foreign.status === 403)
    const post = await request(port, '/', { method: 'POST' })
    check('POST 被拒绝', post.status === 405)
    const nul = await request(port, '/images/%00.png')
    check('含空字节的路径被拒绝', nul.status === 400 || nul.status === 404)
  } finally {
    await new Promise(function (resolve) { preview.server.close(resolve) })
  }
}

/* ---------- 2. 临时工程：热重载 ---------- */

function writeFiles(dir, files) {
  Object.keys(files).forEach(function (rel) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, files[rel])
  })
}

async function testHotReload() {
  console.log('[热重载（临时工程）]')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-selftest-'))
  const base = {
    'app.json': JSON.stringify({
      pages: ['pages/home/home'],
      window: { navigationBarTitleText: 'T', backgroundColor: '#fff' },
      tabBar: { color: '#999', selectedColor: '#000', list: [{ pagePath: 'pages/home/home', text: '首页', iconPath: 'images/a.png', selectedIconPath: 'images/b.png' }] }
    }),
    'app.js': 'App({ globalData: { n: 1 } })',
    'app.wxss': 'page { --c: #111; }',
    'pages/home/home.json': '{"navigationBarTitleText":"首页"}',
    'pages/home/home.wxml': '<view class="box">{{title}}</view>',
    'pages/home/home.wxss': '.box { color: red; padding: 20rpx; }',
    'pages/home/home.js': "const d = require('../../data/x.js')\nPage({ data: { title: d.title } })",
    'data/x.js': "module.exports = { title: 'v1' }",
    'images/a.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
    'images/b.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  }
  writeFiles(dir, base)

  const preview = createServer({ root: dir, watch: true })
  const port = await listen(preview.server)
  const stream = await openEvents(port)
  try {
    await waitFor(function () { return stream.events.length > 0 }, 3000)
    check('连接后收到 hello', stream.events.length === 1 && stream.events[0].event === 'hello')
    const v1 = preview.state().version

    // 样式改动：只换样式表
    fs.writeFileSync(path.join(dir, 'pages/home/home.wxss'), '.box { color: blue; padding: 20rpx; }')
    const gotCss = await waitFor(function () { return stream.events.some(function (e) { return e.event === 'css' }) }, 4000)
    check('样式改动推送 css 事件', gotCss)
    check('样式改动不改变脚本版本', preview.state().version === v1)
    check('css 事件带着新样式', gotCss && stream.events[stream.events.length - 1].data.css['pages/home/home'].indexOf('blue') >= 0)
    check('rpx 已换算', preview.state().css['pages/home/home'].indexOf('calc(20 * var(--rpx))') >= 0)

    // 脚本改动：整页重载
    fs.writeFileSync(path.join(dir, 'data/x.js'), "module.exports = { title: 'v2' }")
    const gotReload = await waitFor(function () { return stream.events.some(function (e) { return e.event === 'reload' }) }, 4000)
    check('脚本改动推送 reload 事件', gotReload)
    check('脚本版本随之变化', preview.state().version !== v1)
    check('新模块内容已打包', preview.state().js.indexOf('v2') >= 0)

    // 模板改动：整页重载
    const before = stream.events.length
    fs.writeFileSync(path.join(dir, 'pages/home/home.wxml'), '<view class="box">{{title}}!</view>')
    const gotTemplate = await waitFor(function () { return stream.events.length > before }, 4000)
    check('模板改动推送 reload 事件', gotTemplate && stream.events[stream.events.length - 1].event === 'reload')

    // 无关文件、语法错误、坏 JSON
    const stable = stream.events.length
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello')
    await new Promise(function (r) { setTimeout(r, 400) })
    check('无关文件改动不触发推送', stream.events.length === stable)

    fs.writeFileSync(path.join(dir, 'pages/home/home.js'), 'Page({ data: { title: ')
    await waitFor(function () { return stream.events.length > stable }, 4000)
    check('脚本语法错误时照常推送重载，由页面显示错误', stream.events.length > stable && preview.state().js.indexOf('语法错误') >= 0)

    fs.writeFileSync(path.join(dir, 'pages/home/home.json'), '{ bad json')
    await waitFor(function () { return preview.state().problems.length > 0 }, 4000)
    check('页面 JSON 解析失败被记录为问题', preview.state().problems.some(function (p) { return p.indexOf('home.json') >= 0 }))

    // 一次写入多个文件只推送一次
    fs.writeFileSync(path.join(dir, 'pages/home/home.json'), '{"navigationBarTitleText":"首页"}')
    await waitFor(function () {
      const last = stream.events[stream.events.length - 1]
      return preview.state().problems.length === 0 &&
        last && last.event === 'reload' && last.data && last.data.version === preview.state().version
    }, 4000)
    const count = stream.events.length
    writeFiles(dir, {
      'pages/home/home.wxss': '.box { color: green; }',
      'pages/home/home.wxml': '<view class="box">{{title}}?</view>'
    })
    await waitFor(function () { return stream.events.length > count }, 4000)
    await new Promise(function (r) { setTimeout(r, 500) })
    check('连续改动合并成一次推送', stream.events.length === count + 1, stream.events.length - count)
  } finally {
    stream.close()
    await new Promise(function (resolve) { preview.server.close(resolve) })
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function main() {
  await testProject()
  await testHotReload()
  console.log('\n' + (failed ? failed + ' 项未通过' : '全部通过'))
  process.exit(failed ? 1 : 0)
}

main().catch(function (err) {
  console.error('自测异常', err)
  process.exit(2)
})
