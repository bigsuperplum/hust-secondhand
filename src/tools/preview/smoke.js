'use strict'
// 浏览器冒烟测试：node tools/preview/smoke.js [--keep] [--shots <目录>] [--port <端口>]
//
// 用无头 Chrome（DevTools 协议，Node 22+ 自带 WebSocket）打开预览服务，把六个页面按验收流程走一遍：
// 广场筛选与排序、搜索（拼音首字母 / 联想）、专业配书、商品详情（收藏 / 复制联系方式 / 大图预览）、
// 发布（模拟扫码 / 批量发教材 / 手动发布）、我的、校园认证，最后验证热重载。
// 断言不写死数字：界面上的数量和顺序都与页面用到的同一个数据层实例交叉核对。
//
// 默认在临时目录里启动预览服务和浏览器，结束后删除，不改动项目文件。
// 截图写到系统临时目录下的 hust-preview-shots（脚本不会删除它），用 --shots 指定其他目录。
// --keep 目前没有额外作用，保留是为了不破坏已有的调用方式。

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { createServer, ROOT } = require('./server.js')

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean)

const args = process.argv.slice(2)
const KEEP = args.includes('--keep')
const shotsArg = args.indexOf('--shots')
const portArg = args.indexOf('--port')

let failed = 0
const failures = []
function check(name, cond, detail) {
  if (cond) {
    console.log('  ok   ' + name)
  } else {
    failed++
    failures.push(name)
    const text = detail === undefined ? '' : '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))
    console.log('  FAIL ' + name + text)
  }
}
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms) }) }

function findChrome() {
  const found = CHROME_CANDIDATES.find(function (p) { return fs.existsSync(p) })
  if (!found) throw new Error('找不到 Chrome 或 Edge，请用环境变量 CHROME_PATH 指定浏览器路径')
  return found
}

// 把小程序源码复制到临时目录（热重载测试改的是副本，不动项目文件）
function copyProject(dest) {
  ;['app.js', 'app.json', 'app.wxss', 'pages', 'data', 'services', 'utils', 'styles', 'images'].forEach(function (name) {
    const src = path.join(ROOT, name)
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dest, name), { recursive: true })
  })
}

/* ---------- 极简 CDP 客户端 ---------- */

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = []
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      } else if (msg.method) {
        this.listeners.forEach(function (fn) { fn(msg) })
      }
    })
  }
  static connect(url) {
    return new Promise(function (resolve, reject) {
      const ws = new WebSocket(url)
      ws.addEventListener('open', function () { resolve(new Cdp(ws)) })
      ws.addEventListener('error', function () { reject(new Error('无法连接浏览器调试端口：' + url)) })
    })
  }
  send(method, params) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve, reject: reject })
      this.ws.send(JSON.stringify({ id: id, method: method, params: params || {} }))
    })
  }
  on(fn) { this.listeners.push(fn) }
  close() { this.ws.close() }
}

async function fetchJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(url + ' -> ' + res.status)
  return res.json()
}

async function waitFor(fn, timeout, label) {
  const start = Date.now()
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() - start > timeout) throw new Error('等待超时：' + (label || ''))
    await sleep(60)
  }
}

/* ---------- 页面驱动 ---------- */

class Page {
  constructor(cdp, shotDir) {
    this.cdp = cdp
    this.shotDir = shotDir
    this.consoleErrors = []
    this.shotIndex = 0
  }

  // 在页面里执行表达式并取回可序列化的结果
  async eval(expression) {
    const res = await this.cdp.send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      const d = res.exceptionDetails
      throw new Error('页面脚本异常：' + ((d.exception && d.exception.description) || d.text))
    }
    return res.result.value
  }

  // 条件统一转成布尔值：表达式若返回 DOM 元素，按值取回时浏览器会拒绝序列化
  async waitFor(expression, timeout, label) {
    return waitFor(() => this.eval('!!(' + expression + ')'), timeout || 4000, label || expression)
  }

  // 每次都从空白页开始，保证是一个全新的文档（只改 hash 不会重新加载页面）
  async goto(url) {
    await this.cdp.send('Page.navigate', { url: 'about:blank' })
    await this.waitFor('location.href === "about:blank" && document.readyState === "complete"', 8000, '空白页')
    await this.cdp.send('Page.navigate', { url: url })
    await this.waitFor('document.documentElement.getAttribute("data-preview-ready") === "1"', 8000, '预览启动')
  }

  async reload() {
    await this.cdp.send('Page.reload', {})
    await this.waitFor('document.documentElement.getAttribute("data-preview-ready") === "1"', 8000, '预览启动')
  }

  // 清空模拟的本地缓存并重置后端演示库后回到首页：与点“重置演示数据”再回到广场的效果相同
  async resetData(url) {
    await this.eval('fetch("/api/dev/reset",{method:"POST"}).catch(function(){})')
    await this.eval('localStorage.removeItem("__preview_store__")')
    await this.goto(url)
  }

  async rect(selector, index) {
    return this.eval('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];' +
      'if(!e)return null;e.scrollIntoView({block:"nearest",inline:"nearest"});var r=e.getBoundingClientRect();' +
      'return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}})()')
  }

  // 真实鼠标事件：会走 hover-class 和事件冒泡
  async mouse(x, y) {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x, y: y, button: 'left', clickCount: 1 })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x, y: y, button: 'left', clickCount: 1 })
    await sleep(120)
  }

  async click(selector, index) {
    const box = await this.rect(selector, index)
    if (!box || !box.w || !box.h) throw new Error('点不到元素：' + selector + '[' + (index || 0) + ']')
    await this.mouse(box.x, box.y)
  }

  async pressStart(selector, index) {
    const box = await this.rect(selector, index)
    if (!box || !box.w || !box.h) throw new Error('点不到元素：' + selector + '[' + (index || 0) + ']')
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    await sleep(80)
  }

  async pressEnd(selector, index) {
    const box = await this.rect(selector, index)
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
    await sleep(120)
  }

  // 点第 n 个文本恰为 text 的叶子元素；root 默认是页面，'ui' 表示弹层
  async clickText(text, index, root) {
    const scope = root === 'ui' ? '#wx-ui-layer' : (root || '#wx-body')
    const found = await this.eval('(function(){var root=document.querySelector(' + JSON.stringify(scope) + ');var want=' + JSON.stringify(text) + ';var list=[].slice.call(root.querySelectorAll("*"))' +
      '.filter(function(e){return e.children.length===0&&e.textContent.trim()===want&&e.getBoundingClientRect().width>0});' +
      'var e=list[' + (index || 0) + '];if(!e)return null;e.scrollIntoView({block:"nearest",inline:"nearest"});var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height,count:list.length}})()')
    if (!found) throw new Error('找不到文字为“' + text + '”的元素（' + scope + '）')
    await this.mouse(found.x, found.y)
  }

  async clickSheetItem(text) {
    const found = await this.eval('(function(){var e=[].filter.call(document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item"),function(x){return x.textContent===' + JSON.stringify(text) + '})[0];' +
      'if(!e)return null;e.scrollIntoView({block:"nearest",inline:"nearest"});var r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}})()')
    if (!found) throw new Error('选择器里没有“' + text + '”')
    await this.mouse(found.x, found.y)
  }

  async type(selector, text, index) {
    const ok = await this.eval('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];' +
      'if(!e)return false;e.focus();try{e.setSelectionRange(e.value.length,e.value.length)}catch(err){}return document.activeElement===e})()')
    if (!ok) throw new Error('无法聚焦输入框：' + selector)
    for (const ch of text) {
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch })
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
    }
    await sleep(60)
  }

  // 选中全部内容后替换成 text（相当于全选再输入）
  async replace(selector, text, index) {
    const ok = await this.eval('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];' +
      'if(!e)return false;e.focus();e.setSelectionRange(0,e.value.length);return document.activeElement===e})()')
    if (!ok) throw new Error('无法聚焦输入框：' + selector)
    await this.cdp.send('Input.insertText', { text: text })
    await sleep(60)
  }

  async pressEnter() {
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' })
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await sleep(120)
  }

  async scrollToBottom() {
    await this.eval('(function(){var b=document.getElementById("wx-body");b.scrollTop=b.scrollHeight})()')
    await sleep(250)
  }

  async scrollTop() {
    await this.eval('document.getElementById("wx-body").scrollTop = 0')
    await sleep(100)
  }

  // 默认只截手机框（2 倍清晰度）；传 { full: true } 截整个浏览器窗口
  async shot(name, options) {
    this.shotIndex++
    const file = path.join(this.shotDir, String(this.shotIndex).padStart(2, '0') + '-' + name + '.png')
    const params = { format: 'png' }
    if (!(options && options.full)) {
      const box = await this.eval('(function(){var r=document.getElementById("wx-phone").getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height}})()')
      params.clip = { x: Math.max(0, box.x - 10), y: Math.max(0, box.y - 10), width: box.width + 20, height: box.height + 20, scale: 2 }
    }
    const res = await this.cdp.send('Page.captureScreenshot', params)
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'))
    return file
  }

  errors() {
    return this.eval('window.__preview.errors.map(function(e){return {kind:e.kind,page:e.page||"",hook:e.hook||"",message:e.message||"",code:e.code||""}})')
  }
}

/* ---------- 主流程 ---------- */

async function main() {
  if (typeof WebSocket === 'undefined') throw new Error('需要 Node 22 或更高版本（自带 WebSocket）')
  const chrome = findChrome()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hust-preview-smoke-'))
  const shotDir = shotsArg >= 0 && args[shotsArg + 1] ? path.resolve(args[shotsArg + 1]) : path.join(os.tmpdir(), 'hust-preview-shots')
  fs.mkdirSync(shotDir, { recursive: true })
  const profile = path.join(tmp, 'profile')

  const preview = createServer({ watch: false, memoryDb: true, verifyCooldownMs: 0, silentApiLog: true })
  const wantedPort = portArg >= 0 && args[portArg + 1] ? parseInt(args[portArg + 1], 10) || 0 : 0
  await new Promise(function (resolve, reject) {
    preview.server.once('error', reject)
    preview.server.listen(wantedPort, '127.0.0.1', resolve)
  })
  const base = 'http://127.0.0.1:' + preview.server.address().port + '/'

  const chromeProc = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--remote-debugging-port=0', '--remote-allow-origins=*',
    '--user-data-dir=' + profile, '--window-size=1100,760', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  let cdp = null
  try {
    // Chrome 把调试端口写在 profile 的 DevToolsActivePort 文件里
    const portFile = path.join(profile, 'DevToolsActivePort')
    await waitFor(function () { return fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0].trim() }, 15000, '浏览器启动')
    const debugPort = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim()
    const targets = await fetchJson('http://127.0.0.1:' + debugPort + '/json/list')
    const target = targets.find(function (t) { return t.type === 'page' })
    cdp = await Cdp.connect(target.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false })

    const page = new Page(cdp, shotDir)
    cdp.on(function (msg) {
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails
        page.consoleErrors.push((d.exception && d.exception.description) || d.text)
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        page.consoleErrors.push(msg.params.args.map(function (a) { return a.value || a.description || '' }).join(' '))
      }
    })

    try {
      await run(page, base)
    } catch (err) {
      // 浏览器连接还活着时收集现场：运行错误、页面状态、截图
      try {
        console.error('页面运行错误：' + JSON.stringify(await page.errors(), null, 2))
        const state = await page.eval('(function(){var p=window.__preview&&window.__preview.currentPage();' +
          'var body=document.getElementById("wx-body");' +
          'return {route:p?p.route:null,stack:window.__preview?window.__preview.stack():null,' +
          'data:p?JSON.stringify(p.instance.data).slice(0,700):null,' +
          'bodyHtml:body?body.innerHTML.slice(0,1500):null}})()')
        console.error('页面状态：' + JSON.stringify(state, null, 2))
        console.error('失败截图：' + await page.shot('failure', { full: true }))
      } catch (diagErr) {
        console.error('诊断失败：' + diagErr.message)
      }
      throw err
    }

    const errors = await page.errors()
    check('整个流程没有运行错误', errors.length === 0, errors)
    check('控制台没有未捕获异常', page.consoleErrors.length === 0, page.consoleErrors.slice(0, 5))
  } finally {
    if (cdp) cdp.close()
    chromeProc.kill()
    await sleep(400)
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (err) { /* 浏览器退出前目录被占用时忽略 */ }
    preview.server.closeAllConnections()
    await new Promise(function (resolve) { preview.server.close(resolve) })
  }

  console.log('\n截图目录：' + shotDir + (KEEP ? '' : '（可删除）'))
  if (failed) {
    console.log(failed + ' 项未通过：' + failures.join('；'))
    process.exit(1)
  }
  console.log('全部通过')
}

async function run(page, base) {
  const ev = function (expr) { return page.eval(expr) }
  const css = function (selector, prop, index) {
    return ev('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];if(!e)return null;return getComputedStyle(e).getPropertyValue(' + JSON.stringify(prop) + ')})()')
  }
  const style = function (selector, prop, index) {
    return ev('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];if(!e)return null;var s=getComputedStyle(e);return {v:s.getPropertyValue(' + JSON.stringify(prop) + '),w:s.width,h:s.height,color:s.color,bg:s.backgroundColor,radius:s.borderRadius,display:s.display,fit:s.objectFit,pos:s.position}})()')
  }
  const text = function (selector, index) {
    return ev('(function(){var e=document.querySelectorAll(' + JSON.stringify(selector) + ')[' + (index || 0) + '];return e?e.textContent.trim():null})()')
  }
  const texts = function (selector) {
    return ev('[].map.call(document.querySelectorAll(' + JSON.stringify(selector) + '),function(e){return e.textContent.trim()})')
  }
  const count = function (selector) { return ev('document.querySelectorAll(' + JSON.stringify(selector) + ').length') }
  const exists = function (selector) { return ev('!!document.querySelector(' + JSON.stringify(selector) + ')') }
  const route = function () { return ev('window.__preview.currentPage().route') }
  const stackDepth = function () { return ev('window.__preview.stack().length') }
  const data = function (path) { return ev('window.__preview.currentPage().instance.data' + path) }
  const tab = function (i) { return ev('document.querySelectorAll("#wx-tabbar .wx-tabbar-item")[' + i + '].click()') }
  const stats = function () { return ev('[].map.call(document.querySelectorAll("#wx-body .stat-num"),function(e){return e.textContent}).join(",")') }
  // 页面用到的同一个数据层实例（模块缓存相同），用它核对界面上的数量和顺序
  const ds = function (code) { return ev('window.__PREVIEW_BUNDLE.require("services/dataService.js").' + code) }
  const consts = function (name) { return ev('window.__PREVIEW_BUNDLE.require("data/constants.js")[' + JSON.stringify(name) + ']') }
  const titlesOf = function (code) { return ds(code + '.then(function(r){return r.items.map(function(g){return g.title})})') }
  const waitRoute = function (r) { return page.waitFor('window.__preview.currentPage().route === ' + JSON.stringify(r), 5000, '进入 ' + r) }
  const waitTotal = function (n) { return page.waitFor('window.__preview.currentPage().instance.data.total === ' + n, 5000, '数量变为 ' + n) }
  const waitToast = function (substr) {
    return page.waitFor('(function(){var t=document.querySelector("#wx-ui-layer .wx-toast");return !!(t&&!t.hidden&&t.textContent.indexOf(' + JSON.stringify(substr) + ')>=0)})()', 4000, '提示“' + substr + '”')
  }

  /* ---------- 启动与外壳 ---------- */
  console.log('[启动]')
  await page.goto(base)
  await page.waitFor('document.querySelectorAll("#wx-body .goods-card").length >= 6', 5000, '首页商品卡片')
  check('页面样式已送达浏览器', (await ev('document.getElementById("wx-page-css").textContent.length')) > 5000)
  check('首页渲染出商品卡片', (await count('#wx-body .goods-card')) >= 6)
  check('导航栏标题', (await text('#wx-nav-title')) === '广场')
  check('tabBar 三项且当前高亮广场', (await count('#wx-tabbar .wx-tabbar-item')) === 3 &&
    (await ev('document.querySelector("#wx-tabbar .wx-tabbar-item-active span").textContent')) === '广场')
  check('只有一层页面时不显示返回按钮', await ev('document.getElementById("wx-nav-back").hidden'))
  check('页面按钮只有三个 tab 标为 tab', (await ev('[].map.call(document.querySelectorAll("#dev-links button"),function(b){return b.textContent.indexOf("（非 tab）")<0}).join(",")')) === 'true,true,true,false,false,false')
  const tabbar = await style('#wx-tabbar', 'height')
  check('tabBar 高度 49px', tabbar.h === '49px', tabbar)
  const capsule = await style('#wx-nav-capsule', 'border-radius')
  check('右上角胶囊是圆角', parseFloat(capsule.radius) > 0, capsule)
  const nav = await style('#wx-nav', 'background-color')
  check('导航栏背景取自 app.json', nav.bg === 'rgb(246, 247, 249)', nav)
  const chip = await style('#wx-body .chip', 'border-radius')
  check('rpx 已换算（胶囊圆角远大于 100px）', parseFloat(chip.radius) > 100, chip)
  const cover = await style('#wx-body .goods-cover', 'object-fit')
  check('image mode=aspectFill → object-fit: cover', cover.fit === 'cover', cover)
  check('商品卡片里的价格是橙色', (await css('#wx-body .goods-card .price', 'color')) === 'rgb(249, 115, 22)')
  await page.waitFor('[].every.call(document.querySelectorAll("#wx-body img"),function(i){return i.complete&&i.naturalWidth>0})', 5000, '图片加载')
  check('图片全部加载成功', true)
  check('页面在手机框内（不溢出到外壳）', await ev('(function(){var r=document.querySelector("#wx-body .page").getBoundingClientRect();var f=document.getElementById("wx-frame").getBoundingClientRect();return r.width<=f.width+0.5&&r.left>=f.left-0.5})()'))
  check('瀑布流两列', (await count('#wx-body .waterfall > .column')) === 2)
  check('片区胶囊横向排成一行且可横滑', await ev('(function(){var s=document.querySelector("#wx-body .filter-scroll");var tops=[].map.call(s.querySelectorAll(".chip"),function(c){return c.offsetTop});return s.scrollWidth>s.clientWidth&&tops.every(function(t){return t===tops[0]})})()'))
  await page.shot('index')

  /* ---------- 广场：筛选、排序、加载更多 ---------- */
  console.log('[广场]')
  check('前端已连通真实 Node.js 后端', (await ds('getMode()')) === 'remote', await ds('getMode()'))
  check('首页已移除专业配书入口', !(await exists('#wx-body .match-entry')))
  const districtChips = await texts('#wx-body .filter-row:first-child .chip')
  check('首页片区选项为 全部/紫菘/韵苑/西区/东区/南区',
    JSON.stringify(districtChips) === JSON.stringify(['全部', '紫菘', '韵苑', '西区', '东区', '南区']), districtChips)
  const totalAll = await data('.total')
  const dsAll = await ds('listGoods({ pageSize: 1 }).then(function(r){return r.total})')
  check('首页数量与数据层一致', totalAll === dsAll && totalAll >= 25, [totalAll, dsAll])
  const yunyuan = await ds('listGoods({ district: "韵苑", pageSize: 1 }).then(function(r){return r.total})')
  await page.click('#wx-body .filter-row .chip', 2)
  await waitTotal(yunyuan)
  check('按片区筛选后数量减少', yunyuan > 0 && yunyuan < totalAll, yunyuan + ' / ' + totalAll)
  check('筛选后卡片全部是韵苑', await ev('[].every.call(document.querySelectorAll("#wx-body .goods-card"),function(c){return c.querySelector(".tag-primary").textContent==="韵苑"})'))
  check('激活的胶囊有高亮样式', (await css('#wx-body .chip-active', 'background-color')) === 'rgb(37, 99, 235)')
  await page.click('#wx-body .filter-row:nth-child(2) .chip', 1)
  const combo = await ds('listGoods({ district: "韵苑", category: "教材资料", pageSize: 1 }).then(function(r){return r.total})')
  await waitTotal(combo)
  check('片区 + 分类同时生效', combo > 0 && combo <= yunyuan, combo)
  await page.click('#wx-body .sort-item', 1)
  await page.waitFor('window.__preview.currentPage().instance.data.sort === "price_asc"', 4000, '排序')
  const expected = await ds('listGoods({ district: "韵苑", category: "教材资料", sort: "price_asc", pageSize: 10 }).then(function(r){return r.items.map(function(g){return g.price})})')
  await page.waitFor('document.querySelectorAll("#wx-body .goods-card").length === ' + expected.length, 4000, '排序结果')
  // 卡片分左右两列展示，预期顺序是数据层结果按奇偶下标分到两列
  const shown = await ev('[].map.call(document.querySelectorAll("#wx-body .waterfall > .column"),function(col){return [].map.call(col.querySelectorAll(".goods-card .price"),function(p){return parseFloat(p.textContent.replace("¥",""))})})')
  const expectCols = [expected.filter(function (_, i) { return i % 2 === 0 }), expected.filter(function (_, i) { return i % 2 === 1 })]
  check('价格升序与数据层逐项一致', JSON.stringify(shown) === JSON.stringify(expectCols), [shown, expectCols])
  await page.shot('index-filtered')
  await page.click('#wx-body .result-reset')
  await waitTotal(totalAll)
  // “清空筛选”只清片区和分类，排序保持不变；这里把排序也恢复成“最新发布”
  await page.click('#wx-body .sort-item', 0)
  await page.waitFor('window.__preview.currentPage().instance.data.sort === "newest"', 4000, '恢复排序')
  const newestTop = await titlesOf('listGoods({ sort: "newest", pageSize: 1 })')
  await page.waitFor('document.querySelector("#wx-body .goods-card .goods-title").textContent === ' + JSON.stringify(newestTop[0]), 4000, '最新发布')
  check('清空筛选后恢复全部（最新发布）', (await count('#wx-body .goods-card')) === 10 && (await text('#wx-body .goods-card .goods-title', 0)) === newestTop[0])

  await page.scrollToBottom()
  await page.waitFor('document.querySelectorAll("#wx-body .goods-card").length === 20', 4000, '触底加载')
  check('触底加载第二页', (await count('#wx-body .goods-card')) === 20)
  await page.scrollToBottom()
  await page.waitFor('document.querySelectorAll("#wx-body .goods-card").length === ' + totalAll, 4000, '第三页')
  check('加载到最后一页', (await count('#wx-body .goods-card')) === totalAll)
  check('列表底部提示', (await text('#wx-body .list-foot')) === '没有更多了')
  check('分列均衡（左列不少于右列）', await ev('document.querySelectorAll("#wx-body .column")[0].children.length >= document.querySelectorAll("#wx-body .column")[1].children.length'))

  /* ---------- 搜索：拼音首字母、联想、结果 ---------- */
  console.log('[搜索]')
  await page.scrollTop()
  await page.click('#wx-body .search-entry')
  await waitRoute('pages/search/search')
  check('搜索页栈深 2', (await stackDepth()) === 2)
  check('搜索页标题为“搜索”且已移除专业配书标签', (await text('#wx-nav-title')) === '搜索' && !(await exists('#wx-body .mode-tabs')))
  check('有上一页时显示返回按钮', await ev('!document.getElementById("wx-nav-back").hidden'))
  check('非 tab 页隐藏 tabBar', await ev('document.getElementById("wx-tabbar").hidden'))
  check('未输入时显示热门搜索', (await text('#wx-body .search-tip')).indexOf('dw') >= 0)
  check('输入框已自动聚焦', await ev('document.activeElement && document.activeElement.classList.contains("search-input")'))
  const ph = await ev('getComputedStyle(document.querySelector("#wx-body .search-input"),"::placeholder").color')
  check('placeholder 样式生效', ph === 'rgb(156, 163, 175)', ph)
  await page.shot('search-idle')

  await page.type('#wx-body .search-input', 'dw')
  await page.waitFor('document.querySelectorAll("#wx-body .suggest-row").length > 0', 4000, '联想')
  const sug = await ds('suggest("dw").then(function(r){return {textbooks:r.textbooks.map(function(b){return b.title}),goods:r.goods.map(function(g){return g.title})}})')
  const sections = await ev('[].map.call(document.querySelectorAll("#wx-body .card.section"),function(sec){return {title:sec.querySelector(".section-title").textContent,rows:[].map.call(sec.querySelectorAll(".suggest-row .suggest-title"),function(e){return e.textContent})}})')
  check('联想教材与数据层一致', sections[0] && sections[0].title === '教材' && JSON.stringify(sections[0].rows) === JSON.stringify(sug.textbooks), sections)
  check('联想商品与数据层一致', sections[1] && sections[1].title === '商品' && JSON.stringify(sections[1].rows) === JSON.stringify(sug.goods), sections)
  check('dw 联想出上册、下册、实验', sug.textbooks.length === 3 && sug.textbooks[0].indexOf('上册') >= 0 &&
    sug.textbooks[1].indexOf('下册') >= 0 && sug.textbooks[2].indexOf('实验') >= 0, sug.textbooks)
  check('输入框内容与数据一致', (await ev('document.querySelector("#wx-body .search-input").value')) === 'dw')
  await page.shot('search-suggest')
  await page.pressEnter()
  await page.waitFor('window.__preview.currentPage().instance.data.view === "result" && document.querySelectorAll("#wx-body .result-item").length > 0', 4000, '搜索结果')
  const dwTitles = await titlesOf('listGoods({ keyword: "dw", pageSize: 10 })')
  check('dw 搜索结果与数据层一致', JSON.stringify(await texts('#wx-body .result-title')) === JSON.stringify(dwTitles), dwTitles)
  check('dw 依次是上册、下册、实验', dwTitles.length === 3 && dwTitles[0].indexOf('上册') >= 0 &&
    dwTitles[1].indexOf('下册') >= 0 && dwTitles[2].indexOf('实验') >= 0, dwTitles)
  check('搜索历史已记录', (await data('.history[0]')) === 'dw')
  await page.shot('search-result')

  await page.click('#wx-body .search-clear')
  await page.waitFor('window.__preview.currentPage().instance.data.view === "idle"', 4000, '清空输入')
  check('清空后回到历史 + 热门', (await count('#wx-body .tag-cloud .chip')) === (await data('.history.length')) + (await data('.hotKeywords.length')), await count('#wx-body .tag-cloud .chip'))
  await page.clickText('高数')
  await page.waitFor('window.__preview.currentPage().instance.data.view === "result" && document.querySelectorAll("#wx-body .result-item").length > 0', 4000, '高数结果')
  const gs = await titlesOf('listGoods({ keyword: "高数", pageSize: 10 })')
  check('点击热门词“高数”出结果', gs.length > 0 && gs[0].indexOf('高等数学') === 0 &&
    JSON.stringify(await texts('#wx-body .result-title')) === JSON.stringify(gs), gs)

  await page.type('#wx-body .search-input', '上')
  await page.waitFor('window.__preview.currentPage().instance.data.keyword === "高数上"', 4000, '继续输入')
  const afterType = await ev('(function(){var e=document.querySelector("#wx-body .search-input");return {value:e.value,start:e.selectionStart,active:document.activeElement===e}})()')
  check('连续输入不丢焦点、不丢字', afterType.value === '高数上' && afterType.active && afterType.start === 3, afterType)

  // 清空后再搜“高数”并按片区“韵苑”筛选，进入商品详情验证返回后筛选状态保留
  const user = await ds('getUser()')
  const majors = await consts('MAJORS')
  await page.click('#wx-body .search-clear')
  await page.waitFor('window.__preview.currentPage().instance.data.view === "idle"', 4000, '清空再搜')
  await page.clickText('高数')
  await page.waitFor('window.__preview.currentPage().instance.data.view === "result" && document.querySelectorAll("#wx-body .result-item").length > 0', 4000, '高数结果')
  await page.click('#wx-body .wx-page:not([hidden]) .filter-row .chip', 2)
  await page.waitFor('window.__preview.currentPage().instance.data.district === "韵苑" && document.querySelectorAll("#wx-body .wx-page:not([hidden]) .result-item").length === 1', 4000, '搜索页按韵苑筛选')

  /* ---------- 详情 ---------- */
  console.log('[详情]')
  await page.click('#wx-body .result-item', 0)
  await page.waitFor('window.__preview.currentPage().route === "pages/detail/detail" && document.querySelector("#wx-body .detail-title")', 4000, '进入详情')
  check('详情页栈深 3', (await stackDepth()) === 3)
  check('详情页标题', (await text('#wx-nav-title')) === '商品详情')
  const goodsId = await ev('window.__preview.currentPage().options.id')
  const goods = await ds('getGoods(' + JSON.stringify(goodsId) + ')')
  check('详情标题与数据层一致', (await text('#wx-body .detail-title')) === goods.title)
  check('详情价格与数据层一致', (await text('#wx-body .detail-price')) === '¥' + goods.price)
  check('详情页展示多个配送标签', JSON.stringify(await texts('#wx-body .detail-tags .tag-price')) === JSON.stringify(goods.pickupNotes), await texts('#wx-body .detail-tags .tag-price'))
  check('底部操作栏固定在手机框底部', await ev('(function(){var bar=document.querySelector("#wx-body .bottom-bar").getBoundingClientRect();var f=document.getElementById("wx-frame").getBoundingClientRect();return Math.abs(bar.bottom-f.bottom)<1&&bar.height>40})()'))
  check('固定定位没有跑到浏览器窗口底部', await ev('document.querySelector("#wx-body .bottom-bar").getBoundingClientRect().bottom < window.innerHeight'))
  check('轮播页数等于图片数', (await count('#wx-body .wx-swiper-item')) === goods.images.length)
  check('指示点数量与图片数一致', (await count('#wx-body .wx-swiper-dot')) === (goods.images.length > 1 ? goods.images.length : 0), goods.images.length)
  check('轮播图片填满', (await style('#wx-body .gallery-image', 'height')).h === (await style('#wx-body .gallery', 'height')).h)
  check('卖家认证徽章与数据层一致', (await exists('#wx-body .seller .badge-verified')) === !!goods.isVerified)
  check('不是自己的商品时显示“我想要”', (await text('#wx-body .bar-main')) === '我想要')
  await page.shot('detail')
  const favBefore = await data('.favorited')
  await page.click('#wx-body .bar-action', 0)
  await page.waitFor('window.__preview.currentPage().instance.data.favorited === ' + (!favBefore), 4000, '收藏')
  check('收藏状态切换', (await text('#wx-body .bar-action .wx-text', 0)) === (!favBefore ? '已收藏' : '收藏'))
  check('收藏写入数据层', (await ds('isFavorite(' + JSON.stringify(goodsId) + ')')) === !favBefore)

  await page.clickText('我想要')
  await page.waitFor('document.querySelector("#wx-body .sheet")', 4000, '联系方式弹层')
  check('联系方式弹层出现', (await text('#wx-body .sheet-title')) === '联系卖家')
  check('弹层是固定定位', (await style('#wx-body .sheet', 'position')).pos === 'fixed')
  check('联系方式与数据层一致', (await texts('#wx-body .contact-value')).join(',') === [goods.sellerContact.wechat, goods.sellerContact.qq].filter(Boolean).join(','))
  await page.shot('detail-contact')

  // 复制：正常路径、剪贴板被拒时退回 execCommand、两者都失败
  await ev('(function(){window.__clip=[];Object.defineProperty(navigator,"clipboard",{value:{writeText:function(t){window.__clip.push(t);return Promise.resolve()}},configurable:true})})()')
  await page.click('#wx-body .contact-row', 0)
  await waitToast('已复制')
  check('复制微信号', (await text('#wx-ui-layer .wx-toast-text')) === '微信号已复制' && (await ev('window.__clip[0]')) === goods.sellerContact.wechat)
  await ev('(function(){window.__exec=[];Object.defineProperty(navigator,"clipboard",{value:{writeText:function(){return Promise.reject(new Error("denied"))}},configurable:true});' +
    'document.execCommand=function(cmd){var ta=document.querySelector("textarea[style*=fixed]");window.__exec.push(cmd,ta?ta.value:null);return true}})()')
  await page.click('#wx-body .contact-row', 1)
  await waitToast('QQ 号已复制')
  check('剪贴板被拒时退回 execCommand', JSON.stringify(await ev('window.__exec')) === JSON.stringify(['copy', goods.sellerContact.qq]))
  await ev('document.execCommand = function(){return false}')
  await page.click('#wx-body .contact-row', 0)
  await waitToast('复制失败')
  check('两条路径都失败时提示手动输入', (await text('#wx-ui-layer .wx-toast-text')) === '复制失败，请手动输入')
  await page.click('#wx-body .sheet-close')
  await page.waitFor('!document.querySelector("#wx-body .sheet")', 4000, '关闭弹层')

  await page.click('#wx-body .gallery-image')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-preview")', 4000, '大图预览')
  check('点击轮播图打开大图预览', (await ev('document.querySelector("#wx-ui-layer .wx-preview-image").getAttribute("src")')) === goods.images[0])
  await page.click('#wx-ui-layer .wx-preview-image')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-preview")', 4000, '关闭预览')

  await page.click('#wx-nav-back')
  await waitRoute('pages/search/search')
  check('返回后搜索页仍保持筛选状态', (await data('.searchedKeyword')) === '高数' && (await data('.district')) === '韵苑')
  check('返回后栈深 2', (await stackDepth()) === 2)

  /* ---------- 发布：普通用户隐藏模拟扫码 / 管理员可用模拟扫码 ---------- */
  console.log('[发布]')
  await tab(0)
  await waitRoute('pages/index/index')
  check('switchTab 后栈深 1', (await stackDepth()) === 1)
  check('广场仍是全量列表', (await count('#wx-body .goods-card')) === totalAll)
  await page.scrollToBottom()
  const savedScroll = await ev('document.getElementById("wx-body").scrollTop')
  await tab(1)
  await waitRoute('pages/publish/publish')
  check('发布页标题', (await text('#wx-nav-title')) === '发布')
  check('发布页 tab 高亮', (await ev('document.querySelector("#wx-tabbar .wx-tabbar-item-active span").textContent')) === '发布')
  const hasSimBtn = function () {
    return ev('[].some.call(document.querySelectorAll("#wx-body .scan-btn"),function(b){return b.textContent.indexOf("模拟扫码")>=0})')
  }
  check('普通用户不显示“模拟扫码填入”按钮', (await data('.isAdmin')) === false && !(await hasSimBtn()))
  await page.shot('publish-scan-user')

  // 切换为管理员：模拟扫码按钮立即出现，校验菜单、取消、未收录、无效条码
  await page.click('#dev-role')
  await page.waitFor('window.__preview.currentPage().instance.data.isAdmin === true', 4000, '切换管理员')
  check('管理员显示“模拟扫码填入”按钮', await hasSimBtn())
  await page.shot('publish-scan')

  await page.clickText('模拟扫码填入')
  await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === 4', 4000, '模拟扫码菜单')
  await page.shot('publish-simulate')
  await page.click('#wx-ui-layer .wx-action-sheet-cancel')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-sheet-mask")', 4000, '关闭菜单')
  check('取消模拟扫码不改变状态', (await data('.scanState')) === 'idle')
  await page.clickText('模拟扫码填入')
  await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === 4', 4000, '模拟扫码菜单')
  await page.clickSheetItem('未收录：一本教材库里没有的书')
  await page.waitFor('window.__preview.currentPage().instance.data.scanState === "unmatched"', 4000, '未命中')
  check('未收录提示', (await text('#wx-body .scan-result-text')).indexOf('教材库里没有') >= 0)
  const afterRescan = await ev('(function(){var f=window.__preview.currentPage().instance.data.form;return {title:f.title,price:f.price,textbookId:f.textbookId,images:f.images.length,isbn13:f.isbn13}})()')
  check('重新扫码不会带上上一本书的信息', afterRescan.title === '' && afterRescan.price === '' && afterRescan.textbookId === '' &&
    afterRescan.images === 0 && afterRescan.isbn13 === '9787302726746', afterRescan)
  await page.click('#wx-body .remember-label')
  await page.waitFor('window.__preview.currentPage().instance.data.rememberCustom === true', 4000, '勾选存入词典')
  check('勾选后出现出版社输入框', await exists('#wx-body .remember-input'))
  check('勾选框显示为选中', await ev('document.querySelector("#wx-body .wx-checkbox").classList.contains("wx-checked")'))
  await page.shot('publish-unmatched')
  await page.clickText('模拟扫码填入')
  await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === 4', 4000, '模拟扫码菜单')
  await page.clickSheetItem('无效：不是 ISBN 的商品条码')
  await page.waitFor('window.__preview.currentPage().instance.data.scanState === "invalid"', 4000, '无效条码')
  check('无效条码提示', (await text('#wx-body .scan-result-text')).indexOf('不是有效的 ISBN') >= 0)
  check('无效条码后表单清空', (await data('.form.isbn13')) === '')

  // 切回普通用户：模拟扫码按钮再次隐藏；普通用户走“扫码识别 ISBN”发布商品
  await page.click('#dev-role')
  await page.waitFor('window.__preview.currentPage().instance.data.isAdmin === false', 4000, '切回普通用户')
  check('切回普通用户后“模拟扫码填入”再次隐藏', !(await hasSimBtn()))

  await page.clickText('扫码识别 ISBN')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-scan-input")', 4000, '扫码输入框')
  await page.type('#wx-ui-layer .wx-scan-input', '9787040396638')
  await page.shot('publish-scan-dialog')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('window.__preview.currentPage().instance.data.scanState === "matched"', 4000, '扫码命中')
  const book = await ds('findTextbookByIsbn("9787040396638")')
  const wantTitle = book.title + (book.title.indexOf(book.edition) >= 0 ? '' : ' ' + book.edition)
  const filled = await ev('(function(){var d=window.__preview.currentPage().instance.data;return {title:d.form.title,price:d.form.price,isbn:d.form.isbn13,inputs:[].map.call(document.querySelectorAll("#wx-body .form-card .input"),function(i){return i.value})}})()')
  check('扫码命中后自动填表', filled.title === wantTitle && filled.price === String(book.referencePrice) && filled.isbn === book.isbn13, filled)
  check('输入框显示的数据与 data 一致', filled.inputs[0] === filled.title && filled.inputs[1] === filled.price, filled.inputs)
  check('命中提示', (await text('#wx-body .scan-result-text')).indexOf('已识别') === 0)
  await page.shot('publish-matched')

  // 点发布先弹确认框：取消时不发布，确认后才发布并弹出仅含“好的”按钮的成功弹层
  await page.clickText('发布')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '发布确认弹窗')
  check('点击发布先弹出确认框', (await text('#wx-ui-layer .wx-modal-title')) === '确认发布' &&
    (await text('#wx-ui-layer .wx-modal-confirm')) === '确认发布' &&
    (await text('#wx-ui-layer .wx-modal-cancel')) === '取消')
  await page.click('#wx-ui-layer .wx-modal-cancel')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-modal")', 4000, '取消确认弹窗')
  check('取消确认后不发布且保留表单', !(await data('.resultSheet')) && (await data('.form.title')) === wantTitle)

  await page.clickText('发布')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '发布确认弹窗')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('window.__preview.currentPage().instance.data.resultSheet', 4000, '发布结果')
  check('发布成功弹层', (await text('#wx-body .sheet-title')) === '发布成功')
  check('发布结果弹层只保留一个“好的”按钮', JSON.stringify(await texts('#wx-body .result-actions .btn')) === JSON.stringify(['好的']))
  const mineAfterScan = await titlesOf('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 50 })')
  check('数据层新增一件在售', mineAfterScan[0] === wantTitle, mineAfterScan)
  await page.shot('publish-result')
  await page.clickText('好的')
  await page.waitFor('!window.__preview.currentPage().instance.data.resultSheet', 4000, '关闭发布结果')
  check('点“好的”后关闭弹层且表单已清空', (await data('.mode')) === 'scan' && (await data('.form.title')) === '' && (await data('.scanState')) === 'idle')
  await tab(0)
  await page.waitFor('window.__preview.currentPage().route === "pages/index/index"', 4000, '回到广场')
  await waitTotal(totalAll + 1)
  check('新商品出现在广场第一位', (await text('#wx-body .goods-card .goods-title', 0)) === wantTitle)

  await tab(1)
  await page.waitFor('window.__preview.currentPage().route === "pages/publish/publish" && !window.__preview.currentPage().instance.data.resultSheet', 4000, '回到发布页')
  check('发布页状态保留且表单已清空', (await data('.mode')) === 'scan' && (await data('.form.title')) === '' && (await data('.scanState')) === 'idle')

  await page.clickText('扫码识别 ISBN')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-scan-input")', 4000, '扫码输入框')
  await page.type('#wx-ui-layer .wx-scan-input', '9787115379504')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('window.__preview.currentPage().instance.data.scanState === "matched"', 4000, '手动输入条码')
  check('输入条码识别为数据结构', (await data('.form.title')).indexOf('数据结构') === 0)

  /* ---------- 发布：片区选择、描述、图片 ---------- */
  const districts = await consts('DISTRICTS')
  const districtList = districts.filter(function (d) { return d !== '全部' })
  await page.click('#wx-body .form-card .picker-view', 2)
  await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === ' + districtList.length, 4000, '片区选择器')
  await page.clickSheetItem('西区')
  await page.waitFor('window.__preview.currentPage().instance.data.form.districtIndex === ' + districtList.indexOf('西区'), 4000, '选片区')
  check('表单 picker 选中片区', (await text('#wx-body .form-card .picker-view', 2)) === '西区')
  await page.replace('#wx-body .form-card .textarea', '附赠课后答案')
  await page.waitFor('window.__preview.currentPage().instance.data.form.description === "附赠课后答案"', 4000, '输入描述')
  check('textarea 内容与 data 一致', (await ev('document.querySelector("#wx-body .form-card .textarea").value')) === '附赠课后答案')

  // 配送标签：4 项可多选且不限数量，保留课程标签
  const pickupLabels = await texts('#wx-body .form-card .tag-cloud .chip')
  check('配送标签文案与 4 个选项正确',
    (await texts('#wx-body .form-card .field-label')).indexOf('配送标签（可多选）') >= 0 &&
    (await texts('#wx-body .form-card .field-label')).indexOf('课程标签') >= 0 &&
    JSON.stringify(pickupLabels) === JSON.stringify(['可送宿舍楼下', '教学楼顺路', '食堂门口当面', '仅限当面交易']), pickupLabels)
  await page.click('#wx-body .form-card .tag-cloud .chip', 0)
  await page.click('#wx-body .form-card .tag-cloud .chip', 1)
  await page.click('#wx-body .form-card .tag-cloud .chip', 2)
  await page.click('#wx-body .form-card .tag-cloud .chip', 3)
  await page.waitFor('window.__preview.currentPage().instance.data.form.pickupNotes.length === 4', 4000, '全选配送标签')
  check('配送标签可多选且不限制数量（全选 4 项）', (await count('#wx-body .form-card .tag-cloud .chip-active')) === 4)
  await page.click('#wx-body .form-card .tag-cloud .chip', 1)
  await page.waitFor('window.__preview.currentPage().instance.data.form.pickupNotes.length === 3', 4000, '取消一项配送标签')
  check('再次点击可取消单个配送标签', JSON.stringify(await data('.form.pickupNotes')) === JSON.stringify(['可送宿舍楼下', '食堂门口当面', '仅限当面交易']))

  await page.cdp.send('DOM.enable')
  await page.cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })
  const pickComputerImage = async function (verifySheet) {
    await page.clickText('添加图片')
    await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === 1', 4000, '选图菜单')
    if (verifySheet) {
      const sheetItems = await texts('#wx-ui-layer .wx-action-sheet-item')
      check('选图菜单已移除示例图片，仅保留从电脑选择', sheetItems.length === 1 && sheetItems[0] === '从电脑选择图片…', sheetItems)
    }
    await page.clickSheetItem('从电脑选择图片…')
    const doc = await page.cdp.send('DOM.getDocument', { depth: -1 })
    const node = await page.cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#wx-ui-layer .wx-file-input' })
    await page.cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [path.join(ROOT, 'images', 'goods', 'book-cyuyan.png')] })
  }
  await pickComputerImage(true)
  await page.waitFor('document.querySelectorAll("#wx-body .image-item").length === 2', 4000, '添加图片')
  check('选图后出现两张图', (await count('#wx-body .image-item')) === 2)
  check('图片数量提示', (await text('#wx-body .field-tip')).indexOf('已选 2 张') >= 0)
  const added = await data('.form.images[1].path')
  check('选中的图片存成了长期文件', added.indexOf('blob:') === 0 && JSON.stringify(await ev('window.__preview.savedFiles')) === JSON.stringify([added]), added)
  await page.click('#wx-body .image-remove', 1)
  await page.waitFor('document.querySelectorAll("#wx-body .image-item").length === 1', 4000, '删除图片')
  check('catchtap 删除图片', (await count('#wx-body .image-item')) === 1)

  // 存长期文件失败：保留原路径并提示，不丢图
  await ev('window.__realFs = window.wx.getFileSystemManager; window.wx.getFileSystemManager = function () { return { saveFile: function (o) { var e = { errMsg: "saveFile:fail 模拟失败" }; if (o.fail) o.fail(e); if (o.complete) o.complete(e) } } }')
  await pickComputerImage(false)
  await page.waitFor('document.querySelectorAll("#wx-body .image-item").length === 2', 4000, '存失败后仍添加图片')
  await waitToast('未能长期保存')
  const addedFallback = await data('.form.images[1].path')
  check('存长期文件失败时保留原路径并提示', addedFallback.indexOf('blob:') === 0 && (await count('#wx-body .image-item')) === 2 &&
    JSON.stringify(await ev('window.__preview.savedFiles')) === JSON.stringify([added]))
  await page.click('#wx-body .image-remove', 1)
  await page.waitFor('document.querySelectorAll("#wx-body .image-item").length === 1', 4000, '删除图片')
  await ev('window.wx.getFileSystemManager = window.__realFs')

  /* ---------- 发布：手动发布 ---------- */
  await page.clickText('手动发布')
  await page.waitFor('window.__preview.currentPage().instance.data.mode === "manual"', 4000, '切到手动发布')
  const manual = await ev('(function(){var d=window.__preview.currentPage().instance.data,f=d.form;return {title:f.title,price:f.price,textbookId:f.textbookId,isbn13:f.isbn13,isbnText:f.isbnText,images:f.images.length,description:f.description,districtIndex:f.districtIndex,pickupNotes:f.pickupNotes,scanState:d.scanState}})()')
  check('切到手动发布清掉扫码带进来的教材信息', manual.title === '' && manual.price === '' && manual.textbookId === '' && manual.isbn13 === '' &&
    manual.isbnText === '' && manual.images === 0 && manual.scanState === 'idle', manual)
  check('切到手动发布保留自己填的描述、片区与配送标签', manual.description === '附赠课后答案' &&
    manual.districtIndex === districtList.indexOf('西区') &&
    JSON.stringify(manual.pickupNotes) === JSON.stringify(['可送宿舍楼下', '食堂门口当面', '仅限当面交易']), manual)
  check('手动模式不显示扫码卡片和 ISBN', !(await exists('#wx-body .scan-card')) && !(await exists('#wx-body .isbn-text')))
  const onSaleBeforeManual = await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.total })')
  await page.clickText('发布')
  await waitToast('请填写标题')
  check('手动发布空表单被拦下', (await data('.errors.title')) === '请填写标题' && (await data('.errors.price')) === '请填写大于 0 的价格' &&
    (await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.total })')) === onSaleBeforeManual)
  await page.replace('#wx-body .form-card .input', '二手台灯')
  await page.waitFor('window.__preview.currentPage().instance.data.form.title === "二手台灯"', 4000, '输入标题')
  await page.replace('#wx-body .form-card .input', '25.5', 1)
  await page.waitFor('window.__preview.currentPage().instance.data.form.price === "25.5"', 4000, '输入价格')
  check('输入后错误提示消失', (await data('.errors.title')) === '' && (await data('.errors.price')) === '')
  await page.shot('publish-manual')
  await page.clickText('发布')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '手动发布确认')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('window.__preview.currentPage().instance.data.resultSheet', 4000, '手动发布结果')
  const manualGoods = await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.items[0] })')
  check('手动发布的商品不挂教材、不带 ISBN 且保存多选配送标签', manualGoods.title === '二手台灯' && manualGoods.price === 25.5 && manualGoods.textbookId === '' && manualGoods.isbn13 === '' &&
    manualGoods.description === '附赠课后答案' && manualGoods.district === '西区' &&
    JSON.stringify(manualGoods.pickupNotes) === JSON.stringify(['可送宿舍楼下', '食堂门口当面', '仅限当面交易']) &&
    JSON.stringify(manualGoods.images) === JSON.stringify(['/images/goods/box.png']), manualGoods)
  await page.clickText('好的')
  await page.waitFor('!window.__preview.currentPage().instance.data.resultSheet && window.__preview.currentPage().instance.data.form.title === ""', 4000, '关闭结果')
  check('发布后配送标签选中状态已清空', (await count('#wx-body .form-card .tag-cloud .chip-active')) === 0)

  /* ---------- 发布：批量发教材 ---------- */
  await page.clickText('批量发教材')
  await page.waitFor('document.querySelectorAll("#wx-body .batch-item").length > 0 && !window.__preview.currentPage().instance.data.batch.loading', 4000, '教材列表')
  const batchData = await data('.batch')
  const grades = await consts('GRADES')
  const batchMajor = majors[batchData.majorIndex]
  const batchGrade = grades[batchData.gradeIndex]
  // 发布后的商品名 = 书名 + 版次（书名里已经带了版次就不重复追加），与发布页的规则一致
  const expectedBooks = await ds('listTextbooks({ major: ' + JSON.stringify(batchMajor) + ', grade: ' + JSON.stringify(batchGrade) + ' }).then(function(list){return list.map(function(x){return {id:x.id,title:x.title,goodsTitle:x.title.indexOf(x.edition) >= 0 ? x.title : x.title + " " + x.edition}})})')
  const listedIds = await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 50 }).then(function(r){return r.items.map(function(g){return g.textbookId}).filter(Boolean)})')
  const expectListed = expectedBooks.filter(function (b) { return listedIds.indexOf(b.id) >= 0 }).map(function (b) { return b.id })
  check('批量页教材与数据层一致', JSON.stringify(await texts('#wx-body .batch-title')) === JSON.stringify(expectedBooks.map(function (b) { return b.title })))
  check('已在售的教材被标出', JSON.stringify(batchData.books.filter(function (b) { return b.listed }).map(function (b) { return b.id })) === JSON.stringify(expectListed) &&
    expectListed.length > 0, [expectListed, listedIds])
  const listedIndex = expectedBooks.findIndex(function (b) { return b.id === expectListed[0] })
  check('“已在售”标签显示', (await text('#wx-body .tag-success', 0)) === '已在售')

  // 故意选上已在售的那本 + 两本新的：批量发布应创建 2 件、跳过 1 件
  await page.click('#wx-body .batch-check', listedIndex)
  await page.waitFor('window.__preview.currentPage().instance.data.selectedCount === 1', 4000, '勾选')
  check('勾选后计数 +1 且整行高亮', (await text('#wx-body .batch-count')) === '1' && await exists('#wx-body .batch-item-selected'))
  const fresh = expectedBooks.map(function (b, i) { return i }).filter(function (i) { return i !== listedIndex }).slice(0, 2)
  await page.click('#wx-body .batch-check', fresh[0])
  await page.click('#wx-body .batch-check', fresh[1])
  await page.waitFor('window.__preview.currentPage().instance.data.selectedCount === 3', 4000, '勾选三本')
  await page.replace('#wx-body .batch-price-input', '9.9', fresh[0])
  await page.waitFor('window.__preview.currentPage().instance.data.batch.books[' + fresh[0] + '].priceText === "9.9"', 4000, '改价')
  check('输入价格时焦点不丢', await ev('document.activeElement && document.activeElement.classList.contains("batch-price-input")'))
  await page.shot('publish-batch')
  const onSaleBeforeBatch = await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.total })')
  await page.clickText('批量发布')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '批量发布确认')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('window.__preview.currentPage().instance.data.resultSheet', 4000, '批量发布结果')
  const lines = await data('.resultSheet.lines')
  check('批量发布成功并跳过已在售', (await data('.resultSheet.title')) === '批量发布完成' && lines[0] === '成功发布 2 件' &&
    lines[1] === '跳过 1 件：你已有同一本教材在售', lines)
  await page.waitFor('window.__preview.currentPage().instance.data.batch.books.filter(function(b){return b.listed}).length === ' + (expectListed.length + 2), 5000, '重新标记已在售')
  check('发布后重新标记已在售', true)
  const mineAfterBatch = await titlesOf('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 50 })')
  check('数据层新增两件在售', mineAfterBatch.length === onSaleBeforeBatch + 2 && mineAfterBatch.indexOf(expectedBooks[fresh[0]].goodsTitle) >= 0 &&
    mineAfterBatch.indexOf(expectedBooks[fresh[1]].goodsTitle) >= 0 && mineAfterBatch.indexOf(expectedBooks[listedIndex].goodsTitle) >= 0, mineAfterBatch)
  await page.shot('publish-batch-result')
  await page.clickText('好的')
  await page.waitFor('!window.__preview.currentPage().instance.data.resultSheet', 4000, '关闭结果')

  /* ---------- 我的 ---------- */
  console.log('[我的]')
  await tab(2)
  await page.waitFor('window.__preview.currentPage().route === "pages/profile/profile" && document.querySelector("#wx-body .profile-name")', 4000, '我的页')
  check('我的页显示昵称', (await text('#wx-body .profile-name')) === '小林同学')
  const expectStats = async function () {
    const onSale = await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.total })')
    const sold = await ds('listGoods({ sellerId: "u_me", status: "sold", pageSize: 1 }).then(function (r) { return r.total })')
    const fav = await ds('listFavorites().then(function (list) { return list.length })')
    return [onSale, sold, fav].join(',')
  }
  check('统计与数据层一致', (await stats()) === await expectStats(), [await stats(), await expectStats()])
  check('我的在售列表与数据层一致', JSON.stringify(await texts('#wx-body .item-title')) ===
    JSON.stringify(await titlesOf('listGoods({ sellerId: "u_me", status: "on_sale", sort: "newest", pageSize: 200 })')))
  await page.shot('profile')

  await page.click('#wx-body .status-tab', 1)
  await page.waitFor('window.__preview.currentPage().instance.data.status === "sold"', 4000, '已出列表')
  const soldTitles = await titlesOf('listGoods({ sellerId: "u_me", status: "sold", sort: "newest", pageSize: 200 })')
  check('已出列表与数据层一致', soldTitles.length > 0 && JSON.stringify(await texts('#wx-body .item-title')) === JSON.stringify(soldTitles), soldTitles)
  check('已出商品带“已出”标签', (await text('#wx-body .item .tag-sold')) === '已出')
  await page.clickText('删除')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '删除确认')
  check('删除有二次确认', (await text('#wx-ui-layer .wx-modal-title')) === '删除商品')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('document.querySelector("#wx-body .empty-title")', 4000, '已出空状态')
  check('删除后已出列表为空', (await text('#wx-body .empty-title')) === '还没有已出的商品' && (await stats()) === await expectStats())
  await page.shot('profile-empty')

  await page.clickText('我收藏的')
  await page.waitFor('window.__preview.currentPage().instance.data.tab === "favorites"', 4000, '收藏列表')
  const favTitles = await ds('listFavorites().then(function(list){return list.map(function(g){return g.title})})')
  check('收藏列表与数据层一致', favTitles.length > 0 && JSON.stringify(await texts('#wx-body .item-title')) === JSON.stringify(favTitles), favTitles)
  // 连点两次“取消收藏”：第二次应被忽略，否则会把刚取消的收藏加回去
  const favIds = await ds('listFavorites().then(function(list){return list.map(function(g){return g.id})})')
  await ev('(function(){var b=document.querySelector("#wx-body .item-actions .btn");b.click();b.click()})()')
  await page.waitFor('document.querySelectorAll("#wx-body .item").length === ' + (favTitles.length - 1), 4000, '取消收藏')
  const favIdsAfter = await ds('listFavorites().then(function(list){return list.map(function(g){return g.id})})')
  check('连点两次取消收藏只取消一次', favIdsAfter.length === favIds.length - 1 && favIdsAfter.indexOf(favIds[0]) === -1, [favIds, favIdsAfter])
  for (let i = favTitles.length - 1; i > 0; i--) {
    await page.clickText('取消收藏')
    await page.waitFor('document.querySelectorAll("#wx-body .item").length === ' + (i - 1), 4000, '取消收藏')
  }
  check('取消收藏后显示空状态', (await text('#wx-body .empty-title')) === '还没有收藏的商品' && (await stats()) === await expectStats())

  await page.click('#wx-body .settings .cell', 1)
  await page.waitFor('document.querySelector("#wx-body .edit-input")', 4000, '编辑弹层')
  check('编辑弹层带默认值并聚焦', (await ev('document.querySelector("#wx-body .edit-input").value')) === user.wechat &&
    await ev('document.activeElement.classList.contains("edit-input")'))
  await page.shot('profile-edit')
  // 微信号须以字母或下划线开头，共 6 到 20 位，只能用字母、数字、下划线、减号
  for (const bad of ['我的微信', '12345678']) {
    await page.replace('#wx-body .edit-input', bad)
    await page.waitFor('window.__preview.currentPage().instance.data.editValue === ' + JSON.stringify(bad), 4000, '输入微信号')
    await page.clickText('保存')
    await waitToast('微信号须以字母')
  }
  check('微信号格式不对时不保存', (await data('.editField')) === 'wechat' && (await ds('getUser().then(function(u){return u.wechat})')) === user.wechat)
  // 清空微信号：允许保存；QQ 还在，买家仍能联系，不出提示
  await ev('(function(){var e=document.querySelector("#wx-body .edit-input");e.value="";e.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await page.waitFor('window.__preview.currentPage().instance.data.editValue === ""', 4000, '清空微信号')
  await page.clickText('保存')
  await page.waitFor('!window.__preview.currentPage().instance.data.editField && document.querySelectorAll("#wx-body .cell-value")[1].textContent === "未填写"', 4000, '保存')
  check('清空微信号后显示未填写', (await ds('getUser().then(function(u){return u.wechat})')) === '' && !(await exists('#wx-body .settings-notice')))
  // QQ 也清空：两个联系方式都没有，设置区要提示买家联系不上
  await page.click('#wx-body .settings .cell', 2)
  await page.waitFor('document.querySelector("#wx-body .edit-input")', 4000, '编辑弹层')
  await ev('(function(){var e=document.querySelector("#wx-body .edit-input");e.value="";e.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await page.waitFor('window.__preview.currentPage().instance.data.editValue === ""', 4000, '清空 QQ 号')
  await page.clickText('保存')
  await page.waitFor('!window.__preview.currentPage().instance.data.editField && document.querySelector("#wx-body .settings-notice")', 4000, '保存')
  check('两个联系方式都为空时提示买家无法联系', (await text('#wx-body .settings-notice')).indexOf('买家无法联系你') >= 0)
  await page.shot('profile-no-contact')
  await page.click('#wx-body .settings .cell', 1)
  await page.waitFor('document.querySelector("#wx-body .edit-input")', 4000, '编辑弹层')
  check('再次打开编辑弹层显示当前值', (await ev('document.querySelector("#wx-body .edit-input").value')) === '')
  await page.replace('#wx-body .edit-input', 'hust_new')
  await page.waitFor('window.__preview.currentPage().instance.data.editValue === "hust_new"', 4000, '输入新微信号')
  await page.clickText('保存')
  await page.waitFor('!window.__preview.currentPage().instance.data.editField && !document.querySelector("#wx-body .settings-notice")', 4000, '保存')
  check('保存后列表更新', (await text('#wx-body .cell-value', 1)) === 'hust_new' && (await ds('getUser().then(function(u){return u.wechat})')) === 'hust_new')
  check('填了联系方式后提示消失', !(await exists('#wx-body .settings-notice')))

  await page.click('#wx-body .settings .cell', 3)
  await page.waitFor('document.querySelectorAll("#wx-ui-layer .wx-action-sheet-item").length === ' + majors.length, 4000, '专业选择器')
  await page.clickSheetItem('软件')
  await page.waitFor('document.querySelector("#wx-body .profile-sub").textContent.indexOf("软件") >= 0', 4000, '切换专业')
  check('我的页 picker 修改专业', (await text('#wx-body .profile-sub')).indexOf('软件 · ' + user.grade) >= 0)

  /* ---------- 校园认证 ---------- */
  console.log('[校园认证]')
  await page.clickText('去认证')
  await waitRoute('pages/verify/verify')
  check('认证页有后端校验说明', (await text('#wx-body .verify-notice')).indexOf('后端生成并校验验证码') >= 0)
  await page.clickText('获取验证码')
  await page.waitFor('document.querySelector("#wx-body .field-error")', 4000, '邮箱校验')
  check('邮箱格式不对时给出提示', (await text('#wx-body .field-error')).indexOf('hust.edu.cn') >= 0)
  await page.type('#wx-body .input', '2024001@hust.edu.cn')
  await page.clickText('获取验证码')
  await page.waitFor('document.querySelector("#wx-body .demo-code-num")', 4000, '演示验证码')
  const firstCode = await text('#wx-body .demo-code-num')
  check('验证码直接显示在页面上', /^\d{6}$/.test(firstCode), firstCode)
  check('倒计时期间按钮禁用', await ev('document.querySelector("#wx-body .btn-secondary").disabled'))
  await page.click('#wx-body .btn-secondary')
  check('禁用的按钮不触发 tap', (await text('#wx-body .demo-code-num')) === firstCode)
  // 预览器行为：微信里不带 mask 的 toast 不拦截触摸，带 mask 的挡住整屏
  const toastHit = function (mask) {
    return ev('(function(){var f=document.getElementById("wx-frame").getBoundingClientRect();' +
      'wx.showToast({title:"提示",icon:"none",mask:' + mask + ',duration:0});' +
      'var hit=document.elementFromPoint(f.left+f.width/2,f.top+f.height/2)===document.querySelector("#wx-ui-layer .wx-toast");' +
      'wx.hideToast();return hit})()')
  }
  check('不带 mask 的 toast 不拦截触摸', (await toastHit(false)) === false)
  check('带 mask 的 toast 拦截整屏触摸', (await toastHit(true)) === true)
  await page.shot('verify-code')

  // 切到后台再回来：倒计时按截止时间重算，而不是从挂起前的数字接着减
  await ev('(function(){var i=window.__preview.currentPage().instance;i.deadline=Date.now()-500;i.onShow()})()')
  check('回到前台后倒计时按截止时间重算', (await data('.countdown')) === 0 && !(await ev('document.querySelector("#wx-body .btn-secondary").disabled')))
  await page.clickText('获取验证码')
  await page.waitFor('window.__preview.currentPage().instance.data.countdown === 60 && window.__preview.currentPage().instance.data.code === ""', 4000, '重新获取验证码')
  const code = await text('#wx-body .demo-code-num')
  check('重新获取后换一组验证码', /^\d{6}$/.test(code), code)

  await page.type('#wx-body .input', '000000', 1)
  await page.clickText('完成认证')
  await page.waitFor('document.querySelector("#wx-body .field-error")', 4000, '验证码校验')
  check('验证码不对时给出提示', (await text('#wx-body .field-error')).indexOf('验证码') >= 0)
  await page.replace('#wx-body .input', code, 1)
  await page.waitFor('window.__preview.currentPage().instance.data.code === ' + JSON.stringify(code), 4000, '输入验证码')

  // 发码后改了邮箱：提示重新获取，倒计时立刻放开，不让用户干等
  await page.replace('#wx-body .input', '2024011@hust.edu.cn')
  await page.waitFor('window.__preview.currentPage().instance.data.email === "2024011@hust.edu.cn"', 4000, '改邮箱')
  check('改邮箱后旧提示消失', !(await exists('#wx-body .field-error')))
  await page.clickText('完成认证')
  await page.waitFor('document.querySelector("#wx-body .field-error")', 4000, '邮箱已修改提示')
  check('改邮箱后提示重新获取', (await text('#wx-body .field-error')) === '邮箱已修改，请重新获取验证码')
  check('改邮箱后倒计时立刻放开', (await data('.countdown')) === 0 && !(await ev('document.querySelector("#wx-body .btn-secondary").disabled')))
  // 改回原来的邮箱，域名写成大写：域名不区分大小写，提示消失，可以完成认证
  await page.replace('#wx-body .input', '2024001@HUST.EDU.CN')
  await page.waitFor('window.__preview.currentPage().instance.data.email === "2024001@HUST.EDU.CN"', 4000, '改回邮箱')
  check('改回邮箱后提示消失', !(await exists('#wx-body .field-error')))
  await page.clickText('完成认证')
  await page.waitFor('document.querySelector("#wx-body .verified-title")', 4000, '认证通过')
  check('认证通过', (await text('#wx-body .verified-title')) === '已通过校园认证')
  check('认证写入数据层', await ds('getUser().then(function(u){return u.isVerified && u.campusEmail === "2024001@hust.edu.cn"})'))
  check('成功页说明徽章只对之后发布的商品生效', (await text('#wx-body .verified-note')).indexOf('之后发布') >= 0)
  await page.shot('verify-done')

  /* ---------- 认证后的卖家标识、标记已出、删除 ---------- */
  await page.click('#wx-nav-back')
  await waitRoute('pages/profile/profile')
  check('我的页显示已认证徽章', await exists('#wx-body .profile-head .badge-verified'))
  await page.click('#wx-body .stat', 0)
  await page.waitFor('window.__preview.currentPage().instance.data.tab === "published" && window.__preview.currentPage().instance.data.status === "on_sale" && document.querySelectorAll("#wx-body .item").length > 0', 4000, '在售列表')
  const beforeSold = await count('#wx-body .item')
  // 连点两次“标记已出”：只应弹出一个确认框
  await ev('(function(){var b=[].filter.call(document.querySelectorAll("#wx-body .item-actions .btn"),function(x){return x.textContent.trim()==="标记已出"})[0];b.click();b.click()})()')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '确认弹窗')
  check('标记已出有二次确认', (await text('#wx-ui-layer .wx-modal-title')) === '标记已出')
  check('连点两次标记已出只弹一个确认框', (await count('#wx-ui-layer .wx-modal')) === 1)
  await page.shot('profile-confirm')
  await page.click('#wx-ui-layer .wx-modal-cancel')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-modal")', 4000, '取消弹窗')
  check('取消确认后不变更', (await count('#wx-body .item')) === beforeSold)
  await page.clickText('标记已出')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '确认弹窗')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('document.querySelectorAll("#wx-body .item").length === ' + (beforeSold - 1), 4000, '标记已出')
  check('标记已出后统计更新', (await stats()) === await expectStats())
  const beforeDelete = await count('#wx-body .item')
  await page.clickText('删除')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '删除确认')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('document.querySelectorAll("#wx-body .item").length === ' + (beforeDelete - 1), 4000, '删除')
  check('删除后统计更新', (await stats()) === await expectStats())

  await page.click('#wx-body .item-main', 0)
  await page.waitFor('window.__preview.currentPage().route === "pages/detail/detail" && document.querySelector("#wx-body .detail-title")', 4000, '自己的商品详情')
  check('自己的商品显示“标记已出 / 删除”', (await texts('#wx-body .bar-main')).join(',') === '标记已出,删除')
  check('自己的商品不显示“我想要”', !(await exists('#wx-body .bottom-bar .bar-main.btn-primary')))
  await page.click('#wx-nav-back')
  await waitRoute('pages/profile/profile')

  /* ---------- 刷新后数据仍在、tab 保活 ---------- */
  console.log('[持久化]')
  const beforeReload = await stats()
  await page.reload()
  await page.waitFor('document.querySelector("#wx-body .profile-name")', 5000, '刷新后我的页')
  check('刷新后数据仍在（后端持久化）', (await stats()) === beforeReload && (await stats()) === await expectStats(), [beforeReload, await stats()])
  check('刷新后仍在认证状态', await exists('#wx-body .profile-head .badge-verified'))
  check('刷新后专业仍是修改后的值', (await text('#wx-body .profile-sub')).indexOf('软件 · ' + user.grade) >= 0)

  /* ---------- 账号退出、注册、管理员登录 ---------- */
  console.log('[账号与角色]')
  await page.clickText('退出登录')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-modal")', 4000, '退出确认')
  await page.click('#wx-ui-layer .wx-modal-confirm')
  await page.waitFor('document.querySelector("#wx-body .auth-card")', 4000, '进入未登录态')
  check('退出登录后展示登录注册页', await exists('#wx-body .auth-card'))

  await page.clickText('注册账号')
  await page.waitFor('window.__preview.currentPage().instance.data.authMode === "register"', 4000, '切换注册')
  await page.type('#wx-body .auth-card .input', 'smoke_stu', 0)
  await page.type('#wx-body .auth-card .input', 'pass1234', 1)
  await page.type('#wx-body .auth-card .input', '冒烟新生', 2)
  await page.clickText('注册并登录')
  await page.waitFor('document.querySelector("#wx-body .profile-name") && document.querySelector("#wx-body .profile-name").textContent === "冒烟新生"', 4000, '注册成功')
  check('注册新账号并登录成功（非管理员）', !(await exists('#wx-body .badge-admin')))

  await page.clickText('切换账号')
  await page.waitFor('document.querySelector("#wx-body .auth-sheet")', 4000, '切换账号弹层')
  await page.type('#wx-body .auth-sheet .input', 'admin', 0)
  await page.type('#wx-body .auth-sheet .input', 'admin123', 1)
  await page.click('#wx-body .auth-sheet .btn-primary')
  await page.waitFor('document.querySelector("#wx-body .badge-admin")', 4000, '管理员登录')
  check('通过账号密码登录管理员后显示管理员徽章', (await text('#wx-body .profile-name')) === '校园管理员')

  await tab(1)
  await waitRoute('pages/publish/publish')
  await page.waitFor('window.__preview.currentPage().instance.data.isAdmin === true', 4000, '发布页同步管理员状态')
  check('管理员账号进入发布页可见“模拟扫码填入”', await hasSimBtn())
  await page.clickText('批量发教材')
  await page.waitFor('document.querySelectorAll("#wx-body .batch-item").length > 0 && !window.__preview.currentPage().instance.data.batch.loading', 4000, '教材列表')
  await tab(0)
  await waitRoute('pages/index/index')
  await tab(1)
  await waitRoute('pages/publish/publish')
  check('tab 页来回切换保持状态（仍是批量模式）', (await data('.mode')) === 'batch')
  check('tab 页来回切换后栈里只有 tab 页', JSON.stringify(await ev('window.__preview.stack()')) === JSON.stringify(['pages/profile/profile', 'pages/index/index', 'pages/publish/publish']),
    await ev('window.__preview.stack()'))
  check('tab 页不显示返回按钮', await ev('document.getElementById("wx-nav-back").hidden'))

  /* ---------- URL 直达、分享、大图预览、浏览器后退 ---------- */
  console.log('[其他]')
  await page.goto(base + '#/pages/detail/detail?id=g_phone_u_2')
  await page.waitFor('document.querySelector("#wx-body .detail-title")', 5000, '直达详情')
  const phone = await ds('getGoods("g_phone_u_2")')
  check('带参数的地址直达详情页', (await text('#wx-body .detail-title')) === phone.title)
  check('直达的详情页没有返回按钮', await ev('document.getElementById("wx-nav-back").hidden'))
  check('多图时显示指示点', (await count('#wx-body .wx-swiper-dot')) === phone.images.length && phone.images.length > 1)
  check('指示点当前项高亮', await ev('document.querySelector("#wx-body .wx-swiper-dot-active").classList.contains("wx-swiper-dot")'))
  await page.click('#wx-body .bar-action', 1)
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-share")', 4000, '分享卡片')
  check('转发按钮弹出分享卡片', (await text('#wx-ui-layer .wx-share-path')).indexOf('/pages/detail/detail?id=g_phone_u_2') >= 0)
  await page.shot('share')
  await page.click('#wx-ui-layer .wx-share-mask')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-share")', 4000, '关闭分享卡片')
  await page.click('#wx-body .gallery-image')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-preview")', 4000, '大图预览')
  await page.click('#wx-ui-layer .wx-preview-next')
  await page.waitFor('document.querySelector("#wx-ui-layer .wx-preview-image").getAttribute("src") === ' + JSON.stringify(phone.images[1]), 4000, '下一张')
  check('大图预览可翻到下一张', true)
  await page.click('#wx-ui-layer .wx-preview-image')
  await page.waitFor('!document.querySelector("#wx-ui-layer .wx-preview")', 4000, '关闭预览')

  await page.goto(base + '#/pages/search/search?keyword=%E9%AB%98%E6%95%B0')
  await page.waitFor('document.querySelectorAll("#wx-body .result-item").length > 0', 5000, '直达搜索结果')
  check('?keyword=高数 直达搜索结果', (await data('.searchedKeyword')) === '高数')
  await page.click('#wx-body .result-item', 0)
  await waitRoute('pages/detail/detail')
  await ev('history.back()')
  await waitRoute('pages/search/search')
  check('浏览器后退回到搜索页', (await stackDepth()) === 1)

  /* ---------- 重置数据、hover-class ---------- */
  await page.resetData(base)
  await page.waitFor('document.querySelectorAll("#wx-body .goods-card").length > 0', 5000, '重置后首页')
  await tab(2)
  await page.waitFor('document.querySelector("#wx-body .profile-name")', 4000, '我的页')
  const initial = [await ds('listGoods({ sellerId: "u_me", status: "on_sale", pageSize: 1 }).then(function (r) { return r.total })'),
    await ds('listGoods({ sellerId: "u_me", status: "sold", pageSize: 1 }).then(function (r) { return r.total })'),
    await ds('listFavorites().then(function (list) { return list.length })')].join(',')
  check('重置演示数据恢复初始状态', (await stats()) === initial && initial === '3,1,2', [await stats(), initial])
  check('重置后恢复未认证', !(await exists('#wx-body .profile-head .badge-verified')))
  await tab(0)
  await waitRoute('pages/index/index')
  await page.pressStart('#wx-body .goods-card', 0)
  check('按住卡片出现 hover-class', await ev('document.querySelector("#wx-body .goods-card").classList.contains("card-hover")'))
  await page.pressEnd('#wx-body .goods-card', 0)
  await waitRoute('pages/detail/detail')
  check('松开后点击进入详情', true)

  /* ---------- 热重载 ---------- */
  // 走真实链路：把项目复制到临时目录，用带文件监听的服务打开，再改副本里的文件
  console.log('[热重载]')
  const hotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hust-preview-hot-'))
  copyProject(hotDir)
  const hot = createServer({ root: hotDir, watch: true, memoryDb: true, silentApiLog: true })
  await new Promise(function (resolve, reject) {
    hot.server.once('error', reject)
    hot.server.listen(0, '127.0.0.1', resolve)
  })
  const hotBase = 'http://127.0.0.1:' + hot.server.address().port + '/'
  try {
    await page.goto(hotBase + '#/pages/search/search?keyword=%E9%AB%98%E6%95%B0')
    await page.waitFor('document.querySelectorAll("#wx-body .result-item").length > 0', 5000, '搜索结果')
    await ev('(function(){var d=document.createElement("div");d.className="hot-reload-probe";d.textContent="probe";document.getElementById("wx-body").appendChild(d);window.__marker=1})()')
    check('热更新前探针没有样式', (await css('#wx-body .hot-reload-probe', 'color')) !== 'rgb(1, 2, 3)')
    fs.appendFileSync(path.join(hotDir, 'pages/search/search.wxss'), '\n.hot-reload-probe { color: rgb(1, 2, 3); }\n')
    await page.waitFor('getComputedStyle(document.querySelector("#wx-body .hot-reload-probe")).color === "rgb(1, 2, 3)"', 8000, '样式热更新')
    check('样式改动即时生效且不重载页面', (await ev('window.__marker')) === 1 && (await route()) === 'pages/search/search')
    fs.appendFileSync(path.join(hotDir, 'pages/search/search.js'), '\n// 热重载探针\n')
    await page.waitFor('typeof window.__marker === "undefined"', 8000, '脚本热重载')
    await page.waitFor('document.querySelectorAll("#wx-body .result-item").length > 0', 5000, '刷新后搜索结果')
    check('脚本改动触发整页刷新', true)
    check('刷新后仍停在原来的页面', (await route()) === 'pages/search/search' && (await data('.searchedKeyword')) === '高数')
  } finally {
    hot.server.closeAllConnections()
    await new Promise(function (resolve) { hot.server.close(resolve) })
    try { fs.rmSync(hotDir, { recursive: true, force: true }) } catch (err) { /* 监听句柄还没释放时忽略，临时目录在系统盘 */ }
  }
}

main().catch(function (err) {
  console.error('冒烟测试异常：' + (err && err.stack ? err.stack : err))
  process.exit(2)
})
