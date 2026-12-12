'use strict'
// WXML → AST。服务端只做解析，浏览器端解释执行 AST（见 runtime/render.js）。
//
// 节点：
//   { t: 'el',   tag, attrs: { 原始属性值（含 {{}}） }, children: [] }
//   { t: 'text', v: '含 {{}} 的文本' }
// 纯空白文本节点直接丢弃，所以 wx:if / wx:elif / wx:else 总是相邻的。

// WXML 里这些标签没有结束标签
const VOID_TAGS = new Set([
  'input', 'image', 'icon', 'progress', 'switch', 'slider', 'audio', 'video',
  'canvas', 'web-view', 'import', 'include', 'wxs'
])

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-fA-F]+);/g, function (m, e) {
    if (ENTITIES[e]) return ENTITIES[e]
    if (e[0] !== '#') return m
    const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return isFinite(code) ? String.fromCodePoint(code) : m
  })
}

// 连续空白压成一个空格；文本节点首尾如果跨行就去掉那一侧的空格
function normalizeText(s) {
  if (!s.trim()) return ''
  let out = s.replace(/[ \t\r\n]+/g, ' ')
  if (/^\s*\n/.test(s)) out = out.replace(/^ /, '')
  if (/\n\s*$/.test(s)) out = out.replace(/ $/, '')
  return out
}

// 从 from 开始找文本节点的结尾。{{ }} 里的 < 不算标签开始
function findTextEnd(src, from) {
  let i = from
  while (i < src.length) {
    if (src[i] === '{' && src[i + 1] === '{') {
      i = findMustacheEnd(src, i)
      continue
    }
    if (src[i] === '<') {
      if (src.startsWith('<!--', i)) break
      if (/[a-zA-Z/]/.test(src[i + 1] || '')) break
    }
    i++
  }
  return i
}

// 返回 {{ }} 结束后的下标（跳过字符串和嵌套花括号）
function findMustacheEnd(src, start) {
  let depth = 0
  let quote = ''
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return src.length
}

function parse(src) {
  const root = { t: 'el', tag: 'root', attrs: {}, children: [] }
  const stack = [root]
  const pushText = function (raw) {
    const text = normalizeText(raw)
    if (!text) return
    const parent = stack[stack.length - 1]
    const last = parent.children[parent.children.length - 1]
    // 相邻文本合并，避免同一个词被拆成两个节点
    if (last && last.t === 'text') last.v += text
    else parent.children.push({ t: 'text', v: decodeEntities(text) })
  }

  let i = 0
  while (i < src.length) {
    const end = findTextEnd(src, i)
    if (end > i) pushText(src.slice(i, end))
    if (end >= src.length) break
    const lt = end

    if (src.startsWith('<!--', lt)) {
      const close = src.indexOf('-->', lt)
      i = close < 0 ? src.length : close + 3
      continue
    }

    if (src[lt + 1] === '/') {
      const gt = src.indexOf('>', lt)
      const name = src.slice(lt + 2, gt < 0 ? src.length : gt).trim()
      // 找到最近一层同名标签并出栈；不匹配时忽略这个结束标签
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === name) {
          stack.length = k
          break
        }
      }
      i = gt < 0 ? src.length : gt + 1
      continue
    }

    const open = /^<([a-zA-Z][\w-]*)/.exec(src.slice(lt, lt + 64))
    if (!open) {
      pushText('<')
      i = lt + 1
      continue
    }

    const tag = open[1]
    const attrs = {}
    let j = lt + open[0].length
    let selfClose = false
    while (j < src.length) {
      while (j < src.length && /\s/.test(src[j])) j++
      if (src[j] === '>') { j++; break }
      if (src[j] === '/' && src[j + 1] === '>') { selfClose = true; j += 2; break }
      const nameMatch = /^[^\s=/>]+/.exec(src.slice(j))
      if (!nameMatch) { j++; continue }
      const name = nameMatch[0]
      j += nameMatch[0].length
      while (j < src.length && /\s/.test(src[j])) j++
      if (src[j] !== '=') {
        attrs[name] = ''
        continue
      }
      j++
      while (j < src.length && /\s/.test(src[j])) j++
      const quote = src[j]
      if (quote === '"' || quote === "'") {
        const close = src.indexOf(quote, j + 1)
        const stop = close < 0 ? src.length : close
        attrs[name] = decodeEntities(src.slice(j + 1, stop))
        j = stop + 1
      } else {
        const bare = /^[^\s>]*/.exec(src.slice(j))
        attrs[name] = decodeEntities(bare[0])
        j += bare[0].length
      }
    }

    const node = { t: 'el', tag: tag, attrs: attrs, children: [] }
    stack[stack.length - 1].children.push(node)
    if (!selfClose && !VOID_TAGS.has(tag)) stack.push(node)
    i = j
  }

  return root
}

// 模板里用到的 placeholder-class（编译 WXSS 时要转成 ::placeholder）
function placeholderClasses(src) {
  const found = new Set()
  const re = /placeholder-class\s*=\s*["']([^"'{}]+)["']/g
  let m
  while ((m = re.exec(src))) m[1].split(/\s+/).forEach(function (name) { if (name) found.add(name) })
  return found
}

module.exports = { parse, placeholderClasses, decodeEntities, VOID_TAGS }
