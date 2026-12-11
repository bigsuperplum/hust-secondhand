// 统一数据访问层。页面只通过这里读写商品、收藏、搜索历史、用户和教材，
// 不直接修改 data/mockData.js，也不直接调用 wx.setStorageSync。
// 所有方法返回 Promise：现在底层是本地缓存，将来换成微信云开发时页面不用改。
// 接口说明见 docs/data-service-contract.md。

const { STORAGE_KEYS, CURRENT_USER_ID, GOODS_STATUS, MAX_SEARCH_HISTORY } = require('../data/constants.js')
const TEXTBOOKS = require('../data/textbookDict.js')
const { MOCK_GOODS, MOCK_USER, MOCK_FAVORITES } = require('../data/mockData.js')
const searchUtil = require('../utils/searchUtil.js')
const { normalizeIsbn } = require('../utils/isbn.js')

const ALL = '全部'
const DEFAULT_BOOK_COVER = '/images/goods/box.png'
const SUGGEST_LIMIT = 5
const MAX_PAGE_SIZE = 500
const USER_FIELDS = ['nickname', 'avatar', 'wechat', 'qq', 'major', 'grade', 'isVerified', 'campusEmail', 'verifiedAt']

/* ---------- 存储适配 ---------- */

// 没有 wx 的环境（Node 里的自测）退回到内存，语义与 wx.setStorageSync 一致：读不到返回空串
const memory = {}
function store() {
  if (typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function') return wx
  return {
    getStorageSync: function (key) {
      return key in memory ? JSON.parse(JSON.stringify(memory[key])) : ''
    },
    setStorageSync: function (key, value) {
      memory[key] = JSON.parse(JSON.stringify(value))
    }
  }
}

function read(key, fallback) {
  let value
  try {
    value = store().getStorageSync(key)
  } catch (err) {
    return fallback
  }
  return value === '' || value === null || value === undefined ? fallback : value
}

function readArray(key) {
  const value = read(key, null)
  return Array.isArray(value) ? value : []
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function readGoods() {
  const value = read(STORAGE_KEYS.GOODS, null)
  return Array.isArray(value) ? value : MOCK_GOODS
}

function readUser() {
  const value = read(STORAGE_KEYS.USER, null)
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.assign({}, MOCK_USER, value)
    : Object.assign({}, MOCK_USER)
}

function customBooks() {
  return readArray(STORAGE_KEYS.CUSTOM_BOOKS)
}

function allTextbooks() {
  return TEXTBOOKS.concat(customBooks())
}

function matchesMajorGrade(book, major, grade) {
  if (major && asArray(book.majors).indexOf(major) === -1) return false
  if (grade && asArray(book.grades).indexOf(grade) === -1) return false
  return true
}

function roundPrice(value) {
  return Math.round(Number(value) * 100) / 100
}

/* ---------- 初始化 ---------- */

let initPromise = null

function seed() {
  if (read(STORAGE_KEYS.SEEDED, false) === true) return
  const store_ = store()
  store_.setStorageSync(STORAGE_KEYS.GOODS, MOCK_GOODS)
  store_.setStorageSync(STORAGE_KEYS.FAVORITES, MOCK_FAVORITES.map(function (goodsId) {
    return { goodsId: goodsId, createdAt: Date.now() }
  }))
  store_.setStorageSync(STORAGE_KEYS.USER, MOCK_USER)
  store_.setStorageSync(STORAGE_KEYS.HISTORY, [])
  store_.setStorageSync(STORAGE_KEYS.CUSTOM_BOOKS, [])
  store_.setStorageSync(STORAGE_KEYS.SEEDED, true)
}

/** 幂等。首次启动把演示数据写入本地缓存；失败后允许重试。 */
function init() {
  if (!initPromise) {
    initPromise = Promise.resolve().then(seed).catch(function (err) {
      initPromise = null
      throw err
    })
  }
  return initPromise
}

/* ---------- 商品 ---------- */

function sortGoods(items, sort) {
  const list = items.slice()
  if (sort === 'price_asc') {
    list.sort(function (a, b) { return a.price - b.price || b.createdAt - a.createdAt })
  } else if (sort === 'price_desc') {
    list.sort(function (a, b) { return b.price - a.price || b.createdAt - a.createdAt })
  } else {
    list.sort(function (a, b) { return b.createdAt - a.createdAt })
  }
  return list
}

/**
 * 查询商品。query 字段：keyword / district / category / major / grade / status / sellerId / sort / page / pageSize。
 * 返回 { items, total, hasMore }。
 */
function listGoods(query) {
  const q = query || {}
  return init().then(function () {
    let items = readGoods()

    const status = q.status || GOODS_STATUS.ON_SALE
    if (status !== 'all') items = items.filter(function (goods) { return goods.status === status })
    if (q.sellerId) items = items.filter(function (goods) { return goods.sellerId === q.sellerId })
    if (q.district && q.district !== ALL) items = items.filter(function (goods) { return goods.district === q.district })
    if (q.category && q.category !== ALL) items = items.filter(function (goods) { return goods.category === q.category })
    if (q.major || q.grade) {
      // 配书：先找出该专业该年级的教材，再找出这些教材的在售商品
      const ids = {}
      allTextbooks().forEach(function (book) {
        if (matchesMajorGrade(book, q.major, q.grade)) ids[book.id] = true
      })
      items = items.filter(function (goods) { return !!goods.textbookId && !!ids[goods.textbookId] })
    }

    const keyword = String(q.keyword || '').trim()
    if (keyword) {
      items = searchUtil.searchGoods(items, keyword).map(function (entry) { return entry.goods })
    }

    // 没有关键词时“综合排序”等同“最新发布”
    const sort = q.sort || (keyword ? 'relevance' : 'newest')
    if (!keyword || sort !== 'relevance') items = sortGoods(items, sort)

    const total = items.length
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(q.pageSize, 10) || 10))
    const page = Math.max(1, parseInt(q.page, 10) || 1)
    const start = (page - 1) * pageSize
    const pageItems = items.slice(start, start + pageSize)
    return { items: pageItems, total: total, hasMore: start + pageItems.length < total }
  })
}

function getGoods(id) {
  return init().then(function () {
    const found = readGoods().find(function (goods) { return goods.id === id })
    return found || null
  })
}

// 唯一 ID：时间戳 + 进程内序号 + 随机串，批量发布也不会撞
let sequence = 0
function newGoodsId() {
  sequence += 1
  return 'g_' + Date.now().toString(36) + '_' + sequence.toString(36) + Math.random().toString(36).slice(2, 6)
}

function buildGoods(draft, user) {
  const title = String(draft.title || '').trim()
  const price = roundPrice(draft.price)
  if (!title) throw new Error('标题不能为空')
  if (!isFinite(price) || price <= 0) throw new Error('价格必须大于 0')
  return {
    id: newGoodsId(),
    sellerId: user.id || CURRENT_USER_ID,
    sellerName: user.nickname,
    sellerAvatar: user.avatar,
    // 联系方式和认证状态取发布那一刻的用户设置
    sellerContact: { wechat: user.wechat || '', qq: user.qq || '' },
    isVerified: !!user.isVerified,
    title: title,
    description: String(draft.description || '').trim(),
    price: price,
    condition: draft.condition,
    category: draft.category,
    district: draft.district,
    pickupNote: draft.pickupNote || '',
    images: asArray(draft.images).slice(),
    courseTags: asArray(draft.courseTags).slice(),
    isbn13: draft.isbn13 || '',
    textbookId: draft.textbookId || '',
    status: GOODS_STATUS.ON_SALE,
    createdAt: Date.now()
  }
}

/** 发布一件商品。卖家字段由这里从当前用户填充，草稿里不用给。 */
function publishGoods(draft) {
  return init().then(function () {
    const goods = buildGoods(draft || {}, readUser())
    const list = readGoods()
    list.unshift(goods)
    store().setStorageSync(STORAGE_KEYS.GOODS, list)
    return goods
  })
}

function sameTextbook(a, b) {
  if (b.textbookId && a.textbookId === b.textbookId) return true
  return !!(b.isbn13 && a.isbn13 === b.isbn13)
}

/**
 * 批量发布。返回 { created, skipped }。
 * 与“当前用户 + 在售 + 同一本教材”已有商品重复的草稿进入 skipped（附带 duplicateOf），
 * 同一批里重复的草稿也只发一件。
 */
function publishBatch(drafts) {
  return init().then(function () {
    const user = readUser()
    const list = readGoods()
    const onSale = list.filter(function (goods) {
      return goods.sellerId === (user.id || CURRENT_USER_ID) && goods.status === GOODS_STATUS.ON_SALE
    })
    const created = []
    const skipped = []
    asArray(drafts).forEach(function (draft) {
      const duplicate = onSale.find(function (goods) { return sameTextbook(goods, draft) })
      if (duplicate) {
        skipped.push(Object.assign({}, draft, { duplicateOf: duplicate.id }))
        return
      }
      const goods = buildGoods(draft, user)
      list.unshift(goods)
      onSale.push(goods)
      created.push(goods)
    })
    if (created.length) store().setStorageSync(STORAGE_KEYS.GOODS, list)
    return { created: created, skipped: skipped }
  })
}

/** 更新商品。目前只允许改状态（标记已出）；商品不存在返回 null。 */
function updateGoods(id, patch) {
  return init().then(function () {
    const list = readGoods()
    const index = list.findIndex(function (goods) { return goods.id === id })
    if (index === -1) return null
    const status = patch && patch.status
    if (status !== GOODS_STATUS.ON_SALE && status !== GOODS_STATUS.SOLD) {
      throw new Error('不支持的商品状态')
    }
    list[index] = Object.assign({}, list[index], { status: status })
    store().setStorageSync(STORAGE_KEYS.GOODS, list)
    return list[index]
  })
}

/** 删除商品，并从收藏里移除。不存在返回 false。 */
function deleteGoods(id) {
  return init().then(function () {
    const list = readGoods()
    const index = list.findIndex(function (goods) { return goods.id === id })
    if (index === -1) return false
    list.splice(index, 1)
    store().setStorageSync(STORAGE_KEYS.GOODS, list)
    const favorites = readArray(STORAGE_KEYS.FAVORITES).filter(function (entry) {
      return entry.goodsId !== id
    })
    store().setStorageSync(STORAGE_KEYS.FAVORITES, favorites)
    return true
  })
}

/* ---------- 收藏 ---------- */

/** 切换收藏，返回切换后的状态：true = 已收藏。 */
function toggleFavorite(goodsId) {
  return init().then(function () {
    const list = readArray(STORAGE_KEYS.FAVORITES)
    const index = list.findIndex(function (entry) { return entry.goodsId === goodsId })
    let favorited
    if (index >= 0) {
      list.splice(index, 1)
      favorited = false
    } else {
      list.unshift({ goodsId: goodsId, createdAt: Date.now() })
      favorited = true
    }
    store().setStorageSync(STORAGE_KEYS.FAVORITES, list)
    return favorited
  })
}

function isFavorite(goodsId) {
  return init().then(function () {
    return readArray(STORAGE_KEYS.FAVORITES).some(function (entry) { return entry.goodsId === goodsId })
  })
}

/** 收藏的商品，按收藏时间倒序；已删除的商品不返回。 */
function listFavorites() {
  return init().then(function () {
    const goodsById = {}
    readGoods().forEach(function (goods) { goodsById[goods.id] = goods })
    return readArray(STORAGE_KEYS.FAVORITES)
      .slice()
      .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
      .map(function (entry) { return goodsById[entry.goodsId] || null })
      .filter(Boolean)
  })
}

/* ---------- 搜索历史 ---------- */

function getSearchHistory() {
  return init().then(function () {
    return readArray(STORAGE_KEYS.HISTORY).filter(function (item) {
      return typeof item === 'string' && item
    })
  })
}

/** 记一条搜索历史：空串忽略，重复的移到最前，最多保留 MAX_SEARCH_HISTORY 条。返回新列表。 */
function addSearchHistory(keyword) {
  const value = String(keyword || '').trim()
  if (!value) return getSearchHistory()
  return init().then(function () {
    const list = readArray(STORAGE_KEYS.HISTORY).filter(function (item) {
      return typeof item === 'string' && item && item !== value
    })
    const next = [value].concat(list).slice(0, MAX_SEARCH_HISTORY)
    store().setStorageSync(STORAGE_KEYS.HISTORY, next)
    return next
  })
}

function clearSearchHistory() {
  return init().then(function () {
    store().setStorageSync(STORAGE_KEYS.HISTORY, [])
  })
}

/* ---------- 用户与认证 ---------- */

function getUser() {
  return init().then(readUser)
}

/** 浅合并用户字段并持久化，返回合并后的用户。 */
function updateUser(patch) {
  return init().then(function () {
    const user = readUser()
    USER_FIELDS.forEach(function (field) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, field)) user[field] = patch[field]
    })
    store().setStorageSync(STORAGE_KEYS.USER, user)
    return user
  })
}

/* ---------- 教材 ---------- */

/** 按 ISBN 查教材（字典 + 本地自建）。ISBN 先清洗，ISBN-10 会转成 13 位。 */
function findTextbookByIsbn(isbn) {
  return init().then(function () {
    const normalized = normalizeIsbn(isbn)
    if (!normalized) return null
    return allTextbooks().find(function (book) { return book.isbn13 === normalized }) || null
  })
}

/** 教材列表（字典 + 本地自建）。major / grade 任一为空 = 不限。 */
function listTextbooks(query) {
  const q = query || {}
  return init().then(function () {
    return allTextbooks().filter(function (book) { return matchesMajorGrade(book, q.major, q.grade) })
  })
}

/** 把教材库里没有的书写进本地词典，之后扫码和搜索都能命中。 */
function addCustomTextbook(input) {
  const data = input || {}
  return init().then(function () {
    const title = String(data.title || '').trim()
    if (!title) throw new Error('书名不能为空')
    const isbn13 = normalizeIsbn(data.isbn13)
    const book = {
      id: 'custom_' + (isbn13 || Date.now().toString(36)),
      isbn13: isbn13,
      title: title,
      edition: String(data.edition || '').trim() || '未注明版次',
      publisher: String(data.publisher || '').trim() || '未注明出版社',
      category: '教材资料',
      courses: [title],
      majors: [],
      grades: [],
      referencePrice: roundPrice(data.referencePrice) || 0,
      priceSource: 'mock',
      aliases: [],
      pinyinInitials: [searchUtil.getInitials(title)],
      cover: DEFAULT_BOOK_COVER
    }
    const list = customBooks().filter(function (entry) { return !isbn13 || entry.isbn13 !== isbn13 })
    list.push(book)
    store().setStorageSync(STORAGE_KEYS.CUSTOM_BOOKS, list)
    return book
  })
}

/* ---------- 联想 ---------- */

/** 实时联想：返回 { textbooks, goods }，各最多 5 条。与正式搜索共用同一套标准化和评分。 */
function suggest(keyword) {
  return init().then(function () {
    if (!searchUtil.normalizeInput(keyword)) return { textbooks: [], goods: [] }
    const textbooks = searchUtil.searchTextbooks(allTextbooks(), keyword)
      .slice(0, SUGGEST_LIMIT)
      .map(function (entry) { return entry.textbook })
    const onSale = readGoods().filter(function (goods) { return goods.status === GOODS_STATUS.ON_SALE })
    const goods = searchUtil.searchGoods(onSale, keyword)
      .slice(0, SUGGEST_LIMIT)
      .map(function (entry) { return entry.goods })
    return { textbooks: textbooks, goods: goods }
  })
}

module.exports = {
  init,
  listGoods,
  getGoods,
  publishGoods,
  publishBatch,
  updateGoods,
  deleteGoods,
  toggleFavorite,
  isFavorite,
  listFavorites,
  getSearchHistory,
  addSearchHistory,
  clearSearchHistory,
  getUser,
  updateUser,
  findTextbookByIsbn,
  listTextbooks,
  addCustomTextbook,
  suggest
}
