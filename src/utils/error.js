// 把各种形态的错误对象转成可以直接展示给用户的一句话。

function toErrorMessage(err, fallback) {
  const def = fallback || '操作失败，请重试'
  if (!err) return def
  if (typeof err === 'string') return err
  if (typeof err.errMsg === 'string' && err.errMsg) {
    // wx API 的错误：把 "scanCode:fail cancel" 这类英文尾巴去掉，只留中文部分
    const cleaned = err.errMsg.replace(/^[a-zA-Z]+:fail\s*/i, '').trim()
    return cleaned || def
  }
  if (typeof err.message === 'string' && err.message) return err.message
  return def
}

// 用户主动取消（扫码取消、选择图片取消）返回 true，页面据此不弹错误提示
function isCancelError(err) {
  return !!(err && typeof err.errMsg === 'string' && /cancel/i.test(err.errMsg))
}

module.exports = { toErrorMessage, isCancelError }
