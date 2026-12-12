/* 浏览器端渲染：WXML AST → 虚拟节点 → DOM。
 * 只做 mini-program 页面用得到的那部分语法：
 *   {{ }} 表达式、wx:if / wx:elif / wx:else、wx:for + wx:key、bind 与 catch 事件、data-*、hover-class。
 * 补丁时尽量复用已有 DOM，输入框的值只在数据真的变了时才写回，光标和输入法状态不会被打断。 */
;(function (global) {
  'use strict'

  var DOM_TAG = {
    view: 'div', text: 'span', image: 'img', button: 'button', input: 'input', textarea: 'textarea',
    navigator: 'div', picker: 'div', 'scroll-view': 'div', swiper: 'div', 'swiper-item': 'div',
    label: 'div', 'checkbox-group': 'div', checkbox: 'span', form: 'div'
  }
  var BOOL_ATTRS = ['disabled', 'focus', 'circular', 'indicator-dots', 'autoplay', 'vertical', 'scroll-x', 'scroll-y', 'checked', 'hidden', 'multiple', 'plain', 'loading']
  var OBJECT_FIT = { aspectFit: 'contain', aspectFill: 'cover', scaleToFill: 'fill' }

  /* ---------- 表达式 ---------- */

  var exprCache = {}
  function report(kind, info) {
    var list = global.__preview.errors
    var key = kind + '|' + JSON.stringify(info)
    if (list.some(function (e) { return e.key === key })) return
    list.push(Object.assign({ key: key, kind: kind }, info))
    if (global.console) console.error('[preview] ' + kind + ': ' + (info.message || JSON.stringify(info)))
    if (typeof global.__preview.onReport === 'function') global.__preview.onReport(list[list.length - 1])
  }

  function compileExpr(code) {
    if (exprCache[code]) return exprCache[code]
    var fn
    try {
      /* eslint-disable no-new-func */
      fn = new Function('d', 'with (d) { return (' + code + ') }')
    } catch (err) {
      fn = function () { throw err }
    }
    exprCache[code] = fn
    return fn
  }

  function evalExpr(code, scope) {
    try {
      return compileExpr(code)(scope)
    } catch (err) {
      report('expr', { code: code, message: err.message })
      return undefined
    }
  }

  // 把 "a{{x}}b{{y}}" 拆成 [文本, 表达式, 文本, ...]
  function splitMustache(raw) {
    var parts = []
    var i = 0
    var text = ''
    while (i < raw.length) {
      if (raw[i] === '{' && raw[i + 1] === '{') {
        var depth = 0
        var quote = ''
        var j = i
        for (; j < raw.length; j++) {
          var ch = raw[j]
          if (quote) {
            if (ch === '\\') j++
            else if (ch === quote) quote = ''
            continue
          }
          if (ch === '"' || ch === "'" || ch === '`') quote = ch
          else if (ch === '{') depth++
          else if (ch === '}') {
            depth--
            if (depth === 0) break
          }
        }
        if (text) { parts.push({ text: text }); text = '' }
        // j 停在闭合的双花括号里第二个 } 上：表达式到 j - 1 为止，下一个字符是 j + 1
        parts.push({ expr: raw.slice(i + 2, j - 1) })
        i = j + 1
        continue
      }
      text += raw[i++]
    }
    if (text) parts.push({ text: text })
    return parts
  }

  function toDisplay(value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'object') return Array.isArray(value) ? value.join(',') : '[object Object]'
    return String(value)
  }

  // 整个属性值就是一个 {{ }} 时保留原始类型（数字、布尔、数组），否则按字符串拼接
  function resolveAttr(raw, scope) {
    if (raw === '') return true
    var parts = splitMustache(raw)
    if (parts.length === 1 && parts[0].expr !== undefined) return evalExpr(parts[0].expr, scope)
    return parts.map(function (p) {
      return p.expr !== undefined ? toDisplay(evalExpr(p.expr, scope)) : p.text
    }).join('')
  }

  function evalText(raw, scope) {
    return splitMustache(raw).map(function (p) {
      return p.expr !== undefined ? toDisplay(evalExpr(p.expr, scope)) : p.text
    }).join('')
  }

  /* ---------- AST → 虚拟节点 ---------- */

  function camel(name) {
    return name.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase() })
  }

  function toArray(value) {
    if (Array.isArray(value)) return value
    if (typeof value === 'number' && isFinite(value)) {
      var list = []
      for (var i = 0; i < value; i++) list.push(i)
      return list
    }
    if (typeof value === 'string') return value.split('')
    return []
  }

  function renderNodes(nodes, scope, out) {
    var chain = null // 'open'：前面的 wx:if 为假，后面的 elif/else 还可以命中；'done'：已命中
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i]
      if (node.t === 'text') {
        out.push({ tag: '#text', text: evalText(node.v, scope), key: undefined })
        continue
      }
      var a = node.attrs
      if (a['wx:if'] !== undefined) {
        if (resolveAttr(a['wx:if'], scope)) { renderElement(node, scope, out); chain = 'done' } else chain = 'open'
        continue
      }
      if (a['wx:elif'] !== undefined) {
        if (chain === 'open' && resolveAttr(a['wx:elif'], scope)) { renderElement(node, scope, out); chain = 'done' }
        continue
      }
      if (a['wx:else'] !== undefined) {
        if (chain === 'open') { renderElement(node, scope, out); chain = 'done' }
        continue
      }
      chain = null
      renderElement(node, scope, out)
    }
  }

  function renderElement(node, scope, out) {
    var a = node.attrs
    if (a['wx:for'] !== undefined) {
      var list = toArray(resolveAttr(a['wx:for'], scope))
      var itemName = a['wx:for-item'] || 'item'
      var indexName = a['wx:for-index'] || 'index'
      var keyField = a['wx:key']
      for (var i = 0; i < list.length; i++) {
        var child = Object.create(scope)
        child[itemName] = list[i]
        child[indexName] = i
        var key
        if (keyField === '*this') key = 'k:' + toDisplay(list[i])
        else if (keyField) key = 'k:' + toDisplay(list[i] && typeof list[i] === 'object' ? list[i][keyField] : '')
        pushElement(node, child, out, list.length > 1 ? key : undefined)
      }
      return
    }
    pushElement(node, scope, out, undefined)
  }

  function pushElement(node, scope, out, key) {
    var attrs = {}
    var events = {}
    var dataset = {}
    Object.keys(node.attrs).forEach(function (name) {
      if (name.indexOf('wx:') === 0) return
      var value = resolveAttr(node.attrs[name], scope)
      var m = /^(bind|catch|mut-bind):?(.+)$/.exec(name)
      if (m) {
        events[m[2]] = { name: String(value), catch: m[1] === 'catch' }
      } else if (name.indexOf('data-') === 0) {
        dataset[camel(name.slice(5))] = value
      } else {
        attrs[name] = value
      }
    })
    var vnode = { tag: node.tag, key: key, attrs: attrs, events: events, dataset: dataset, children: [] }
    renderNodes(node.children, scope, vnode.children)
    if (node.tag === 'block') {
      // block 不产生元素，直接把子节点放进父级
      for (var i = 0; i < vnode.children.length; i++) out.push(vnode.children[i])
      return
    }
    out.push(vnode)
  }

  function renderTemplate(tpl, data) {
    var scope = Object.assign(Object.create(null), data)
    var root = { tag: 'root', key: undefined, attrs: {}, events: {}, dataset: {}, children: [] }
    renderNodes(tpl.children, scope, root.children)
    return root
  }

  /* ---------- 虚拟节点 → DOM ---------- */

  function childContainer(el, v) {
    if (v.tag === 'swiper') return el.querySelector(':scope > .wx-swiper-track')
    return el
  }

  function create(v) {
    if (v.tag === '#text') {
      v.el = document.createTextNode(v.text)
      return v.el
    }
    var el = document.createElement(DOM_TAG[v.tag] || 'div')
    v.el = el
    el.__vnode = v
    if (v.tag === 'button') el.type = 'button'
    if (v.tag === 'swiper') {
      var track = document.createElement('div')
      track.className = 'wx-swiper-track'
      el.appendChild(track)
    }
    applyAttrs(el, null, v)
    var container = childContainer(el, v)
    for (var i = 0; i < v.children.length; i++) container.appendChild(create(v.children[i]))
    setupComponent(el, v)
    if (v.tag === 'swiper') updateSwiper(el)
    return el
  }

  function sameAttr(a, b, name) {
    var x = a ? a.attrs[name] : undefined
    var y = b.attrs[name]
    if (name === 'class') {
      x = x ? String(x) : ''
      y = y ? String(y) : ''
    }
    return x === y
  }

  function setAttr(el, name, value) {
    if (value === false || value === null || value === undefined) el.removeAttribute(name)
    else el.setAttribute(name, value === true ? '' : String(value))
  }

  function applyAttrs(el, oldV, v) {
    var tag = v.tag
    var attrs = v.attrs
    var names = {}
    Object.keys(oldV ? oldV.attrs : {}).concat(Object.keys(attrs)).forEach(function (n) { names[n] = true })
    Object.keys(names).forEach(function (name) {
      if (sameAttr(oldV, v, name)) return
      var value = attrs[name]
      switch (name) {
        case 'class':
        case 'placeholder-class':
          break
        case 'src':
          if (tag === 'image') {
            if (value) el.setAttribute('src', String(value)); else el.removeAttribute('src')
          } else setAttr(el, name, value)
          break
        case 'mode':
          if (tag === 'image') el.style.objectFit = OBJECT_FIT[value] || 'fill'
          break
        case 'value':
          if (tag === 'input' || tag === 'textarea') {
            var next = value === null || value === undefined ? '' : String(value)
            if (el.value !== next) el.value = next
          } else setAttr(el, name, value)
          break
        case 'type':
          if (tag === 'input') {
            if (value === 'number' || value === 'digit') el.setAttribute('inputmode', 'decimal'); else el.removeAttribute('inputmode')
            if (!attrs.password) el.type = value === 'number' ? 'text' : (value || 'text')
          }
          break
        case 'password':
          if (tag === 'input') {
            el.type = value ? 'password' : (attrs.type === 'number' ? 'text' : (attrs.type || 'text'))
          }
          break
        case 'disabled':
          if (tag === 'input' || tag === 'textarea' || tag === 'button') el.disabled = !!value
          setAttr(el, name, value)
          break
        case 'color':
          el.style.setProperty('--wx-check-color', value ? String(value) : '')
          break
        case 'style':
          el.style.cssText = value ? String(value) : ''
          break
        default:
          if (BOOL_ATTRS.indexOf(name) >= 0) setAttr(el, name, !!value)
          else if (name === 'maxlength') setAttr(el, name, value === true || value === '' ? 140 : value)
          else setAttr(el, name, value)
      }
    })

    var cls = 'wx-' + tag
    if (attrs.class) cls += ' ' + attrs.class
    if (attrs['placeholder-class']) cls += ' ' + attrs['placeholder-class']
    if (attrs.disabled) cls += ' wx-disabled'
    if (attrs.checked) cls += ' wx-checked'
    if (attrs['scroll-x']) cls += ' wx-scroll-x'
    if (attrs['scroll-y']) cls += ' wx-scroll-y'
    if (el.className !== cls) el.className = cls
    if (tag === 'checkbox') el.setAttribute('aria-checked', attrs.checked ? 'true' : 'false')

    if (tag === 'image' && !attrs.mode) el.style.objectFit = ''
    if (tag === 'input' || tag === 'textarea') {
      var wasFocused = !!el.__wxFocused
      el.__wxFocused = !!attrs.focus
      if (!attrs.focus || wasFocused) return
      Promise.resolve().then(function () {
        if (!el.isConnected) return
        el.focus()
        try { el.setSelectionRange(el.value.length, el.value.length) } catch (err) { /* number 输入框不支持 */ }
      })
    }
  }

  /* ---------- 组件行为 ---------- */

  function setupComponent(el, v) {
    if (v.tag === 'scroll-view') {
      el.addEventListener('scroll', function () { onScrollViewScroll(el) })
    } else if (v.tag === 'swiper') {
      setupSwiper(el)
    }
  }

  function onScrollViewScroll(el) {
    var v = el.__vnode
    if (!v) return
    var st = el.__scrollState || (el.__scrollState = { atLower: false, atUpper: true, top: 0, left: 0 })
    var detail = {
      scrollLeft: el.scrollLeft, scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight, scrollWidth: el.scrollWidth,
      deltaX: el.scrollLeft - st.left, deltaY: el.scrollTop - st.top
    }
    st.left = el.scrollLeft
    st.top = el.scrollTop
    emitLocal(el, 'scroll', detail)
    var lower = Number(v.attrs['lower-threshold']) || 50
    var upper = Number(v.attrs['upper-threshold']) || 50
    var nearLower = el.scrollHeight - el.scrollTop - el.clientHeight <= lower
    var nearUpper = el.scrollTop <= upper
    if (nearLower && !st.atLower) { st.atLower = true; emitLocal(el, 'scrolltolower', { direction: 'bottom' }) }
    else if (!nearLower) st.atLower = false
    if (nearUpper && !st.atUpper) { st.atUpper = true; emitLocal(el, 'scrolltoupper', { direction: 'top' }) }
    else if (!nearUpper) st.atUpper = false
  }

  function emitLocal(el, type, detail) {
    var v = el.__vnode
    var handler = v && v.events[type]
    if (!handler) return
    var page = global.__preview.currentPage()
    var fn = page && page.instance[handler.name]
    if (typeof fn !== 'function') return
    var info = { id: v.attrs.id || '', dataset: v.dataset }
    invoke(page, fn, { type: type, timeStamp: Date.now(), detail: detail, target: info, currentTarget: info })
  }

  function setupSwiper(el) {
    var state = { current: 0, width: 0, startX: 0, startY: 0, delta: 0, dragging: false, timer: 0 }
    el.__swiper = state
    var start = function (x, y) {
      state.width = el.clientWidth || 1
      state.startX = x
      state.startY = y
      state.delta = 0
      state.dragging = true
      track(el).style.transition = 'none'
    }
    var move = function (x, y) {
      if (!state.dragging) return
      state.delta = x - state.startX
      if (Math.abs(state.delta) > Math.abs(y - state.startY)) {
        track(el).style.transform = 'translateX(' + (-state.current * 100 + (state.delta / state.width) * 100) + '%)'
      }
    }
    var end = function () {
      if (!state.dragging) return
      state.dragging = false
      var count = track(el).children.length
      var next = state.current
      if (count > 1 && Math.abs(state.delta) > state.width * 0.2) next += state.delta < 0 ? 1 : -1
      if (vnodeCircular(el)) {
        if (next < 0) next = count - 1
        if (next >= count) next = 0
      } else next = Math.max(0, Math.min(count - 1, next))
      state.delta = 0
      setSwiperCurrent(el, next, true)
    }
    el.addEventListener('touchstart', function (e) { start(e.touches[0].clientX, e.touches[0].clientY) }, { passive: true })
    el.addEventListener('touchmove', function (e) { move(e.touches[0].clientX, e.touches[0].clientY) }, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    el.addEventListener('mousedown', function (e) { start(e.clientX, e.clientY) })
    global.addEventListener('mousemove', function (e) { move(e.clientX, e.clientY) })
    global.addEventListener('mouseup', end)
  }

  function track(el) { return el.querySelector(':scope > .wx-swiper-track') }
  function vnodeCircular(el) { var v = el.__vnode; return !!(v && v.attrs.circular) }

  function setSwiperCurrent(el, index, animate) {
    var state = el.__swiper
    if (!state) return
    state.current = index
    var t = track(el)
    t.style.transition = animate ? '' : 'none'
    t.style.transform = 'translateX(' + -index * 100 + '%)'
    var dots = el.querySelector(':scope > .wx-swiper-dots')
    if (dots) {
      Array.prototype.forEach.call(dots.children, function (dot, i) {
        dot.className = 'wx-swiper-dot' + (i === index ? ' wx-swiper-dot-active' : '')
        dot.style.backgroundColor = i === index
          ? (el.__vnode.attrs['indicator-active-color'] || '#000')
          : (el.__vnode.attrs['indicator-color'] || 'rgba(0,0,0,.3)')
      })
    }
  }

  function updateSwiper(el) {
    var v = el.__vnode
    var count = track(el).children.length
    var state = el.__swiper
    if (state.current >= count) state.current = Math.max(0, count - 1)
    var wantDots = !!v.attrs['indicator-dots'] && count > 1
    var dots = el.querySelector(':scope > .wx-swiper-dots')
    if (wantDots && (!dots || dots.children.length !== count)) {
      if (dots) dots.remove()
      dots = document.createElement('div')
      dots.className = 'wx-swiper-dots'
      for (var i = 0; i < count; i++) dots.appendChild(document.createElement('span'))
      el.appendChild(dots)
    } else if (!wantDots && dots) {
      dots.remove()
    }
    setSwiperCurrent(el, state.current, false)
    clearInterval(state.timer)
    if (v.attrs.autoplay && count > 1) {
      state.timer = setInterval(function () {
        if (!el.isConnected) { clearInterval(state.timer); return }
        setSwiperCurrent(el, (state.current + 1) % track(el).children.length, true)
      }, Number(v.attrs.interval) || 5000)
    }
  }

  /* ---------- 补丁 ---------- */

  function patch(container, oldV, newV) {
    if (!oldV) {
      var created = create(newV)
      container.appendChild(created)
      return created
    }
    if (oldV.tag !== newV.tag || oldV.key !== newV.key) {
      var replaced = create(newV)
      if (oldV.el && oldV.el.parentNode === container) container.replaceChild(replaced, oldV.el)
      else container.appendChild(replaced)
      return replaced
    }
    var el = oldV.el
    newV.el = el
    el.__vnode = newV
    if (newV.tag === '#text') {
      if (oldV.text !== newV.text) el.nodeValue = newV.text
      return el
    }
    applyAttrs(el, oldV, newV)
    patchChildren(childContainer(el, newV), oldV.children, newV.children)
    if (newV.tag === 'swiper') updateSwiper(el)
    return el
  }

  function patchChildren(container, oldCh, newCh) {
    var byKey = {}
    oldCh.forEach(function (c) {
      if (c.key !== undefined && byKey[c.key] === undefined) byKey[c.key] = c
    })
    var used = []
    var oldIdx = 0
    newCh.forEach(function (n) {
      var o = null
      if (n.key !== undefined) {
        o = byKey[n.key]
        if (o && used.indexOf(o) >= 0) o = null
      } else {
        while (oldIdx < oldCh.length && (oldCh[oldIdx].key !== undefined || used.indexOf(oldCh[oldIdx]) >= 0)) oldIdx++
        if (oldIdx < oldCh.length && oldCh[oldIdx].tag === n.tag) o = oldCh[oldIdx++]
      }
      if (o) { used.push(o); patch(container, o, n) } else n.el = create(n)
    })
    oldCh.forEach(function (o) {
      if (used.indexOf(o) < 0 && o.el && o.el.parentNode === container) container.removeChild(o.el)
    })
    for (var i = 0; i < newCh.length; i++) {
      var node = newCh[i].el
      if (container.childNodes[i] !== node) container.insertBefore(node, container.childNodes[i] || null)
    }
  }

  /* ---------- 事件 ---------- */

  function invoke(page, fn, event) {
    try {
      fn.call(page.instance, event)
    } catch (err) {
      report('page', { page: page.route, message: err && err.message ? err.message : String(err), stack: err && err.stack })
      if (global.__preview.appInstance && typeof global.__preview.appInstance.onError === 'function') {
        try { global.__preview.appInstance.onError(err) } catch (e) { /* 忽略 */ }
      }
    }
  }

  function targetInfo(el) {
    var v = el.__vnode || {}
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0 }
    return { id: v.attrs ? v.attrs.id || '' : '', dataset: v.dataset || {}, offsetLeft: rect.left, offsetTop: rect.top }
  }

  function dispatch(page, type, dom, detail) {
    var path = []
    var node = dom.target
    if (node && node.nodeType === 3) node = node.parentNode
    while (node && node !== page.root) { path.push(node); node = node.parentNode }
    if (!path.length) return
    var origin = path[path.length - 1]
    var touch = dom.touches && dom.touches[0]
      ? { clientX: dom.touches[0].clientX, clientY: dom.touches[0].clientY }
      : dom.changedTouches && dom.changedTouches[0]
        ? { clientX: dom.changedTouches[0].clientX, clientY: dom.changedTouches[0].clientY }
        : null
    for (var i = path.length - 1; i >= 0; i--) {
      var el = path[i]
      var v = el.__vnode
      var handler = v && v.events[type]
      if (!handler) continue
      if (type === 'tap' && v.attrs.disabled && (v.tag === 'button' || v.tag === 'input' || v.tag === 'textarea')) continue
      var fn = page.instance[handler.name]
      if (typeof fn === 'function') {
        var event = {
          type: type,
          timeStamp: Date.now(),
          target: targetInfo(origin),
          currentTarget: targetInfo(el),
          detail: detail || {},
          touches: touch ? [touch] : [],
          changedTouches: touch ? [touch] : [],
          stopPropagation: function () {},
          preventDefault: function () {}
        }
        invoke(page, fn, event)
      }
      if (handler.catch) break
    }
  }

  function closestWith(el, root, attr) {
    while (el && el !== root) {
      var v = el.__vnode
      if (v && v.attrs && v.attrs[attr] !== undefined) return el
      el = el.parentNode
    }
    return null
  }

  // 向上找最近的勾选框（勾选框本身）
  function closestCheckbox(node, root) {
    while (node && node !== root) {
      if (node.__vnode && node.__vnode.tag === 'checkbox') return node
      node = node.parentNode
    }
    return null
  }

  // 点 label 里的文字也算点它包着的勾选框：向上找到 label，再取它里面第一个勾选框
  function labelCheckbox(node, root) {
    while (node && node !== root) {
      var v = node.__vnode
      if (v && v.tag === 'label') return node.querySelector('.wx-checkbox')
      node = node.parentNode
    }
    return null
  }

  function toggleCheckbox(page, check) {
    var checked = check.getAttribute('aria-checked') !== 'true'
    check.setAttribute('aria-checked', checked ? 'true' : 'false')
    check.classList.toggle('wx-checked', checked)
    var group = check.parentNode
    while (group && group !== page.root && !(group.__vnode && group.__vnode.tag === 'checkbox-group')) group = group.parentNode
    if (!group || !group.__vnode) return
    var values = []
    Array.prototype.forEach.call(group.querySelectorAll('.wx-checkbox'), function (c) {
      if (c.getAttribute('aria-checked') === 'true') values.push(c.getAttribute('value'))
    })
    dispatch(page, 'change', { target: group }, { value: values })
  }

  function setHover(page, el, on) {
    var v = el && el.__vnode
    if (!v) return
    var name = v.attrs['hover-class']
    if (!name || name === 'none') return
    if (on) el.classList.add(name)
    else el.classList.remove(name)
  }

  function attachEvents(page) {
    var root = page.root
    var hoverEl = null
    var pressTimer = 0

    var clearPress = function () {
      clearTimeout(pressTimer)
      pressTimer = 0
    }

    root.addEventListener('click', function (e) {
      var target = e.target.nodeType === 3 ? e.target.parentNode : e.target
      var box = closestWith(target, root, 'url')
      if (box) {
        e.stopPropagation()
        global.__preview.navigateByElement(box)
        return
      }
      var share = closestWith(target, root, 'open-type')
      if (share && share.__vnode.attrs['open-type'] === 'share') {
        e.stopPropagation()
        global.__preview.share()
        return
      }
      var picker = closestWith(target, root, 'range')
      if (picker && picker.__vnode.tag === 'picker') {
        e.stopPropagation()
        global.__preview.openPicker(picker)
        return
      }
      var check = closestCheckbox(target, root) || labelCheckbox(target, root)
      if (check && check.__vnode && !check.__vnode.attrs.disabled) toggleCheckbox(page, check)
      dispatch(page, 'tap', e)
    })

    root.addEventListener('input', function (e) {
      var el = e.target
      dispatch(page, 'input', e, { value: el.value, cursor: el.selectionStart })
    })
    root.addEventListener('change', function (e) {
      if (e.target.__vnode && e.target.__vnode.tag === 'checkbox') return
      dispatch(page, 'change', e, { value: e.target.value })
    })
    root.addEventListener('focusin', function (e) {
      dispatch(page, 'focus', e, { value: e.target.value, height: 0 })
    })
    root.addEventListener('focusout', function (e) {
      dispatch(page, 'blur', e, { value: e.target.value, cursor: e.target.selectionStart })
    })
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return
      dispatch(page, 'confirm', e, { value: e.target.value })
    })

    var pressStart = function (e) {
      var target = e.target.nodeType === 3 ? e.target.parentNode : e.target
      hoverEl = closestWith(target, root, 'hover-class')
      setHover(page, hoverEl, true)
      clearPress()
      pressTimer = setTimeout(function () {
        pressTimer = 0
        var el = e.target.nodeType === 3 ? e.target.parentNode : e.target
        dispatch(page, 'longpress', { target: el })
      }, 350)
    }
    var pressEnd = function () {
      clearPress()
      if (hoverEl) { setHover(page, hoverEl, false); hoverEl = null }
    }
    root.addEventListener('mousedown', pressStart)
    root.addEventListener('mouseup', pressEnd)
    root.addEventListener('mouseout', function (e) {
      if (hoverEl && !hoverEl.contains(e.relatedTarget)) pressEnd()
    })
    root.addEventListener('touchstart', pressStart, { passive: true })
    root.addEventListener('touchend', pressEnd)
    root.addEventListener('touchcancel', pressEnd)
    root.addEventListener('touchmove', clearPress, { passive: true })
  }

  global.__previewRender = {
    renderTemplate: renderTemplate,
    patch: patch,
    attachEvents: attachEvents,
    dispatch: dispatch,
    report: report
  }
})(window)
