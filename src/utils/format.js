// 展示层格式化工具（纯函数，无 wx 依赖）。

// 价格：最多两位小数，去掉多余的 0。15 → "15"，15.9 → "15.9"，15.05 → "15.05"
function formatPrice(value) {
  const n = Number(value)
  if (!isFinite(n)) return '0'
  return n.toFixed(2).replace(/\.?0+$/, '')
}

// 相对时间：刚刚 / x分钟前 / x小时前 / 昨天 / x天前 / MM-DD
function formatRelativeTime(timestamp, now) {
  const ts = Number(timestamp)
  const ref = now == null ? Date.now() : Number(now)
  if (!isFinite(ts) || !isFinite(ref)) return ''
  const diff = ref - ts
  if (diff < 0) return '刚刚'
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return Math.floor(diff / minute) + '分钟前'
  if (diff < day) return Math.floor(diff / hour) + '小时前'
  if (diff < 2 * day) return '昨天'
  if (diff < 7 * day) return Math.floor(diff / day) + '天前'
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return mm + '-' + dd
}

// 把 13 位 ISBN 排成带连字符的常见写法：978-7-04-039663-8
function formatIsbn(isbn13) {
  const s = String(isbn13 || '').replace(/\D/g, '')
  if (s.length !== 13) return s
  return s.slice(0, 3) + '-' + s.slice(3, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 12) + '-' + s.slice(12)
}

// 文本截断（按字符数，超出补省略号）
function truncate(text, max) {
  const s = String(text == null ? '' : text)
  const n = max == null ? 20 : max
  return s.length > n ? s.slice(0, n) + '…' : s
}

module.exports = {
  formatPrice,
  formatRelativeTime,
  formatIsbn,
  truncate
}
