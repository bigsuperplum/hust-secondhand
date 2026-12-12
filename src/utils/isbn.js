// ISBN 清洗与校验。扫码结果先过这里再查教材库。
// 注意：这里只判断“是不是一个合法的 ISBN”，不判断它在不在教材库里。

function checksum13(first12) {
  let sum = 0
  for (let i = 0; i < 12; i++) {
    sum += Number(first12.charAt(i)) * (i % 2 === 0 ? 1 : 3)
  }
  return String((10 - (sum % 10)) % 10)
}

function isValidIsbn10(raw) {
  const s = String(raw || '').toUpperCase()
  if (!/^\d{9}[\dX]$/.test(s)) return false
  let sum = 0
  for (let i = 0; i < 9; i++) sum += Number(s.charAt(i)) * (10 - i)
  sum += s.charAt(9) === 'X' ? 10 : Number(s.charAt(9))
  return sum % 11 === 0
}

function isValidIsbn13(raw) {
  const s = String(raw || '')
  if (!/^\d{13}$/.test(s)) return false
  if (s.slice(0, 3) !== '978' && s.slice(0, 3) !== '979') return false
  return checksum13(s.slice(0, 12)) === s.charAt(12)
}

// 去掉横杠、空格等分隔符；ISBN-10 转成 ISBN-13。无法识别时返回空串。
function normalizeIsbn(raw) {
  const s = String(raw || '').replace(/[-\s ]/g, '').toUpperCase()
  if (isValidIsbn13(s)) return s
  if (isValidIsbn10(s)) {
    const first12 = '978' + s.slice(0, 9)
    return first12 + checksum13(first12)
  }
  return ''
}

function isValidIsbn(raw) {
  const s = String(raw || '').replace(/[-\s ]/g, '').toUpperCase()
  return isValidIsbn13(s) || isValidIsbn10(s)
}

module.exports = {
  normalizeIsbn,
  isValidIsbn,
  checksum13
}
