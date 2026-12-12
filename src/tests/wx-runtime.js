'use strict'

/**
 * 在 Node 里模拟微信小程序运行时，让页面 JS 可以脱离开发者工具直接执行。
 *
 * 模拟范围：
 * - 全局对象 Page / App / getApp / getCurrentPages
 * - wx：存储（可“关闭重开”：clear() 丢掉内存里的 Storage，但保留落盘快照）、
 *   导航、Toast / Modal / Loading、剪贴板、扫码、图片选择与压缩、预览图等。
 *   不传 success/fail 的 API 返回 Promise，与真机一致。
 * - setData 支持 'a.b'、'batch.books[0].selected' 这样的路径写法。
 *
 * 不模拟：渲染。WXML 由 tests/static.test.js 做静态检查。
 */

const path = require('path')
const fs = require('fs')

const ROOT = path.join(__dirname, '..')

/* ---------- 深拷贝与路径读写 ---------- */

function clone(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

// 把 'batch.books[0].selected' 拆成 ['batch', 'books', '0', 'selected']
function parsePath(key) {
  const parts = []
  key.split('.').forEach(function (segment) {
    const re = /([^\[\]]+)|\[(\d+)\]/g
    let m
    while ((m = re.exec(segment))) parts.push(m[1] !== undefined ? m[1] : m[2])
  })
  return parts
}

function getByPath(target, parts) {
  let node = target
  for (let i = 0; i < parts.length; i++) {
    if (node == null) return undefined
    node = node[parts[i]]
  }
  return node
}

function setByPath(target, parts, value) {
  let node = target
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    const nextIsIndex = /^\d+$/.test(parts[i + 1])
    if (node[key] == null || typeof node[key] !== 'object') node[key] = nextIsIndex ? [] : {}
    node = node[key]
  }
  node[parts[parts.length - 1]] = value
}

/* ---------- 运行时 ---------- */

function createRuntime(options) {
  const opts = options || {}
  const modules = {}
  const pageStack = []
  let storage = {}
  let disk = opts.disk || null // “落盘”的 Storage 快照；关闭重开时从这里恢复
  let wxOverrides = {}
  const calls = {
    toast: [],
    modal: [],
    loading: [],
    navigateTo: [],
    switchTab: [],
    navigateBack: 0,
    clipboard: [],
    previewImage: [],
    scanCode: 0,
    actionSheet: 0,
    chooseMedia: 0,
    compressImage: []
  }

  let appInstance = null

  const wx = {
    getStorageSync: function (key) {
      return Object.prototype.hasOwnProperty.call(storage, key) ? clone(storage[key]) : ''
    },
    setStorageSync: function (key, value) {
      storage[key] = clone(value)
    },
    removeStorageSync: function (key) {
      delete storage[key]
    },
    clearStorageSync: function () {
      storage = {}
    },

    showToast: function (options) {
      calls.toast.push(clone(options || {}))
      if (options && typeof options.success === 'function') options.success()
    },
    hideToast: function () {},
    showLoading: function (options) {
      calls.loading.push({ type: 'show', options: clone(options || {}) })
    },
    hideLoading: function () {
      calls.loading.push({ type: 'hide' })
    },
    showModal: function (options) {
      calls.modal.push(clone(options || {}))
      const result = wxOverrides.modal ? wxOverrides.modal(options) : { confirm: true, cancel: false }
      if (options && typeof options.success === 'function') options.success(result)
      return Promise.resolve(result)
    },
    showActionSheet: function (options) {
      calls.actionSheet++
      if (wxOverrides.actionSheet) return wxOverrides.actionSheet(options)
      const index = wxOverrides.actionSheetIndex == null ? 0 : wxOverrides.actionSheetIndex
      return Promise.resolve({ tapIndex: index })
    },

    navigateTo: function (options) {
      calls.navigateTo.push(options.url)
      if (options && typeof options.success === 'function') options.success()
    },
    redirectTo: function (options) {
      calls.navigateTo.push(options.url)
    },
    switchTab: function (options) {
      calls.switchTab.push(options.url)
      if (options && typeof options.success === 'function') options.success()
    },
    navigateBack: function () {
      calls.navigateBack++
    },
    stopPullDownRefresh: function () {
      calls.stopPullDownRefresh = (calls.stopPullDownRefresh || 0) + 1
    },

    setClipboardData: function (options) {
      calls.clipboard.push(options.data)
      if (wxOverrides.clipboard === 'fail') {
        if (options && typeof options.fail === 'function') options.fail({ errMsg: 'setClipboardData:fail' })
        return
      }
      if (options && typeof options.success === 'function') options.success()
    },
    previewImage: function (options) {
      calls.previewImage.push(clone(options || {}))
    },

    scanCode: function (options) {
      calls.scanCode++
      if (wxOverrides.scanCode) return wxOverrides.scanCode(options)
      return Promise.resolve({ result: '9787040396638', scanType: 'EAN_13' })
    },
    chooseMedia: function (options) {
      calls.chooseMedia++
      if (wxOverrides.chooseMedia) return wxOverrides.chooseMedia(options)
      const files = []
      const count = options && options.count ? options.count : 1
      for (let i = 0; i < count; i++) {
        files.push({ tempFilePath: 'wxfile://temp/photo-' + calls.chooseMedia + '-' + i + '.jpg', size: 200000 })
      }
      return Promise.resolve({ tempFiles: files })
    },
    compressImage: function (options) {
      calls.compressImage.push({ src: options.src, quality: options.quality })
      if (wxOverrides.compressImage === 'fail') {
        if (typeof options.fail === 'function') options.fail({ errMsg: 'compressImage:fail' })
        return
      }
      const target = options.src.replace('temp', 'compressed')
      if (typeof options.success === 'function') options.success({ tempFilePath: target })
    }
  }

  // 页面文件不导出任何东西，而是调用全局 Page(definition)。这里把最近一次注册的 definition 记下来。
  let lastDefinition = null

  function instantiate(definition) {
    const page = Object.create(definition)
    page.data = clone(definition.data || {})
    page.setDataCalls = []
    page.setData = function (patch) {
      const next = clone(patch)
      page.setDataCalls.push(next)
      Object.keys(next).forEach(function (key) {
        setByPath(page.data, parsePath(key), next[key])
      })
    }
    page.__definition = definition
    return page
  }

  function Page(definition) {
    lastDefinition = definition
    return instantiate(definition)
  }

  function App(definition) {
    const app = Object.create(definition)
    app.data = clone(definition.data || {})
    return app
  }

  const sandbox = {
    wx: wx,
    Page: Page,
    App: App,
    getApp: function () { return appInstance },
    getCurrentPages: function () { return pageStack.slice() },
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval,
    Promise: Promise,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Number: Number,
    String: String,
    Array: Array,
    Object: Object,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  }

  /* ---------- 模块加载（带缓存，模拟小程序 CommonJS） ---------- */

  function load(file) {
    const full = path.resolve(file)
    if (modules[full]) return modules[full].exports
    const source = fs.readFileSync(full, 'utf8')
    const module = { exports: {} }
    modules[full] = module
    const localRequire = function (request) {
      if (request.charAt(0) !== '.') throw new Error('测试运行时不支持非相对路径 require：' + request)
      return load(path.resolve(path.dirname(full), request))
    }
    const names = Object.keys(sandbox)
    const values = names.map(function (name) { return sandbox[name] })
    // eslint-disable-next-line no-new-func
    const factory = new Function('require', 'module', 'exports', names.join(','), source)
    factory.call(module.exports, localRequire, module, module.exports, ...values)
    return module.exports
  }

  /** 加载页面文件，返回它传给 Page() 的定义（不创建实例）。 */
  function loadPage(file) {
    const before = lastDefinition
    lastDefinition = null
    load(file)
    const definition = lastDefinition
    lastDefinition = before
    if (!definition || typeof definition !== 'object' || !definition.data) {
      throw new Error(file + ' 没有调用 Page()')
    }
    return definition
  }

  /** 加载一个页面文件并创建页面实例。options 是 onLoad 的参数。 */
  function createPage(file, pageOptions) {
    const definition = loadPage(file)
    const page = instantiate(definition)
    pageStack.push(page)
    if (typeof page.onLoad === 'function') page.onLoad(pageOptions || {})
    return page
  }

  /** 启动 app.js（只触发 onLaunch）。 */
  function launchApp() {
    const definition = load(path.join(ROOT, 'app.js'))
    appInstance = App(definition)
    if (typeof appInstance.onLaunch === 'function') appInstance.onLaunch()
    return appInstance
  }

  /* ---------- 测试辅助 ---------- */

  // 等所有已排队的微任务和定时器跑完。页面里的 Promise 链都不长，轮询到空闲即可。
  function flush(rounds) {
    const total = rounds || 20
    let chain = Promise.resolve()
    for (let i = 0; i < total; i++) {
      chain = chain.then(function () {
        return new Promise(function (resolve) { setTimeout(resolve, 0) })
      })
    }
    return chain
  }

  function pathExists(url) {
    if (typeof url !== 'string' || url.charAt(0) !== '/') return true // 临时文件路径（wxfile://）等
    return fs.existsSync(path.join(ROOT, url.replace(/^\//, '')))
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms) })
  }

  return {
    wx: wx,
    load: load,
    loadPage: loadPage,
    createPage: createPage,
    launchApp: launchApp,
    pageStack: pageStack,
    calls: calls,
    flush: flush,
    wait: wait,
    pathExists: pathExists,
    getByPath: function (target, key) { return getByPath(target, parsePath(key)) },

    /** 改写某个 wx API 的行为，例如 mock.wx.scanCode = () => Promise.reject({ errMsg: 'scanCode:fail cancel' }) */
    setWx: function (overrides) {
      wxOverrides = Object.assign({}, wxOverrides, overrides)
    },

    /** 关闭小程序：丢掉内存里的 Storage，但把当前内容“落盘”。 */
    close: function () {
      disk = clone(storage)
      storage = {}
      Object.keys(modules).forEach(function (key) { delete modules[key] })
      pageStack.length = 0
      appInstance = null
    },

    /** 重新打开：清空模块缓存，从落盘快照恢复 Storage。 */
    reopen: function () {
      Object.keys(modules).forEach(function (key) { delete modules[key] })
      pageStack.length = 0
      appInstance = null
      storage = disk ? clone(disk) : {}
      return storage
    },

    /** 不经过关闭重开，直接清空 Storage（用于隔离用例）。 */
    resetStorage: function () {
      storage = {}
      disk = null
    },

    storage: function () {
      return clone(storage)
    },

    /** 当前 Storage 序列化后的体积（字节），用来对照 10MB 上限。 */
    storageBytes: function () {
      return JSON.stringify(storage).length
    }
  }
}

module.exports = { createRuntime: createRuntime, ROOT: ROOT }
