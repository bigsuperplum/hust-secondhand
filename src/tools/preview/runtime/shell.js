/* 预览器外壳：wx 接口模拟、App/Page 注册、页面栈与路由、tabBar、setData、导航栏、手机外壳。
 * 数据来自服务端打包的 window.__PREVIEW_BUNDLE（见 ../server.js）。 */
;(function (global) {
  'use strict'

  var BUNDLE = global.__PREVIEW_BUNDLE
  var APP = BUNDLE.app
  var R = global.__previewRender
  var UI = global.__previewUI

  var errors = []
  var pages = {} // route → { def, config }
  var appDef = null
  var stack = [] // [{ route, options, instance, root, oldVnode, config, title, scrollTop, shown }]
  var tabRoutes = {}
  APP.tabBar.list.forEach(function (item) { tabRoutes[item.pagePath.replace(/^\//, '')] = true })

  var P = global.__preview = {
    errors: errors,
    listeners: [],
    appInstance: null,
    systemInfo: null,
    registering: null,
    savedFiles: [] // getFileSystemManager().saveFile 收到的临时路径
  }

  /* ---------- 存储（用 localStorage 模拟 wx.setStorageSync） ---------- */

  var store = {}
  try {
    store = JSON.parse(global.localStorage.getItem('__preview_store__') || '{}') || {}
  } catch (err) { store = {} }
  function saveStore() {
    try { global.localStorage.setItem('__preview_store__', JSON.stringify(store)) } catch (err) { /* 隐私模式下忽略 */ }
  }

  /* ---------- 工具 ---------- */

  function isThenable(v) {
    return !!v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function'
  }

  // 同时支持 success / fail / complete 回调和 Promise 两种调用方式。
  // 给了 fail 回调时不再 reject，和微信一样由回调处理；否则 reject 交给调用方 catch。
  function settle(opts, make) {
    var o = opts || {}
    var hasFail = typeof o.fail === 'function'
    return new Promise(function (resolve, reject) {
      var result
      try { result = make() } catch (err) { reject(err); return }
      if (isThenable(result)) result.then(resolve, reject)
      else resolve(result)
    }).then(function (res) {
      if (typeof o.success === 'function') o.success(res)
      if (typeof o.complete === 'function') o.complete(res)
      return res
    }, function (err) {
      if (typeof o.fail === 'function') o.fail(err)
      if (typeof o.complete === 'function') o.complete(err)
      if (hasFail) return undefined
      throw err
    })
  }

  function noop() {}

  function decodeParam(value) {
    try { return decodeURIComponent(value) } catch (err) { return value }
  }

  function parseUrl(url) {
    var raw = String(url || '')
    var hash = raw.indexOf('#')
    if (hash >= 0) raw = raw.slice(0, hash)
    var q = raw.indexOf('?')
    var route = (q < 0 ? raw : raw.slice(0, q)).replace(/^\//, '')
    var options = {}
    if (q >= 0) {
      raw.slice(q + 1).split('&').forEach(function (pair) {
        if (!pair) return
        var eq = pair.indexOf('=')
        var k = decodeParam(eq < 0 ? pair : pair.slice(0, eq))
        options[k] = eq < 0 ? '' : decodeParam(pair.slice(eq + 1))
      })
    }
    return { route: route, options: options, query: q >= 0 ? raw.slice(q + 1) : '' }
  }

  function currentPage() { return stack[stack.length - 1] || null }

  /* ---------- 页面实例 ---------- */

  function setDataPath(target, path, value) {
    var keys = String(path).replace(/\[(\d+)\]/g, '.$1').split('.')
    var cur = target
    for (var i = 0; i < keys.length - 1; i++) {
      var k = keys[i]
      if (cur[k] === null || typeof cur[k] !== 'object') {
        // 中间节点缺失时按下一段是数字还是字符串来补
        cur[k] = /^\d+$/.test(keys[i + 1]) ? [] : {}
      }
      cur = cur[k]
    }
    var last = keys[keys.length - 1]
    if (last !== '') cur[last] = value
  }

  function makeInstance(route, options) {
    var entry = pages[route]
    if (!entry) throw new Error('页面未注册：' + route)
    var def = entry.def
    var instance = {}
    var page = {
      route: route,
      options: options,
      instance: instance,
      template: BUNDLE.pages[route].template,
      config: entry.config || {},
      root: null,
      oldVnode: null,
      title: '',
      scrollTop: 0,
      shown: false,
      renderQueued: false,
      reachArmed: true
    }
    Object.keys(def).forEach(function (key) {
      if (key !== 'data') instance[key] = def[key]
    })
    instance.data = JSON.parse(JSON.stringify(def.data || {}))
    instance.setData = function (patch, callback) {
      if (patch) Object.keys(patch).forEach(function (key) { setDataPath(instance.data, key, patch[key]) })
      scheduleRender(page)
      if (typeof callback === 'function') Promise.resolve().then(callback)
    }
    instance.getOpenerEventChannel = function () { return { emit: noop, on: noop, off: noop } }
    instance.selectComponent = function () { return null }
    instance.getPageId = function () { return stack.indexOf(page) }
    instance.getTabBar = function () { return null }
    instance.animate = function () {}
    instance.createIntersectionObserver = function () {
      return { relativeToViewport: function () { return this }, observe: noop, disconnect: noop }
    }
    return page
  }

  function callLifecycle(page, name, arg) {
    if (!page) return
    var fn = page.instance[name]
    if (typeof fn !== 'function') return
    try {
      fn.call(page.instance, arg)
    } catch (err) {
      R.report('page', { page: page.route, hook: name, message: err && err.message ? err.message : String(err), stack: err && err.stack })
    }
  }

  function renderPage(page) {
    if (!page.root || !page.root.isConnected) return
    var vnode = R.renderTemplate(page.template, page.instance.data)
    R.patch(page.root, page.oldVnode, vnode)
    page.oldVnode = vnode
  }

  function scheduleRender(page) {
    if (page.renderQueued) return
    page.renderQueued = true
    Promise.resolve().then(function () {
      page.renderQueued = false
      if (stack.indexOf(page) < 0) return
      renderPage(page)
      // 列表加载后变长、页面不再贴着底部：允许下一次触底再次触发 onReachBottom
      if (page === currentPage() && !nearBottom(page)) page.reachArmed = true
    })
  }

  /* ---------- 页面栈 ---------- */

  function body() { return document.getElementById('wx-body') }

  // 只显示栈顶页面；切换时保存离开页的滚动位置、恢复回来页的滚动位置，并触发 onShow
  function syncTop() {
    var top = currentPage()
    stack.forEach(function (page) { page.root.hidden = page !== top })
    if (!top) return
    body().scrollTop = top.scrollTop || 0
    if (!top.shown) {
      top.shown = true
      callLifecycle(top, 'onShow')
    }
  }

  function hideTop(page) {
    if (!page || !page.shown) return
    page.shown = false
    page.scrollTop = body().scrollTop
    callLifecycle(page, 'onHide')
  }

  function mountPage(page) {
    var root = document.createElement('div')
    root.className = 'wx-page'
    root.hidden = true
    body().appendChild(root)
    page.root = root
    R.attachEvents(page)
    callLifecycle(page, 'onLoad', page.options)
    syncTop()
    page.title = page.config.navigationBarTitleText || APP.window.navigationBarTitleText || ''
    callLifecycle(page, 'onReady')
    updateChrome()
    renderPage(page)
  }

  function unmountPage(page) {
    hideTop(page)
    callLifecycle(page, 'onUnload')
    if (page.root && page.root.parentNode) page.root.parentNode.removeChild(page.root)
    page.oldVnode = null
  }

  // 记录最近一次由路由写入的地址；hashchange 里地址与它相同就说明是路由自己改的，不是用户后退
  var expectedHash = null
  function setHash(url) {
    if (global.location.hash === '#' + url) return
    expectedHash = '#' + url
    global.location.hash = url
  }

  /* ---------- 路由接口 ---------- */

  function assertRoute(route) {
    if (!pages[route]) throw new Error('页面不存在：' + route)
  }

  function navigateTo(opts) {
    return settle(opts, function () {
      var u = parseUrl(opts.url)
      assertRoute(u.route)
      if (tabRoutes[u.route]) throw new Error('不能 navigateTo 到 tabBar 页面：' + u.route)
      hideTop(currentPage())
      var page = makeInstance(u.route, u.options)
      page.query = u.query
      stack.push(page)
      UI.reset()
      mountPage(page)
      setHash('/' + u.route + (u.query ? '?' + u.query : ''))
    })
  }

  function redirectTo(opts) {
    return settle(opts, function () {
      var u = parseUrl(opts.url)
      assertRoute(u.route)
      var top = currentPage()
      if (top) { unmountPage(top); stack.pop() }
      var page = makeInstance(u.route, u.options)
      page.query = u.query
      stack.push(page)
      UI.reset()
      mountPage(page)
      setHash('/' + u.route + (u.query ? '?' + u.query : ''))
    })
  }

  // 弹出栈顶到 target 之间的所有页面（都只可能是非 tab 页）
  function popTo(index) {
    while (stack.length - 1 > index) unmountPage(stack.pop())
  }

  // tab 页在微信里是保活的：切换时清掉所有非 tab 页，目标 tab 页已存在就直接显示（保留滚动位置和筛选状态）
  function switchTab(opts) {
    return settle(opts, function () {
      var u = parseUrl(opts.url)
      assertRoute(u.route)
      for (var i = stack.length - 1; i >= 0; i--) {
        if (!tabRoutes[stack[i].route]) unmountPage(stack.splice(i, 1)[0])
      }
      var top = currentPage()
      if (top && top.route === u.route) {
        UI.reset()
        syncTop()
        updateChrome()
        return
      }
      var existing = -1
      stack.forEach(function (p, i) { if (p.route === u.route) existing = i })
      hideTop(top)
      UI.reset()
      if (existing >= 0) {
        stack.push(stack.splice(existing, 1)[0])
        syncTop()
        updateChrome()
      } else {
        var page = makeInstance(u.route, {})
        page.query = ''
        stack.push(page)
        mountPage(page)
      }
      setHash('/' + u.route)
    })
  }

  // tab 页是栈底，没有可返回的上一页
  function navigateBack(opts) {
    var o = opts || {}
    return settle(o, function () {
      var top = currentPage()
      // 只有一层页面时没有可返回的上一页（与微信一致）；页面自己负责回首页
      if (!top || stack.length <= 1) return
      var delta = o.delta === undefined ? 1 : Number(o.delta)
      while (delta-- > 0 && !tabRoutes[currentPage().route]) unmountPage(stack.pop())
      UI.reset()
      syncTop()
      updateChrome()
      setHash('/' + currentPage().route)
    })
  }

  P.currentPage = currentPage
  P.stack = function () { return stack.map(function (p) { return p.route }) }
  P.store = function () { return store }

  P.navigateByElement = function (el) {
    var v = el.__vnode
    var url = v && v.attrs.url
    if (!url) return
    var u = parseUrl(url)
    if (tabRoutes[u.route]) switchTab({ url: url })
    else if (v.attrs['open-type'] === 'redirect') redirectTo({ url: url })
    else navigateTo({ url: url })
  }

  P.openPicker = function (el) {
    var v = el.__vnode
    if (v.attrs.disabled) return
    var range = Array.isArray(v.attrs.range) ? v.attrs.range : []
    var key = v.attrs['range-key']
    var current = Number(v.attrs.value) || 0
    UI.showSheet(range.map(function (item, i) {
      var label = key && item && typeof item === 'object' ? item[key] : String(item)
      return {
        text: label,
        active: i === current,
        onTap: function () { R.dispatch(currentPage(), 'change', { target: el }, { value: String(i) }) }
      }
    }), null, v.attrs['header-text'] || '请选择')
  }

  P.share = function () {
    var page = currentPage()
    var info = { title: '', path: '', imageUrl: '' }
    if (page) {
      var fn = page.instance.onShareAppMessage
      if (typeof fn === 'function') {
        try {
          var res = fn.call(page.instance, { from: 'button', target: null })
          if (res) info = Object.assign(info, res)
        } catch (err) {
          R.report('page', { page: page.route, hook: 'onShareAppMessage', message: String(err) })
        }
      }
    }
    showShareCard(info)
  }

  function showShareCard(info) {
    var mask = document.createElement('div')
    mask.className = 'wx-share-mask'
    var box = document.createElement('div')
    box.className = 'wx-share'
    var title = document.createElement('div')
    title.className = 'wx-share-title'
    title.textContent = '转发（预览）'
    var card = document.createElement('div')
    card.className = 'wx-share-card'
    if (info.imageUrl) {
      var img = document.createElement('img')
      img.alt = ''
      img.src = info.imageUrl
      img.onerror = function () { img.remove() }
      card.appendChild(img)
    }
    var text = document.createElement('div')
    text.className = 'wx-share-text'
    text.textContent = info.title
    var path = document.createElement('div')
    path.className = 'wx-share-path'
    path.textContent = info.path
    card.appendChild(text)
    card.appendChild(path)
    var hint = document.createElement('div')
    hint.className = 'wx-share-hint'
    hint.textContent = '真实环境里这里会打开微信转发面板'
    box.appendChild(title)
    box.appendChild(card)
    box.appendChild(hint)
    mask.appendChild(box)
    mask.addEventListener('click', function () { mask.remove() })
    document.getElementById('wx-ui-layer').appendChild(mask)
  }

  /* ---------- 导航栏与 tabBar ---------- */

  // app.json 里 tabBar 的 pagePath 可能带也可能不带前导斜杠，比较前统一去掉
  function tabIndex(route) {
    return APP.tabBar.list.map(function (tab) { return tab.pagePath.replace(/^\//, '') }).indexOf(route)
  }

  function updateChrome() {
    var page = currentPage()
    if (!page) return
    document.getElementById('wx-nav-title').textContent = page.title
    // tab 页没有可返回的上一页：即使栈里留着之前访问过的其他 tab 页，也不显示返回按钮
    var active = tabIndex(page.route)
    document.getElementById('wx-nav-back').hidden = stack.length <= 1 || active >= 0
    var bar = document.getElementById('wx-tabbar')
    bar.hidden = active < 0
    Array.prototype.forEach.call(bar.children, function (item, i) {
      var tab = APP.tabBar.list[i]
      item.classList.toggle('wx-tabbar-item-active', i === active)
      item.querySelector('img').src = '/' + (i === active ? tab.selectedIconPath : tab.iconPath)
      item.querySelector('span').textContent = tab.text
    })
    P.listeners.forEach(function (fn) {
      try { fn() } catch (err) { /* 监听器出错不影响页面 */ }
    })
  }

  function buildTabBar() {
    var bar = document.getElementById('wx-tabbar')
    bar.textContent = ''
    APP.tabBar.list.forEach(function (tab, i) {
      var item = document.createElement('div')
      item.className = 'wx-tabbar-item'
      item.setAttribute('data-tab', String(i))
      var img = document.createElement('img')
      img.alt = ''
      img.src = '/' + tab.iconPath
      var label = document.createElement('span')
      item.appendChild(img)
      item.appendChild(label)
      item.addEventListener('click', function () {
        var page = currentPage()
        if (page && tabIndex(page.route) === i) return
        switchTab({ url: tab.pagePath })
      })
      bar.appendChild(item)
    })
    var rootStyle = document.documentElement.style
    bar.style.color = APP.tabBar.color || '#7A7E83'
    bar.style.backgroundColor = APP.tabBar.backgroundColor || '#fff'
    rootStyle.setProperty('--wx-tabbar-active', APP.tabBar.selectedColor || '#07C160')
    rootStyle.setProperty('--wx-nav-bg', APP.window.navigationBarBackgroundColor || '#fff')
    rootStyle.setProperty('--wx-nav-color', APP.window.navigationBarTextStyle === 'white' ? '#fff' : '#000')
    rootStyle.setProperty('--wx-page-bg', APP.window.backgroundColor || '#fff')
  }

  /* ---------- 页面滚动：onPageScroll / onReachBottom ---------- */

  // 距离底部是否在 onReachBottomDistance 之内
  function nearBottom(page) {
    var el = body()
    var reach = page.config.onReachBottomDistance === undefined ? 50 : Number(page.config.onReachBottomDistance)
    return el.scrollHeight - el.scrollTop - el.clientHeight <= reach
  }

  function onBodyScroll() {
    var page = currentPage()
    if (!page) return
    var el = body()
    try {
      if (typeof page.instance.onPageScroll === 'function') page.instance.onPageScroll({ scrollTop: el.scrollTop })
    } catch (err) {
      R.report('page', { page: page.route, hook: 'onPageScroll', message: String(err) })
    }
    if (!nearBottom(page)) {
      page.reachArmed = true
      return
    }
    // 到达底部只触发一次；离开底部（或列表加载后变长）才允许再次触发
    if (!page.reachArmed) return
    page.reachArmed = false
    callLifecycle(page, 'onReachBottom')
  }

  /* ---------- wx ---------- */

  var wx = {
    // 基础
    getSystemInfoSync: function () { return P.systemInfo },
    getSystemInfo: function (o) { return settle(o, function () { return P.systemInfo }) },
    getWindowInfo: function () { return P.systemInfo },
    getDeviceInfo: function () { return P.systemInfo },
    getAppBaseInfo: function () { return P.systemInfo },
    getMenuButtonBoundingClientRect: function () {
      return { width: 87, height: 32, top: 26, right: 365, bottom: 58, left: 278 }
    },
    getApp: function () { return P.appInstance },
    getCurrentPages: function () { return stack.map(function (p) { return p.instance }) },
    nextTick: function (fn) { Promise.resolve().then(fn) },
    canIUse: function () { return true },
    onError: function (fn) { P.wxErrorHandler = fn },
    setKeepScreenOn: noop,
    showShareMenu: noop,
    hideHomeButton: noop,
    setBackgroundColor: noop,
    setBackgroundTextStyle: noop,

    // 存储
    setStorageSync: function (key, value) { store[key] = JSON.parse(JSON.stringify(value)); saveStore() },
    getStorageSync: function (key) { return key in store ? JSON.parse(JSON.stringify(store[key])) : '' },
    removeStorageSync: function (key) { delete store[key]; saveStore() },
    clearStorageSync: function () { store = {}; saveStore() },
    getStorageInfoSync: function () { return { keys: Object.keys(store), currentSize: 0, limitSize: 10240 } },
    setStorage: function (o) { return settle(o, function () { wx.setStorageSync(o.key, o.data) }) },
    getStorage: function (o) { return settle(o, function () { return { data: wx.getStorageSync(o.key) } }) },
    removeStorage: function (o) { return settle(o, function () { wx.removeStorageSync(o.key) }) },
    clearStorage: function (o) { return settle(o, function () { wx.clearStorageSync() }) },

    // 路由：四个接口直接复用页面栈的实现（内部已经处理 success / fail / complete 和 Promise）
    navigateTo: navigateTo,
    redirectTo: redirectTo,
    switchTab: switchTab,
    navigateBack: navigateBack,
    reLaunch: function (o) {
      return settle(o, function () {
        var u = parseUrl(o.url)
        assertRoute(u.route)
        while (stack.length) unmountPage(stack.pop())
        var page = makeInstance(u.route, u.options)
        page.query = u.query
        stack.push(page)
        UI.reset()
        mountPage(page)
        setHash('/' + u.route + (u.query ? '?' + u.query : ''))
      })
    },

    // 界面
    showToast: function (o) { UI.showToast(o); if (o && o.success) o.success() },
    hideToast: UI.hideToast,
    showLoading: function (o) { UI.showLoading(o); if (o && o.success) o.success() },
    hideLoading: UI.hideLoading,
    showModal: function (o) { return settle(o, function () { return UI.showModal(o) }) },
    showActionSheet: function (o) { return settle(o, function () { return UI.showActionSheet(o) }) },
    setNavigationBarTitle: function (o) {
      var page = currentPage()
      if (page && o) { page.title = o.title || page.title; updateChrome() }
      if (o && o.success) o.success()
    },
    setNavigationBarColor: noop,
    showNavigationBarLoading: noop,
    hideNavigationBarLoading: noop,
    startPullDownRefresh: function (o) { callLifecycle(currentPage(), 'onPullDownRefresh'); if (o && o.success) o.success() },
    stopPullDownRefresh: function (o) { if (o && o.success) o.success() },
    pageScrollTo: function (o) {
      body().scrollTo({ top: (o && o.scrollTop) || 0, behavior: o && o.duration === 0 ? 'auto' : 'smooth' })
      if (o && o.success) o.success()
    },

    // 媒体
    previewImage: function (o) { UI.previewImage(o); if (o && o.success) o.success() },
    chooseMedia: function (o) { return settle(o, function () { return UI.chooseMedia(o) }) },
    chooseImage: function (o) {
      return settle(o, function () {
        return UI.chooseMedia({ count: o && o.count, mediaType: ['image'] }).then(function (res) {
          var paths = res.tempFiles.map(function (f) { return f.tempFilePath })
          return { tempFilePaths: paths, tempFiles: res.tempFiles }
        })
      })
    },
    compressImage: function (o) { return settle(o, function () { return { tempFilePath: (o && o.src) || '' } }) },
    saveImageToPhotosAlbum: function (o) { return settle(o, function () { return { errMsg: 'saveImageToPhotosAlbum:ok' } }) },
    getFileSystemManager: function () {
      return {
        // 浏览器里的图片地址本来就一直有效，存文件只记一笔调用；页面拿到的长期路径和临时路径相同
        saveFile: function (o) {
          return settle(o, function () {
            var src = o && o.tempFilePath
            if (!src) throw { errMsg: 'saveFile:fail tempFilePath file not exist' }
            P.savedFiles.push(src)
            return { savedFilePath: src }
          })
        }
      }
    },

    // 设备
    scanCode: function (o) { return settle(o, function () { return UI.scanCode(o) }) },
    setClipboardData: function (o) {
      var data = (o && o.data) || ''
      return settle(o, function () {
        var legacy = function () {
          var ta = document.createElement('textarea')
          ta.value = data
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          var ok = false
          try { ok = document.execCommand('copy') } catch (err) { ok = false }
          ta.remove()
          if (!ok) throw { errMsg: 'setClipboardData:fail' }
        }
        var clip = global.navigator && global.navigator.clipboard
        if (clip && clip.writeText) return clip.writeText(data).catch(legacy)
        legacy()
      }).then(function () { return { data: data } })
    },
    makePhoneCall: function (o) { return settle(o, function () { return { errMsg: 'makePhoneCall:ok' } }) },
    vibrateShort: function (o) { return settle(o, function () { return { errMsg: 'vibrateShort:ok' } }) },
    getNetworkType: function (o) { return settle(o, function () { return { networkType: 'wifi' } }) },
    onNetworkStatusChange: noop,

    // 登录：开发预览环境下返回固定模拟 code，供 /api/auth/wx-login 联调
    login: function (o) {
      return settle(o, function () { return { code: 'preview_wx_code', errMsg: 'login:ok' } })
    },

    // 网络：通过 fetch 对接后端 HTTP API（默认走预览服务挂载的 /api/*）
    request: function (o) {
      var opts = o || {}
      return settle(opts, function () {
        var url = String(opts.url || '')
        var method = String(opts.method || 'GET').toUpperCase()
        var headers = Object.assign({}, opts.header || {})
        var fetchOpts = { method: method, headers: headers }
        if (opts.data !== undefined && opts.data !== null) {
          if (method === 'GET' || method === 'HEAD') {
            if (typeof opts.data === 'object') {
              var qs = Object.keys(opts.data).map(function (k) {
                return encodeURIComponent(k) + '=' + encodeURIComponent(String(opts.data[k]))
              }).join('&')
              if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs
            }
          } else if (typeof opts.data === 'string') {
            fetchOpts.body = opts.data
          } else {
            if (!headers['Content-Type'] && !headers['content-type']) {
              headers['Content-Type'] = 'application/json'
            }
            fetchOpts.body = JSON.stringify(opts.data)
          }
        }
        return global.fetch(url, fetchOpts).then(function (res) {
          var ct = String(res.headers.get('content-type') || '').toLowerCase()
          var resHeaders = {}
          res.headers.forEach(function (v, k) { resHeaders[k] = v })
          return res.text().then(function (text) {
            var data = text
            if (ct.indexOf('application/json') >= 0) {
              try { data = JSON.parse(text) } catch (e) { /* 保留原文 */ }
            }
            return { data: data, statusCode: res.status, header: resHeaders, errMsg: 'request:ok' }
          })
        }, function (err) {
          throw { errMsg: 'request:fail ' + (err && err.message ? err.message : String(err)) }
        })
      })
    },
    uploadFile: function (o) { return settle(o, function () { throw { errMsg: 'uploadFile:fail 预览环境不支持上传' } }) },
    downloadFile: function (o) { return settle(o, function () { throw { errMsg: 'downloadFile:fail 预览环境不支持下载' } }) }
  }

  /* ---------- App / Page / Component 注册 ---------- */

  global.App = function (def) { appDef = def || {} }
  global.Page = function (def) {
    var reg = P.registering
    if (!reg) {
      R.report('page', { message: 'Page() 只能在页面脚本的顶层调用' })
      return
    }
    ;(Array.isArray(def) ? def : [def]).forEach(function (d) { pages[reg.route] = { def: d, config: reg.config } })
  }
  global.Component = function (def) {
    R.report('page', { message: '预览器暂不支持自定义组件：' + JSON.stringify((def && def.properties) || {}) })
  }
  global.Behavior = function (def) { return def }
  global.getApp = function () { return P.appInstance }
  global.getCurrentPages = wx.getCurrentPages
  global.wx = wx

  P.registerApp = function (factory) {
    try { factory() } catch (err) {
      R.report('app', { hook: 'load', message: err && err.message ? err.message : String(err), stack: err && err.stack })
    }
  }

  P.registerPage = function (route, config, factory) {
    var prev = P.registering
    P.registering = { route: route, config: config || {} }
    try { factory() } catch (err) {
      R.report('page', { page: route, hook: 'load', message: err && err.message ? err.message : String(err), stack: err && err.stack })
    }
    P.registering = prev
  }

  /* ---------- 外壳 ---------- */

  function setupShell() {
    var frame = document.getElementById('wx-frame')
    var el = body()

    var resize = function () {
      var w = frame.clientWidth || 375
      document.documentElement.style.setProperty('--rpx', (w / 750) + 'px')
    }
    resize()
    global.addEventListener('resize', resize)

    var width = frame.clientWidth || 375
    var height = el.clientHeight || 667
    P.systemInfo = {
      platform: 'devtools', system: 'preview', model: 'preview', brand: 'preview',
      windowWidth: width, windowHeight: height, screenWidth: width, screenHeight: height,
      statusBarHeight: 20, pixelRatio: global.devicePixelRatio || 1,
      safeArea: { top: 20, bottom: height, left: 0, right: width, width: width, height: height },
      SDKVersion: 'preview', language: 'zh_CN', benchmarkLevel: 50
    }

    el.addEventListener('scroll', onBodyScroll, { passive: true })
    document.getElementById('wx-nav-back').addEventListener('click', function () { navigateBack({}) })

    // 下拉刷新：按住页面顶部往下拖（触摸屏）；桌面上用顶部的“重置数据”旁的手势不模拟
    var pull = { startY: 0, active: false, dist: 0 }
    var indicator = document.getElementById('wx-pull')
    var pullEnd = function () {
      if (!pull.active) return
      pull.active = false
      var triggered = pull.dist >= 60
      pull.dist = 0
      indicator.style.height = ''
      indicator.style.opacity = ''
      if (triggered) callLifecycle(currentPage(), 'onPullDownRefresh')
    }
    el.addEventListener('touchstart', function (e) {
      pull.startY = e.touches[0].clientY
      pull.active = el.scrollTop <= 0
    }, { passive: true })
    el.addEventListener('touchmove', function (e) {
      if (!pull.active) return
      pull.dist = Math.max(0, Math.min(90, (e.touches[0].clientY - pull.startY) * 0.5))
      indicator.style.height = pull.dist + 'px'
      indicator.style.opacity = pull.dist > 0 ? '1' : '0'
    }, { passive: true })
    el.addEventListener('touchend', pullEnd)
    el.addEventListener('touchcancel', pullEnd)

    // 浏览器前进 / 后退：目标页面在栈里就退回去，否则按新页面打开
    global.addEventListener('hashchange', function () {
      if (global.location.hash === expectedHash) return
      var u = parseUrl(global.location.hash.replace(/^#/, ''))
      var top = currentPage()
      if (!pages[u.route]) return
      var url = '/' + u.route + (u.query ? '?' + u.query : '')
      if (top && top.route === u.route) {
        // 同一个页面换了参数：按新地址重新打开
        if (!tabRoutes[u.route] && u.query !== (top.query || '')) redirectTo({ url: url })
        return
      }
      var idx = -1
      stack.forEach(function (p, i) {
        if (i < stack.length - 1 && p.route === u.route) idx = i
      })
      if (idx >= 0) {
        popTo(idx)
        UI.reset()
        syncTop()
        updateChrome()
      } else if (tabRoutes[u.route]) {
        switchTab({ url: url })
      } else {
        navigateTo({ url: url })
      }
    })

    document.getElementById('wx-phone').hidden = false
  }

  function start() {
    setupShell()
    buildTabBar()

    var instance = {}
    if (appDef) {
      instance = Object.assign({}, appDef)
      instance.globalData = JSON.parse(JSON.stringify(appDef.globalData || {}))
    }
    P.appInstance = instance

    var initial = parseUrl(global.location.hash.replace(/^#/, '') || '/' + APP.pages[0])
    if (!pages[initial.route]) initial = { route: APP.pages[0], options: {}, query: '' }

    if (appDef && typeof appDef.onLaunch === 'function') {
      try { appDef.onLaunch.call(instance, { path: initial.route, query: initial.options, scene: 1001 }) } catch (err) {
        R.report('app', { hook: 'onLaunch', message: String(err), stack: err && err.stack })
      }
    }

    var page
    try {
      page = makeInstance(initial.route, initial.options)
    } catch (err) {
      R.report('app', { hook: 'start', message: err && err.message ? err.message : String(err) })
      return
    }
    page.query = initial.query || ''
    stack.push(page)
    mountPage(page)

    if (appDef && typeof appDef.onShow === 'function') {
      try { appDef.onShow.call(instance, { path: initial.route, query: initial.options, scene: 1001 }) } catch (err) {
        R.report('app', { hook: 'onShow', message: String(err), stack: err && err.stack })
      }
    }

    global.addEventListener('error', function (e) {
      R.report('window', { message: e.message, file: e.filename, line: e.lineno })
    })
    global.addEventListener('unhandledrejection', function (e) {
      var r = e.reason || {}
      R.report('promise', { message: r.message || r.errMsg || String(r), stack: r.stack })
    })

    P.ready = true
    document.documentElement.setAttribute('data-preview-ready', '1')
  }

  // 清空模拟的本地缓存并重置后端演示数据，然后重载恢复初始状态
  P.resetStore = function () {
    store = {}
    saveStore()
    var reload = function () { global.location.reload() }
    if (typeof global.fetch === 'function') {
      global.fetch('/api/dev/reset', { method: 'POST' }).then(reload, reload)
    } else {
      reload()
    }
  }

  P.start = start
})(window)
