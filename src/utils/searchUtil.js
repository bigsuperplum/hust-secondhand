// 零成本本地检索：输入标准化 → 同义词 / 拼音首字母扩展 → 多字段加权评分 → 排序。
// 实时联想（dataService.suggest）和正式搜索（dataService.listGoods）共用本文件。

const { CHARS, INITIALS } = require('../data/pinyinTable.js')
const { expandSynonyms } = require('../data/synonymMap.js')
const { normalizeIsbn } = require('./isbn.js')

// 可调权重：改这里就能调整排序
const SCORE = {
  TITLE_EXACT: 100, // 标题完整匹配
  TITLE_PREFIX: 80, // 标题前缀匹配
  TITLE_CONTAINS: 60, // 标题包含关键词
  COURSE_OR_ISBN: 50, // 课程名称或 ISBN 匹配
  SYNONYM: 40, // 同义词扩展匹配
  PINYIN: 30, // 拼音首字母匹配
  DESC_TAGS: 20 // 描述与标签匹配
}

// 拼音首字母至少两个字母才参与匹配，避免单字母命中一大片
const MIN_INITIAL_LENGTH = 2

const LATIN = /^[a-z]+$/
const ISBN_LIKE = /^[\d\s-]+$/

// 汉字 → 拼音首字母
const INITIAL_OF = new Map()
for (let i = 0; i < CHARS.length; i++) {
  INITIAL_OF.set(CHARS.charAt(i), INITIALS.charAt(i))
}

/** 取一段文字的拼音首字母（汉字查表，英文字母原样保留，其余忽略）。 */
function getInitials(text) {
  const s = String(text == null ? '' : text)
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i)
    if (INITIAL_OF.has(ch)) out += INITIAL_OF.get(ch)
    else if (/[a-zA-Z]/.test(ch)) out += ch.toLowerCase()
  }
  return out
}

/** 输入标准化：去首尾和多余空格、转小写。 */
function normalizeInput(raw) {
  return String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ').toLowerCase()
}

/** 看起来像 ISBN：只含数字、横杠和空格，去掉分隔符后是 10 位或 13 位。 */
function isIsbnLike(text) {
  if (!ISBN_LIKE.test(text)) return false
  const digits = text.replace(/[\s-]/g, '')
  return digits.length === 10 || digits.length === 13
}

/**
 * 把输入拆成检索词并展开。
 * 例：expandTerms('dw').tokens[0] → { raw: 'dw', term: 'dw', synonyms: ['大物', '大学物理', '大物实验'], isIsbn: false }
 */
function expandTerms(raw) {
  const input = normalizeInput(raw)
  if (!input) return { input: '', tokens: [] }
  const tokens = input.split(' ').map(function (word) {
    const isbn = isIsbnLike(word)
    return {
      raw: word,
      // ISBN 去掉横杠和空格后再比对
      term: isbn ? word.replace(/[\s-]/g, '') : word,
      synonyms: isbn ? [] : expandSynonyms(word),
      isIsbn: isbn
    }
  })
  return { input: input, tokens: tokens }
}

// 单个检索词对一篇文档的最高得分。文档字段：title / courses[] / isbn13 / initials[] / extra[]
function scoreToken(token, doc) {
  const q = token.term
  if (!q) return 0
  let best = 0
  function take(score) {
    if (score > best) best = score
  }

  if (doc.isbn13 && doc.isbn13 === q) take(SCORE.COURSE_OR_ISBN)
  if (doc.title === q) take(SCORE.TITLE_EXACT)
  else if (doc.title.indexOf(q) === 0) take(SCORE.TITLE_PREFIX)
  else if (doc.title.indexOf(q) !== -1) take(SCORE.TITLE_CONTAINS)
  if (doc.courses.some(function (course) { return course.indexOf(q) !== -1 })) take(SCORE.COURSE_OR_ISBN)

  if (token.synonyms.some(function (synonym) {
    return doc.title.indexOf(synonym) !== -1 ||
      doc.courses.some(function (course) { return course.indexOf(synonym) !== -1 }) ||
      doc.extra.some(function (text) { return text.indexOf(synonym) !== -1 })
  })) take(SCORE.SYNONYM)

  if (q.length >= MIN_INITIAL_LENGTH && LATIN.test(q) && doc.initials.some(function (initials) {
    return initials === q || initials.indexOf(q) === 0
  })) take(SCORE.PINYIN)

  if (doc.extra.some(function (text) { return text.indexOf(q) !== -1 })) take(SCORE.DESC_TAGS)

  return best
}

// 所有检索词都要命中；总分取各词最高分的平均。同分按时间新的在前。
function search(items, keyword, buildDoc, getTime) {
  const tokens = expandTerms(keyword).tokens
  if (!tokens.length) return []
  const results = []
  items.forEach(function (item) {
    const doc = buildDoc(item)
    let total = 0
    for (let i = 0; i < tokens.length; i++) {
      const score = scoreToken(tokens[i], doc)
      if (!score) return
      total += score
    }
    results.push({ item: item, score: total / tokens.length })
  })
  results.sort(function (a, b) {
    return b.score - a.score || getTime(b.item) - getTime(a.item)
  })
  return results
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

/** 商品检索。返回 [{ goods, score }]，按得分降序。 */
function searchGoods(goodsList, keyword) {
  return search(asArray(goodsList), keyword, buildGoodsDoc, function (goods) {
    return Number(goods.createdAt) || 0
  }).map(function (entry) {
    return { goods: entry.item, score: entry.score }
  })
}

/** 教材检索。返回 [{ textbook, score }]，按得分降序。 */
function searchTextbooks(textbooks, keyword) {
  return search(asArray(textbooks), keyword, buildTextbookDoc, function () {
    return 0
  }).map(function (entry) {
    return { textbook: entry.item, score: entry.score }
  })
}

function buildGoodsDoc(goods) {
  const initials = [getInitials(goods.title)]
  const textbook = goods.textbookId ? findById(goods.textbookId) : null
  if (textbook) {
    asArray(textbook.pinyinInitials).forEach(function (value) { initials.push(String(value).toLowerCase()) })
  }
  return {
    title: normalizeInput(goods.title),
    courses: asArray(goods.courseTags).map(normalizeInput),
    isbn13: normalizeIsbn(goods.isbn13),
    initials: initials,
    extra: [
      goods.description,
      goods.pickupNote,
      goods.district,
      goods.category,
      goods.condition,
      goods.sellerName
    ].concat(asArray(goods.pickupNotes)).map(normalizeInput)
  }
}

function buildTextbookDoc(book) {
  const aliases = asArray(book.aliases).map(normalizeInput)
  return {
    title: normalizeInput(book.title),
    // 课程名和别名都按“课程名称”计分
    courses: asArray(book.courses).map(normalizeInput).concat(aliases),
    isbn13: normalizeIsbn(book.isbn13),
    initials: asArray(book.pinyinInitials).map(function (value) { return String(value).toLowerCase() })
      .concat([getInitials(book.title)]),
    extra: [book.publisher, book.edition, book.category]
      .concat(asArray(book.majors), asArray(book.grades))
      .map(normalizeInput)
  }
}

// 教材 id → 教材。搜索时按 id 现查，避免调用方到处传字典
let textbookIndex = null
function findById(id) {
  if (!textbookIndex) {
    textbookIndex = new Map()
    try {
      require('../data/textbookDict.js').forEach(function (book) { textbookIndex.set(book.id, book) })
    } catch (err) {
      textbookIndex = new Map()
    }
  }
  return textbookIndex.get(id) || null
}

module.exports = {
  SCORE,
  getInitials,
  normalizeInput,
  isIsbnLike,
  expandTerms,
  searchGoods,
  searchTextbooks
}
