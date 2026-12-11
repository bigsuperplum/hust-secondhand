/* 预览器里的微信原生界面：toast、loading、modal、动作面板、picker 弹层、图片预览、扫码输入、选图。
 * 全部渲染在手机外壳内的 #wx-ui-layer 里，叠在页面和 tabBar 之上。 */
;(function (global) {
  'use strict'

  function layer() { return document.getElementById('wx-ui-layer') }

  function h(tag, className, text) {
    var el = document.createElement(tag)
    if (className) el.className = className
    if (text !== undefined && text !== null) el.textContent = String(text)
    return el
  }

  function show(el) { el.hidden = false }
  function hide(el) { el.hidden = true }

  /* ---------- toast / loading ---------- */

  var toastEl = null
  var loadingEl = null
  var toastTimer = 0

  function ensureToast() {
    if (toastEl) return toastEl
    toastEl = h('div', 'wx-toast')
    toastEl.hidden = true
    toastEl.appendChild(h('div', 'wx-toast-icon'))
    toastEl.appendChild(h('div', 'wx-toast-text'))
    layer().appendChild(toastEl)
    return toastEl
  }

  function ensureLoading() {
    if (loadingEl) return loadingEl
    loadingEl = h('div', 'wx-loading')
    loadingEl.hidden = true
    var mask = h('div', 'wx-loading-mask')
    var box = h('div', 'wx-loading-box')
    box.appendChild(h('div', 'wx-spinner'))
    box.appendChild(h('div', 'wx-loading-text'))
    loadingEl.appendChild(mask)
    loadingEl.appendChild(box)
    layer().appendChild(loadingEl)
    return loadingEl
  }

  function showToast(opts) {
    var o = opts || {}
    var el = ensureToast()
    clearTimeout(toastTimer)
    hide(ensureLoading())
    var icon = o.icon === undefined ? 'success' : o.icon
    var iconEl = el.firstChild
    iconEl.className = 'wx-toast-icon wx-toast-icon-' + icon
    iconEl.textContent = icon === 'success' ? '✓' : icon === 'error' ? '!' : ''
    iconEl.hidden = icon === 'none'
    el.lastChild.textContent = o.title || ''
    el.classList.toggle('wx-toast-mask', !!o.mask)
    show(el)
    if (o.duration !== 0) {
      toastTimer = setTimeout(hideToast, o.duration > 0 ? o.duration : 1500)
    }
  }

  function hideToast() {
    clearTimeout(toastTimer)
    if (toastEl) hide(toastEl)
  }

  function showLoading(opts) {
    var o = opts || {}
    var el = ensureLoading()
    el.querySelector('.wx-loading-text').textContent = o.title || '加载中'
    el.querySelector('.wx-loading-mask').hidden = !o.mask
    show(el)
  }

  function hideLoading() {
    if (loadingEl) hide(loadingEl)
  }

  /* ---------- modal ---------- */

  function showModal(opts) {
    var o = opts || {}
    return new Promise(function (resolve) {
      var mask = h('div', 'wx-modal-mask')
      var box = h('div', 'wx-modal')
      if (o.title) box.appendChild(h('div', 'wx-modal-title', o.title))
      if (o.content) box.appendChild(h('div', 'wx-modal-content', o.content))
      var btns = h('div', 'wx-modal-btns')
      var done = function (res) {
        mask.remove()
        resolve(res)
      }
      if (o.showCancel !== false) {
        var cancel = h('button', 'wx-modal-btn wx-modal-cancel', o.cancelText || '取消')
        cancel.type = 'button'
        cancel.style.color = o.cancelColor || '#000'
        cancel.addEventListener('click', function () { done({ confirm: false, cancel: true }) })
        btns.appendChild(cancel)
      }
      var confirm = h('button', 'wx-modal-btn wx-modal-confirm', o.confirmText || '确定')
      confirm.type = 'button'
      confirm.style.color = o.confirmColor || '#576B95'
      confirm.addEventListener('click', function () { done({ confirm: true, cancel: false }) })
      btns.appendChild(confirm)
      box.appendChild(btns)
      mask.appendChild(box)
      layer().appendChild(mask)
    })
  }

  /* ---------- 底部弹层：动作面板 / picker ---------- */

  var activeSheet = null

  function closeSheet() {
    if (activeSheet) { activeSheet.remove(); activeSheet = null }
  }

  // items: [{ text, onTap, active }]；onCancel 为空时点击遮罩不关闭
  function showSheet(items, onCancel, title) {
    closeSheet()
    var mask = h('div', 'wx-sheet-mask')
    var sheet = h('div', 'wx-action-sheet')
    if (title) sheet.appendChild(h('div', 'wx-action-sheet-title', title))
    items.forEach(function (item) {
      var btn = h('button', 'wx-action-sheet-item' + (item.active ? ' wx-action-sheet-item-active' : ''), item.text)
      btn.type = 'button'
      btn.addEventListener('click', function (e) {
        e.stopPropagation()
        closeSheet()
        item.onTap()
      })
      sheet.appendChild(btn)
    })
    var cancel = h('button', 'wx-action-sheet-cancel', '取消')
    cancel.type = 'button'
    cancel.addEventListener('click', function () { closeSheet(); if (onCancel) onCancel() })
    sheet.appendChild(cancel)
    mask.addEventListener('click', function (e) {
      if (e.target !== mask) return
      closeSheet()
      if (onCancel) onCancel()
    })
    mask.appendChild(sheet)
    layer().appendChild(mask)
    activeSheet = mask
    return mask
  }

  function showActionSheet(opts) {
    var o = opts || {}
    return new Promise(function (resolve, reject) {
      var list = o.itemList || []
      showSheet(list.map(function (text, i) {
        return { text: text, onTap: function () { resolve({ tapIndex: i }) } }
      }), function () {
        reject({ errMsg: 'showActionSheet:fail cancel' })
      }, o.alertText)
    })
  }

  /* ---------- 图片预览 ---------- */

  var previewEl = null

  function closePreview() {
    if (previewEl) { previewEl.remove(); previewEl = null }
  }

  function previewImage(opts) {
    var o = opts || {}
    var urls = o.urls || []
    var index = Math.max(0, urls.indexOf(o.current))
    closePreview()
    previewEl = h('div', 'wx-preview')
    var img = h('img', 'wx-preview-image')
    img.alt = ''
    var count = h('div', 'wx-preview-count')
    var render = function () {
      img.src = urls[index]
      count.textContent = urls.length > 1 ? (index + 1) + ' / ' + urls.length : ''
    }
    var go = function (step) {
      index = (index + step + urls.length) % urls.length
      render()
    }
    var startX = 0
    previewEl.addEventListener('touchstart', function (e) { startX = e.touches[0].clientX }, { passive: true })
    previewEl.addEventListener('touchend', function (e) {
      var dx = e.changedTouches[0].clientX - startX
      if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1)
    })
    img.addEventListener('click', closePreview)
    if (urls.length > 1) {
      var prev = h('button', 'wx-preview-nav wx-preview-prev', '‹')
      var next = h('button', 'wx-preview-nav wx-preview-next', '›')
      prev.type = next.type = 'button'
      prev.addEventListener('click', function (e) { e.stopPropagation(); go(-1) })
      next.addEventListener('click', function (e) { e.stopPropagation(); go(1) })
      previewEl.appendChild(prev)
      previewEl.appendChild(next)
    }
    previewEl.appendChild(img)
    previewEl.appendChild(count)
    layer().appendChild(previewEl)
    render()
  }

  /* ---------- 扫码输入（预览环境没有摄像头） ---------- */

  function scanCode(opts) {
    return new Promise(function (resolve, reject) {
      var mask = h('div', 'wx-modal-mask')
      var box = h('div', 'wx-modal wx-scan')
      box.appendChild(h('div', 'wx-modal-title', '扫码识别 ISBN'))
      box.appendChild(h('div', 'wx-modal-content', '预览环境没有摄像头。直接输入教材封底的 13 位条码（管理员账号可使用页面上的“模拟扫码填入”）。'))
      var input = h('input', 'wx-scan-input')
      input.type = 'text'
      input.placeholder = '例：9787040396638'
      input.setAttribute('inputmode', 'numeric')
      box.appendChild(input)
      var btns = h('div', 'wx-modal-btns')
      var cancel = h('button', 'wx-modal-btn wx-modal-cancel', '取消')
      var ok = h('button', 'wx-modal-btn wx-modal-confirm', '识别')
      cancel.type = ok.type = 'button'
      var finish = function (fn) { mask.remove(); fn() }
      var submit = function () {
        var value = input.value.trim()
        if (!value) { input.focus(); return }
        finish(function () { resolve({ result: value, scanType: 'EAN_13', rawData: value }) })
      }
      cancel.addEventListener('click', function () { finish(function () { reject({ errMsg: 'scanCode:fail cancel' }) }) })
      ok.addEventListener('click', submit)
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit() })
      btns.appendChild(cancel)
      btns.appendChild(ok)
      box.appendChild(btns)
      mask.appendChild(box)
      layer().appendChild(mask)
      setTimeout(function () { input.focus() }, 0)
    })
  }

  /* ---------- 选图 ---------- */

  var fileInput = null

  function chooseMedia(opts) {
    var o = opts || {}
    var count = Math.max(1, Number(o.count) || 9)
    return new Promise(function (resolve, reject) {
      if (!fileInput) {
        fileInput = h('input', 'wx-file-input')
        fileInput.type = 'file'
        fileInput.accept = 'image/*'
        fileInput.hidden = true
        layer().appendChild(fileInput)
      }
      var samples = (global.__PREVIEW_BUNDLE && global.__PREVIEW_BUNDLE.sampleImages) || []
      var items = [
        {
          text: '从电脑选择图片…',
          onTap: function () {
            fileInput.value = ''
            fileInput.multiple = count > 1
            fileInput.onchange = function () {
              var files = Array.prototype.slice.call(fileInput.files || [], 0, count)
              if (!files.length) { reject({ errMsg: 'chooseMedia:fail cancel' }); return }
              resolve({
                type: 'image',
                tempFiles: files.map(function (f) {
                  return { tempFilePath: URL.createObjectURL(f), size: f.size, fileType: 'image' }
                })
              })
            }
            fileInput.click()
          }
        }
      ]
      samples.slice(0, 6).forEach(function (src) {
        items.push({
          text: '示例图片：' + src.split('/').pop(),
          onTap: function () {
            resolve({ type: 'image', tempFiles: [{ tempFilePath: src, size: 0, fileType: 'image' }] })
          }
        })
      })
      showSheet(items, function () { reject({ errMsg: 'chooseMedia:fail cancel' }) }, '选择图片（最多 ' + count + ' 张）')
    })
  }

  global.__previewUI = {
    showToast: showToast,
    hideToast: hideToast,
    showLoading: showLoading,
    hideLoading: hideLoading,
    showModal: showModal,
    showActionSheet: showActionSheet,
    showSheet: showSheet,
    closeSheet: closeSheet,
    previewImage: previewImage,
    closePreview: closePreview,
    scanCode: scanCode,
    chooseMedia: chooseMedia,
    // 页面跳转时收起还开着的弹层
    reset: function () {
      closeSheet()
      closePreview()
      hideToast()
      hideLoading()
    }
  }
})(window)
