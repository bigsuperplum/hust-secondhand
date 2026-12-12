'use strict'
// WXSS → 浏览器可用的 CSS。
//
// 处理四件事：
//   1. @import 就地展开（同一个文件只展开一次）
//   2. rpx → calc(N * var(--rpx))，--rpx 由预览外壳按屏幕宽度设置
//   3. 标签选择器 → 类选择器（view → .wx-view，page → .wx-page），因为浏览器里没有这些标签
//   4. placeholder-class 声明的类 → ::placeholder
// 页面样式在微信里本来就是全局的，这里也不做作用域隔离。

const fs = require('fs')
const path = require('path')

const TAGS = new Set([
  'page', 'view', 'text', 'image', 'button', 'input', 'textarea', 'picker', 'navigator',
  'scroll-view', 'swiper', 'swiper-item', 'label', 'checkbox', 'checkbox-group', 'block', 'form',
  'icon', 'progress', 'switch', 'slider', 'radio', 'radio-group', 'video', 'audio', 'canvas', 'map',
  'web-view', 'cover-view', 'cover-image', 'movable-view', 'movable-area', 'rich-text', 'editor',
  'camera', 'live-player', 'open-data', 'official-account', 'ad', 'navigation-bar', 'page-meta'
])

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

// 顺序扫描选择器：跳过属性选择器、类、ID、伪类，只改写“标识符位置上的标签名”
function rewriteSelector(sel, placeholderClasses) {
  const trimmed = sel.trim()
  const single = /^\.([\w-]+)$/.exec(trimmed)
  if (single && placeholderClasses.has(single[1])) {
    const cls = '.' + single[1]
    return '.wx-input' + cls + '::placeholder, .wx-textarea' + cls + '::placeholder'
  }

  let out = ''
  let i = 0
  while (i < sel.length) {
    const ch = sel[i]
    if (ch === '[') {
      const end = sel.indexOf(']', i)
      if (end < 0) { out += sel.slice(i); break }
      out += sel.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (ch === '.' || ch === '#') {
      const m = /^.[\w-]*/.exec(sel.slice(i))
      out += m[0]
      i += m[0].length
      continue
    }
    if (ch === ':') {
      const m = /^::?[\w-]+/.exec(sel.slice(i))
      if (m) { out += m[0]; i += m[0].length; continue }
      out += ch
      i++
      continue
    }
    if (/[a-zA-Z_]/.test(ch) && !/[\w-]/.test(sel[i - 1] || '')) {
      const name = /^[a-zA-Z_][\w-]*/.exec(sel.slice(i))[0]
      if (name === 'page') out += '.wx-page'
      else if (TAGS.has(name)) out += '.wx-' + name
      else out += name
      i += name.length
      continue
    }
    out += ch
    i++
  }
  return out
}

// 只改写选择器部分，声明块原样保留
function rewriteSelectors(css, placeholderClasses) {
  let out = ''
  let i = 0
  let depth = 0
  let start = 0
  while (i < css.length) {
    const ch = css[i]
    if (ch === '"' || ch === "'") {
      const end = css.indexOf(ch, i + 1)
      i = end < 0 ? css.length : end + 1
      continue
    }
    if (ch === '{') {
      if (depth === 0) {
        const prelude = css.slice(start, i)
        out += prelude.trim().startsWith('@')
          ? prelude
          : prelude.split(',').map(function (s) { return rewriteSelector(s, placeholderClasses) }).join(',')
      } else {
        out += css.slice(start, i)
      }
      out += '{'
      start = i + 1
      depth++
    } else if (ch === '}') {
      out += css.slice(start, i) + '}'
      start = i + 1
      depth = Math.max(0, depth - 1)
    } else if (ch === ';' && depth === 0) {
      // @import / @charset 这类顶层语句
      out += css.slice(start, i + 1)
      start = i + 1
    }
    i++
  }
  out += css.slice(start)
  return out
}

function rpxToVar(css) {
  return css.replace(/(-?\d*\.?\d+)rpx\b/g, 'calc($1 * var(--rpx))')
}

// url(./x.png) → url(/images/x.png)，相对路径按 wxss 文件所在目录解析
function absolutizeUrls(css, dir) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (m, quote, ref) {
    if (/^(data:|https?:|\/\/|\/|#)/i.test(ref)) return m
    const abs = path.resolve(dir, ref)
    return 'url("' + abs.split(path.sep).join('/').replace(/ /g, '%20') + '")'
  })
}

/** 读文件并摘掉其中的 @import；被导入的文件内容按导入顺序放进 imported。 */
function collect(file, seen, imported) {
  const abs = path.resolve(file)
  if (seen.has(abs)) return ''
  seen.add(abs)
  const src = stripComments(fs.readFileSync(abs, 'utf8'))
  const dir = path.dirname(abs)
  return src.replace(/@import\s+(?:url\()?["']([^"']+)["']\)?\s*;/g, function (m, ref) {
    const target = path.resolve(dir, ref)
    const css = collect(target, seen, imported)
    imported.push({ file: target, css: css })
    return ''
  })
}

function transform(css, dir, placeholderClasses) {
  return rewriteSelectors(rpxToVar(absolutizeUrls(css, dir)), placeholderClasses)
}

/**
 * 编译一个 wxss 文件。
 * @param {string} file wxss 路径
 * @param {Set<string>} [placeholderClasses] 模板里 placeholder-class 用到的类名
 * @returns {{ css: string, imported: { file: string, css: string }[] }}
 *   css 是这个文件自己的规则；imported 是它（直接或间接）导入的文件，交给调用方去重合并，
 *   这样多个页面导入同一个文件时不会出现重复或顺序错乱的规则。
 */
function compile(file, placeholderClasses) {
  const seen = new Set()
  const imported = []
  const ph = placeholderClasses || new Set()
  const own = collect(file, seen, imported)
  return {
    css: transform(own, path.dirname(path.resolve(file)), ph),
    imported: imported.map(function (entry) {
      return { file: entry.file, css: transform(entry.css, path.dirname(entry.file), ph) }
    })
  }
}

module.exports = { compile, rewriteSelector, rewriteSelectors, rpxToVar, TAGS }
