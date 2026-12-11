// 防抖：把高频触发压成一次调用。搜索联想（250ms）和滚动加载都用它。

function debounce(fn, wait) {
  let timer = null

  function debounced() {
    const args = arguments
    const ctx = this
    if (timer) clearTimeout(timer)
    timer = setTimeout(function () {
      timer = null
      fn.apply(ctx, args)
    }, wait)
  }

  // 取消尚未触发的调用（页面卸载、输入被清空时用）
  debounced.cancel = function () {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return debounced
}

module.exports = { debounce }
