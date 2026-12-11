'use strict'
// 小程序浏览器预览服务：把 app.json 里声明的页面编译成一个网页，浏览器打开即可看到界面。
//
// 用法：node tools/preview/server.js [--port 5173] [--host 127.0.0.1] [--no-watch]
//
// 只依赖 Node 自带模块。改动 pages/、data/、services/、utils/、app.* 后页面自动刷新：
// 样式改动只换样式表，脚本和模板改动整页重载（当前页面由地址栏 hash 保留）。
// 这是开发用的模拟环境，不是微信客户端；真实效果以微信开发者工具为准。

const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const wxml = require('./wxml.js')
const wxss = require('./wxss.js')
const { createApiApp } = require('../../server/app.js')

const ROOT = path.resolve(__dirname, '..', '..')
const RUNTIME_DIR = path.join(__dirname, 'runtime')
const RUNTIME_FILES = new Set(['render.js', 'ui.js', 'shell.js'])

const IMAGE_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.woff2': 'font/woff2'
}
// 这些目录里的改动不触发刷新（预览器自己的文件、后端持久化数据、无关的临时目录）
const IGNORED = ['node_modules', '.git', 'tools/preview', '.tmp_isbn', 'server']

/* ---------- 读取与打包 ---------- */

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^﻿/, '')
}

function readJson(file) {
  return JSON.parse(readText(file))
}

// 相对路径 → 项目根目录下的模块 ID（不带扩展名时补 .js）。越出项目目录返回 null。
// 这个函数会被原样写进浏览器端的打包文件，两边用的是同一份逻辑。
function resolveModule(fromId, id) {
  if (id.charAt(0) !== '.') return null
  const dir = fromId.indexOf('/') >= 0 ? fromId.slice(0, fromId.lastIndexOf('/')) : ''
  const parts = dir ? dir.split('/') : []
  for (const seg of id.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  let out = parts.join('/')
  if (!/\.\w+$/.test(out)) out += '.js'
  return out
}

// “选图”里的示例图片：优先 images/goods，其次图片最多的目录
function pickSamples(root) {
  const base = path.join(root, 'images')
  if (!fs.existsSync(base)) return []
  const dirs = [base].concat(
    fs.readdirSync(base, { withFileTypes: true })
      .filter(function (d) { return d.isDirectory() })
      .map(function (d) { return path.join(base, d.name) })
  )
  const list = dirs.map(function (dir) {
    const files = fs.readdirSync(dir)
      .filter(function (f) { return IMAGE_MIME[path.extname(f).toLowerCase()] && /^image\//.test(IMAGE_MIME[path.extname(f).toLowerCase()]) })
      .sort()
    return { dir: dir, files: files }
  }).filter(function (d) { return d.files.length > 0 })
  if (!list.length) return []
  const chosen = list.find(function (d) { return path.basename(d.dir) === 'goods' }) ||
    list.sort(function (a, b) { return b.files.length - a.files.length })[0]
  return chosen.files.slice(0, 6).map(function (f) {
    return '/' + path.relative(root, path.join(chosen.dir, f)).split(path.sep).join('/')
  })
}

function build(root) {
  const base = root || ROOT
  const problems = []
  const app = readJson(path.join(base, 'app.json'))
  const routes = Array.isArray(app.pages) ? app.pages : []
  const pages = {}
  const css = {}

  const appWxss = path.join(base, 'app.wxss')
  const hasAppWxss = fs.existsSync(appWxss)

  for (const route of routes) {
    const wxmlFile = path.join(base, route + '.wxml')
    const wxssFile = path.join(base, route + '.wxss')
    const jsonFile = path.join(base, route + '.json')
    const source = fs.existsSync(wxmlFile) ? readText(wxmlFile) : ''

    let template
    try {
      template = wxml.parse(source)
    } catch (err) {
      problems.push(route + '.wxml 解析失败：' + err.message)
      template = { t: 'el', tag: 'root', attrs: {}, children: [] }
    }

    let config = {}
    if (fs.existsSync(jsonFile)) {
      try { config = readJson(jsonFile) } catch (err) { problems.push(route + '.json 解析失败：' + err.message) }
    }
    pages[route] = { config: config, template: template }

    // 顺序与微信一致：app.wxss → 页面导入的文件（深度优先）→ 页面自己的样式。
    // placeholder-class 可以引用 app.wxss 里的类，所以 app.wxss 也要按这个页面的类名集合编译。
    const placeholder = wxml.placeholderClasses(source)
    let appStyles = { css: '', imported: [] }
    if (hasAppWxss) {
      try {
        appStyles = wxss.compile(appWxss, placeholder)
      } catch (err) {
        problems.push('app.wxss 编译失败：' + err.message)
      }
    }
    let own = { css: '', imported: [] }
    if (fs.existsSync(wxssFile)) {
      try {
        own = wxss.compile(wxssFile, placeholder)
      } catch (err) {
        problems.push(route + '.wxss 编译失败：' + err.message)
      }
    }
    css[route] = [appStyles.css]
      .concat(appStyles.imported.map(function (i) { return i.css }))
      .concat(own.imported.map(function (i) { return i.css }), [own.css])
      .join('\n')
  }

  // CommonJS 模块：从 app.js 和各页面脚本出发，顺着 require 把用到的文件都收进来
  const modules = new Map()
  const addModule = function (id) {
    if (!id || modules.has(id)) return
    modules.set(id, '') // 占位，循环依赖不会重复入栈
    let source
    try {
      source = readText(path.join(base, id))
    } catch (err) {
      modules.set(id, 'throw new Error(' + JSON.stringify('找不到模块 ' + id) + ')')
      return
    }
    if (path.extname(id) === '.json') {
      try {
        JSON.parse(source)
        modules.set(id, 'module.exports = ' + source.trim() + ';')
      } catch (err) {
        modules.set(id, 'throw new Error(' + JSON.stringify(id + ' 不是合法的 JSON：' + err.message) + ')')
      }
      return
    }
    try {
      new Function('module', 'exports', 'require', source) // 只做语法检查
    } catch (err) {
      modules.set(id, 'throw new Error(' + JSON.stringify(id + ' 语法错误：' + err.message) + ')')
      return
    }
    modules.set(id, source)
    const re = /\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g
    let m
    while ((m = re.exec(source))) addModule(resolveModule(id, m[2]))
  }
  addModule('app.js')
  routes.forEach(function (route) { addModule(route + '.js') })

  const defs = []
  modules.forEach(function (body, id) {
    defs.push('B.modules[' + JSON.stringify(id) + '] = function (module, exports, require) {\n' + body + '\n};')
  })

  // 样式不进脚本包：服务端单独下发，样式改动时不必整页重载
  const payload = {
    app: app,
    pages: pages,
    sampleImages: pickSamples(base),
    apiBase: ''
  }
  const data = JSON.stringify(payload)
  const js = [
    ';(function () {',
    '"use strict";',
    'var B = window.__PREVIEW_BUNDLE = ' + data + ';',
    'B.modules = {};',
    defs.join('\n'),
    'var resolveModule = ' + resolveModule.toString() + ';',
    'var cache = {};',
    'function makeRequire(fromId) {',
    '  return function (id) {',
    '    // 入口模块（app.js、各页面脚本）按绝对 ID 请求，其余走相对路径',
    '    var target = fromId ? resolveModule(fromId, id) : id;',
    '    if (!target) throw new Error("预览器不支持项目目录之外的模块：" + id + "（来自 " + fromId + "）");',
    '    var def = B.modules[target];',
    '    if (!def) throw new Error("找不到模块 " + target + (fromId ? "（来自 " + fromId + "）" : ""));',
    '    if (target in cache) return cache[target].exports;',
    '    var module = { exports: {} };',
    '    cache[target] = module;',
    '    def(module, module.exports, makeRequire(target));',
    '    return module.exports;',
    '  };',
    '}',
    'B.require = makeRequire("");',
    '})();',
    ''
  ].join('\n')

  const version = crypto.createHash('sha1').update(js).digest('hex').slice(0, 12)
  const cssHash = crypto.createHash('sha1').update(JSON.stringify(css)).digest('hex').slice(0, 12)
  return { app: app, pages: pages, css: css, js: js, version: version, cssHash: cssHash, problems: problems, modules: modules }
}

/* ---------- HTTP ---------- */

function send(res, status, type, body, headOnly) {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  })
  res.end(headOnly ? undefined : body)
}

function isInsideRoot(abs, base) {
  return abs.startsWith(base + path.sep)
}

function createServer(options) {
  const opts = options || {}
  const base = opts.root || ROOT
  let state = build(base)
  const clients = new Set()
  const api = opts.api === false
    ? null
    : createApiApp({
      dbPath: opts.dbPath,
      memoryOnly: opts.memoryDb !== undefined ? !!opts.memoryDb : base !== ROOT,
      debugMode: true,
      allowDevReset: true,
      verifyCooldownMs: opts.verifyCooldownMs,
      silentLog: opts.silentApiLog !== undefined ? !!opts.silentApiLog : base !== ROOT
    })

  const broadcast = function (event, data) {
    const msg = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'
    clients.forEach(function (res) { res.write(msg) })
  }

  const rebuild = function () {
    let next
    try {
      next = build(base)
    } catch (err) {
      console.error('[preview] 重新编译失败：' + err.message)
      return
    }
    next.problems.forEach(function (p) { console.error('[preview] ' + p) })
    const stylesOnly = next.version === state.version && next.cssHash !== state.cssHash
    const changed = next.version !== state.version || next.cssHash !== state.cssHash
    state = next
    if (!changed) return
    if (stylesOnly) broadcast('css', { css: next.css })
    else broadcast('reload', { version: next.version })
  }

  let watcher = null
  if (opts.watch !== false) {
    let timer = null
    try {
      watcher = fs.watch(base, { recursive: true }, function (event, filename) {
        if (!filename) return
        const rel = String(filename).replace(/\\/g, '/')
        if (IGNORED.some(function (p) { return rel === p || rel.indexOf(p + '/') === 0 })) return
        clearTimeout(timer)
        timer = setTimeout(rebuild, 80)
      })
      watcher.on('error', function (err) { console.warn('[preview] 文件监听出错：' + err.message) })
    } catch (err) {
      console.warn('[preview] 文件监听不可用，改动后请手动刷新：' + err.message)
    }
  }

  const keepAlive = setInterval(function () {
    clients.forEach(function (res) { res.write(': ping\n\n') })
  }, 20000)
  keepAlive.unref()

  const server = http.createServer(function (req, res) {
    // 只接受本机地址，防止别的网站通过 DNS 重绑定访问这个服务
    const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
    const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === ''
    if (!local && opts.allowAnyHost !== true) {
      send(res, 403, 'text/plain; charset=utf-8', 'Forbidden', req.method === 'HEAD')
      return
    }

    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
    } catch (err) {
      send(res, 400, 'text/plain; charset=utf-8', 'Bad Request', req.method === 'HEAD')
      return
    }
    if (pathname.indexOf('\0') >= 0) {
      send(res, 400, 'text/plain; charset=utf-8', 'Bad Request', req.method === 'HEAD')
      return
    }

    if (api && (pathname === '/api' || pathname.indexOf('/api/') === 0)) {
      api.handle(req, res)
      return
    }

    const headOnly = req.method === 'HEAD'
    if (req.method !== 'GET' && !headOnly) {
      send(res, 405, 'text/plain; charset=utf-8', 'Method Not Allowed', headOnly)
      return
    }

    if (pathname === '/' || pathname === '/index.html') {
      send(res, 200, 'text/html; charset=utf-8', readText(path.join(RUNTIME_DIR, 'index.html')), headOnly)
      return
    }
    if (pathname === '/__preview/bundle.js') {
      send(res, 200, 'application/javascript; charset=utf-8', state.js, headOnly)
      return
    }
    if (pathname === '/__preview/styles.json') {
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(state.css), headOnly)
      return
    }
    if (pathname.indexOf('/__preview/runtime/') === 0) {
      const name = pathname.slice('/__preview/runtime/'.length)
      if (!RUNTIME_FILES.has(name)) {
        send(res, 404, 'text/plain; charset=utf-8', 'Not Found', headOnly)
        return
      }
      send(res, 200, 'application/javascript; charset=utf-8', readText(path.join(RUNTIME_DIR, name)), headOnly)
      return
    }
    if (pathname === '/__preview/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      res.write('retry: 1000\n')
      res.write('event: hello\ndata: ' + JSON.stringify({ version: state.version }) + '\n\n')
      clients.add(res)
      req.on('close', function () { clients.delete(res) })
      return
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }

    // 静态资源：只提供图片等媒体文件，且不能是隐藏文件、不能越出项目目录
    const ext = path.extname(pathname).toLowerCase()
    const segments = pathname.split('/')
    const hidden = segments.some(function (s) { return s.charAt(0) === '.' })
    const abs = path.join(base, pathname)
    if (!IMAGE_MIME[ext] || hidden || !isInsideRoot(abs, base)) {
      send(res, 404, 'text/plain; charset=utf-8', 'Not Found', headOnly)
      return
    }
    fs.stat(abs, function (err, stat) {
      if (err || !stat.isFile()) {
        send(res, 404, 'text/plain; charset=utf-8', 'Not Found', headOnly)
        return
      }
      res.writeHead(200, {
        'Content-Type': IMAGE_MIME[ext],
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache'
      })
      if (headOnly) res.end()
      else fs.createReadStream(abs).pipe(res)
    })
  })

  server.on('close', function () {
    clearInterval(keepAlive)
    if (watcher) watcher.close()
    clients.forEach(function (res) { res.end() })
    clients.clear()
  })

  return { server: server, rebuild: rebuild, state: function () { return state }, api: api }
}

function parseArgs(argv) {
  const args = { port: 5173, host: '127.0.0.1', watch: true, explicitPort: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' && argv[i + 1]) { args.port = parseInt(argv[++i], 10) || 0; args.explicitPort = true }
    else if (a === '--host' && argv[i + 1]) args.host = argv[++i]
    else if (a === '--no-watch') args.watch = false
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

function listen(server, port, host, explicitPort) {
  return new Promise(function (resolve, reject) {
    let tries = 0
    const attempt = function (p) {
      const onError = function (err) {
        if (err.code === 'EADDRINUSE' && !explicitPort && tries < 20) {
          tries++
          attempt(p + 1)
          return
        }
        reject(err)
      }
      server.once('error', onError)
      server.listen(p, host, function () {
        server.removeListener('error', onError)
        resolve(p)
      })
    }
    attempt(port)
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法：node tools/preview/server.js [--port 5173] [--host 127.0.0.1] [--no-watch]')
    return
  }
  let preview
  try {
    preview = createServer({ watch: args.watch, allowAnyHost: args.host !== '127.0.0.1' && args.host !== 'localhost' && args.host !== '::1' })
  } catch (err) {
    console.error('无法编译小程序：' + err.message)
    process.exit(1)
  }
  preview.state().problems.forEach(function (p) { console.error('[preview] ' + p) })

  let port
  try {
    port = await listen(preview.server, args.port, args.host, args.explicitPort)
  } catch (err) {
    console.error('无法启动服务：' + err.message)
    process.exit(1)
  }
  const shown = args.host === '0.0.0.0' || args.host === '::' ? 'localhost' : args.host
  console.log('预览已启动：http://' + shown + ':' + port + '/')
  console.log('在浏览器打开上面的地址；改动 pages/、data/、services/、utils/、app.* 后页面会自动刷新。')
  console.log('按 Ctrl+C 停止。')
}

if (require.main === module) {
  main().catch(function (err) {
    console.error(err)
    process.exit(1)
  })
}

module.exports = { createServer, build, resolveModule, ROOT }
