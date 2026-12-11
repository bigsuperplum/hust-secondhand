// 统一数据访问层：页面只通过本模块读写用户、认证、商品、收藏、搜索历史与教材。
//
// 运行模式：
// - remote：检测到后端 API 可达（浏览器预览器同源 /api 或独立后端 API_BASE_URL）时，
//   全部用户鉴权、资料、校园认证、商品、收藏、搜索历史均通过 wx.request 走真实后端并持久化。
// - local：在 Node 无服务环境或本地未启动后端时，自动降级为本地缓存（wx.setStorageSync / 内存），
//   保持同一套 Promise 接口语义。
// 接口说明见 docs/data-service-contract.md。

const {
  DISTRICTS, CATEGORIES, PICKUP_NOTES, MAJORS, GRADES, GOODS_STATUS,
  API_BASE_URL, STORAGE_KEYS, CURRENT_USER_ID, ADMIN_USER_ID,
  CAMPUS_EMAIL_SUFFIX, MAX_SEARCH_HISTORY
} = require('../data/constants.js')
const TEXTBOOKS = require('../data/textbookDict.js')
const { MOCK_GOODS, MOCK_USER, MOCK_ADMIN_USER, MOCK_FAVORITES } = require('../data/mockData.js')
const searchUtil = require('../utils/searchUtil.js')
const { normalizeIsbn } = require('../utils/isbn.js')

const ALL = '全部'
const ALLOWED_DISTRICTS = DISTRICTS.filter(function (d) { return d !== ALL })
const ALLOWED_CATEGORIES = CATEGORIES.filter(function (c) { return c !== ALL })
const DEFAULT_BOOK_COVER = '/images/goods/box.png'
const SUGGEST_LIMIT = 5
const MAX_PAGE_SIZE = 500
const USER_FIELDS = ['nickname', 'avatar', 'wechat', 'qq', 'major', 'grade']
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@hust\.edu\.cn$/i
const CODE_RE = /^\d{6}$/
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/

const ADMIN_SAMPLE_ISBNS = [
  { label: '已收录：高等数学（上册）', code: '9787040396638' },
  { label: '已收录：数据结构（C语言版）', code: '9787115379504' },
  { label: '未收录：一本教材库里没有的书', code: '9787302726746' },
  { label: '无效：不是 ISBN 的商品条码', code: '6921168509256' }
]

/* ---------- 存储适配 ---------- */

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

function write(key, value) {
  store().setStorageSync(key, value)
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function roundPrice(value) {
  return Math.round(Number(value) * 100) / 100
}

function matchesMajorGrade(book, major, grade) {
  if (major && asArray(book.majors).indexOf(major) === -1) return false
  if (grade && asArray(book.grades).indexOf(grade) === -1) return false
  return true
}

function sanitizeUser(user) {
  if (!user) return null
  const isAdmin = user.role === 'admin' || user.isAdmin === true
  return {
    id: user.id,
    username: user.username || '',
    nickname: user.nickname || '未命名',
    avatar: user.avatar || '/images/avatars/avatar-1.png',
    wechat: user.wechat || '',
    qq: user.qq || '',
    major: user.major || MAJORS[0],
    grade: user.grade || GRADES[0],
    role: isAdmin ? 'admin' : 'user',
    isAdmin: isAdmin,
    isVerified: !!user.isVerified,
    campusEmail: user.campusEmail || '',
    verifiedAt: user.verifiedAt || 0
  }
}

/* ---------- HTTP 请求适配（remote 模式） ---------- */

function getApiBase() {
  if (typeof window !== 'undefined' && window.__PREVIEW_BUNDLE && typeof window.__PREVIEW_BUNDLE.apiBase === 'string') {
    return window.__PREVIEW_BUNDLE.apiBase
  }
  return API_BASE_URL
}

function canUseRequest() {
  return typeof wx !== 'undefined' && wx && typeof wx.request === 'function'
}

function getToken() {
  return String(read(STORAGE_KEYS.TOKEN, '') || '')
}

function setToken(token) {
  write(STORAGE_KEYS.TOKEN, token || '')
}

function buildQuery(params) {
  if (!params) return ''
  const parts = []
  Object.keys(params).forEach(function (key) {
    const val = params[key]
    if (val === undefined || val === null || val === '') return
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(val)))
  })
  return parts.length ? '?' + parts.join('&') : ''
}

function apiRequest(method, endpoint, options) {
  const opts = options || {}
  const url = getApiBase() + endpoint + buildQuery(opts.query)
  const header = Object.assign({ 'Content-Type': 'application/json' }, opts.header || {})
  const token = getToken()
  if (token && !opts.noAuth) header.Authorization = 'Bearer ' + token

  return new Promise(function (resolve, reject) {
    wx.request({
      url: url,
      method: method,
      data: opts.body,
      header: header,
      timeout: opts.timeout || 8000,
      success: function (res) {
        const status = res.statusCode || 0
        const data = res.data || {}
        if (status >= 200 && status < 300) {
          resolve(data)
          return
        }
        const message = (data && typeof data === 'object' && data.error)
          ? data.error
          : ('请求失败（HTTP ' + status + '）')
        const err = new Error(message)
        err.statusCode = status
        err.code = data && data.code ? data.code : ''
        err.data = data
        if (status === 401 && !opts.ignoreUnauthorized) {
          setToken('')
          cachedUser = null
        }
        reject(err)
      },
      fail: function (err) {
        const message = (err && (err.errMsg || err.message)) || '网络请求失败'
        const wrapped = new Error(message)
        wrapped.isNetworkError = true
        reject(wrapped)
      }
    })
  })
}

/* ---------- 本地降级存储逻辑（local 模式） ---------- */

let localSequence = 0
let localUserSeq = 0
const localVerifyCodes = {}

function localReadUsers() {
  const list = read(STORAGE_KEYS.USERS, null)
  if (Array.isArray(list) && list.length) return list
  return [
    Object.assign(clone(MOCK_USER), { localPassword: '123456' }),
    Object.assign(clone(MOCK_ADMIN_USER), { localPassword: 'admin123' })
  ]
}

function localWriteUsers(list) {
  write(STORAGE_KEYS.USERS, list)
}

function localReadUser() {
  if (read(STORAGE_KEYS.LOGGED_OUT, '') === '1') return null
  const value = read(STORAGE_KEYS.USER, null)
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return sanitizeUser(Object.assign({}, MOCK_USER, value))
  }
  return sanitizeUser(MOCK_USER)
}

function localSaveCurrentUser(user) {
  if (!user) {
    write(STORAGE_KEYS.LOGGED_OUT, '1')
    write(STORAGE_KEYS.USER, '')
    return null
  }
  write(STORAGE_KEYS.LOGGED_OUT, '')
  const clean = sanitizeUser(user)
  write(STORAGE_KEYS.USER, clean)
  const users = localReadUsers()
  const idx = users.findIndex(function (u) { return u.id === clean.id })
  if (idx >= 0) {
    users[idx] = Object.assign({}, users[idx], clean)
  } else {
    users.push(Object.assign({}, user, clean))
  }
  localWriteUsers(users)
  return clean
}

function localReadGoods() {
  const value = read(STORAGE_KEYS.GOODS, null)
  return Array.isArray(value) ? value : clone(MOCK_GOODS)
}

function localReadFavoritesMap() {
  const raw = read(STORAGE_KEYS.FAVORITES, null)
  if (Array.isArray(raw)) {
    const map = {}
    map[CURRENT_USER_ID] = raw
    return map
  }
  if (raw && typeof raw === 'object') return raw
  const map = {}
  map[CURRENT_USER_ID] = MOCK_FAVORITES.map(function (id) { return { goodsId: id, createdAt: Date.now() } })
  return map
}

function localReadHistoryMap() {
  const raw = read(STORAGE_KEYS.HISTORY, null)
  if (Array.isArray(raw)) {
    const map = {}
    map[CURRENT_USER_ID] = raw
    return map
  }
  return raw && typeof raw === 'object' ? raw : {}
}

function localCustomBooks() {
  const value = read(STORAGE_KEYS.CUSTOM_BOOKS, null)
  return Array.isArray(value) ? value : []
}

function localAllTextbooks() {
  return TEXTBOOKS.concat(localCustomBooks())
}

function localSeed() {
  if (read(STORAGE_KEYS.SEEDED, false) === true) return
  write(STORAGE_KEYS.GOODS, clone(MOCK_GOODS))
  const favMap = {}
  favMap[CURRENT_USER_ID] = MOCK_FAVORITES.map(function (goodsId) {
    return { goodsId: goodsId, createdAt: Date.now() }
  })
  write(STORAGE_KEYS.FAVORITES, favMap)
  write(STORAGE_KEYS.USERS, [
    Object.assign(clone(MOCK_USER), { localPassword: '123456' }),
    Object.assign(clone(MOCK_ADMIN_USER), { localPassword: 'admin123' })
  ])
  write(STORAGE_KEYS.USER, sanitizeUser(MOCK_USER))
  write(STORAGE_KEYS.HISTORY, {})
  write(STORAGE_KEYS.CUSTOM_BOOKS, [])
  write(STORAGE_KEYS.LOGGED_OUT, '')
  write(STORAGE_KEYS.SEEDED, true)
}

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

function newGoodsId() {
  localSequence += 1
  return 'g_' + Date.now().toString(36) + '_' + localSequence.toString(36) + Math.random().toString(36).slice(2, 6)
}

function sameTextbook(a, b) {
  if (b.textbookId && a.textbookId === b.textbookId) return true
  return !!(b.isbn13 && a.isbn13 === b.isbn13)
}

function normalizePickupNotes(draft) {
  const raw = Array.isArray(draft.pickupNotes)
    ? draft.pickupNotes
    : (draft.pickupNote ? [draft.pickupNote] : [])
  const seen = {}
  const list = []
  raw.forEach(function (item) {
    const label = String(item || '').trim()
    if (!label || seen[label]) return
    if (PICKUP_NOTES.indexOf(label) === -1) return
    seen[label] = true
    list.push(label)
  })
  return list
}

function buildLocalGoods(draft, user) {
  const title = String(draft.title || '').trim()
  const price = roundPrice(draft.price)
  if (!title) throw new Error('标题不能为空')
  if (!isFinite(price) || price <= 0) throw new Error('价格必须大于 0')
  const district = String(draft.district || '').trim()
  if (ALLOWED_DISTRICTS.indexOf(district) === -1) {
    throw new Error('请选择有效的校园片区（' + ALLOWED_DISTRICTS.join('、') + '）')
  }
  const category = String(draft.category || ALLOWED_CATEGORIES[0]).trim()
  const pickupNotes = normalizePickupNotes(draft)
  return {
    id: newGoodsId(),
    sellerId: user.id,
    sellerName: user.nickname,
    sellerAvatar: user.avatar,
    sellerContact: { wechat: user.wechat || '', qq: user.qq || '' },
    isVerified: !!user.isVerified,
    title: title,
    description: String(draft.description || '').trim(),
    price: price,
    condition: draft.condition || '九成新',
    category: category,
    district: district,
    pickupNotes: pickupNotes,
    pickupNote: pickupNotes.join(' · '),
    images: asArray(draft.images).slice(),
    courseTags: asArray(draft.courseTags).slice(),
    isbn13: draft.isbn13 || '',
    textbookId: draft.textbookId || '',
    status: GOODS_STATUS.ON_SALE,
    createdAt: Date.now()
  }
}

/* ---------- 初始化与模式探测 ---------- */

let mode = 'local'
let initPromise = null
let cachedUser = null

function bootstrapRemoteSession() {
  const token = getToken()
  if (token) {
    return apiRequest('GET', '/api/auth/me', { ignoreUnauthorized: true })
      .then(function (res) {
        cachedUser = sanitizeUser(res.user)
        write(STORAGE_KEYS.LOGGED_OUT, '')
      })
      .catch(function () {
        setToken('')
        cachedUser = null
        return maybeAutoDemoLogin()
      })
  }
  return maybeAutoDemoLogin()
}

function maybeAutoDemoLogin() {
  if (read(STORAGE_KEYS.LOGGED_OUT, '') === '1') {
    cachedUser = null
    return Promise.resolve()
  }
  return apiRequest('POST', '/api/auth/demo', { body: { role: 'user' }, noAuth: true })
    .then(function (res) {
      setToken(res.token)
      cachedUser = sanitizeUser(res.user)
    })
    .catch(function () {
      cachedUser = null
    })
}

function init() {
  if (!initPromise) {
    initPromise = Promise.resolve().then(function () {
      if (!canUseRequest()) {
        mode = 'local'
        localSeed()
        cachedUser = localReadUser()
        return
      }
      return apiRequest('GET', '/api/health', { noAuth: true, timeout: 2500 })
        .then(function (health) {
          if (health && health.ok) {
            mode = 'remote'
            return bootstrapRemoteSession()
          }
          mode = 'local'
          localSeed()
          cachedUser = localReadUser()
        })
        .catch(function () {
          mode = 'local'
          localSeed()
          cachedUser = localReadUser()
        })
    }).catch(function (err) {
      initPromise = null
      throw err
    })
  }
  return initPromise
}

function getMode() {
  return mode
}

/* ---------- 认证与用户 ---------- */

function getUser() {
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) {
        cachedUser = null
        return null
      }
      return apiRequest('GET', '/api/auth/me')
        .then(function (res) {
          cachedUser = sanitizeUser(res.user)
          return cachedUser
        })
        .catch(function (err) {
          if (err && err.statusCode === 401) {
            cachedUser = null
            return null
          }
          throw err
        })
    }
    cachedUser = localReadUser()
    return cachedUser
  })
}

function isLoggedIn() {
  return getUser().then(function (user) { return !!user })
}

function login(username, password) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/auth/login', {
        body: { username: username, password: password },
        noAuth: true
      }).then(function (res) {
        setToken(res.token)
        write(STORAGE_KEYS.LOGGED_OUT, '')
        cachedUser = sanitizeUser(res.user)
        return cachedUser
      })
    }
    const name = String(username || '').trim().toLowerCase()
    const pwd = String(password || '')
    const found = localReadUsers().find(function (u) {
      return String(u.username || '').toLowerCase() === name && u.localPassword === pwd
    })
    if (!found) throw new Error('用户名或密码错误')
    cachedUser = localSaveCurrentUser(found)
    return cachedUser
  })
}

function register(input) {
  const data = input || {}
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/auth/register', {
        body: data,
        noAuth: true
      }).then(function (res) {
        setToken(res.token)
        write(STORAGE_KEYS.LOGGED_OUT, '')
        cachedUser = sanitizeUser(res.user)
        return cachedUser
      })
    }
    const username = String(data.username || '').trim()
    const password = String(data.password || '')
    if (!USERNAME_RE.test(username)) throw new Error('用户名须为 3 到 20 位字母、数字或下划线')
    if (password.length < 6 || password.length > 64) throw new Error('密码长度须为 6 到 64 位')
    const users = localReadUsers()
    if (users.some(function (u) { return String(u.username || '').toLowerCase() === username.toLowerCase() })) {
      throw new Error('该用户名已被注册')
    }
    localUserSeq += 1
    const created = {
      id: 'u_local_' + Date.now().toString(36) + '_' + localUserSeq,
      username: username,
      nickname: String(data.nickname || '').trim() || username,
      avatar: '/images/avatars/avatar-1.png',
      wechat: String(data.wechat || '').trim(),
      qq: String(data.qq || '').trim(),
      major: data.major && MAJORS.indexOf(data.major) >= 0 ? data.major : MAJORS[0],
      grade: data.grade && GRADES.indexOf(data.grade) >= 0 ? data.grade : GRADES[0],
      role: 'user',
      isAdmin: false,
      isVerified: false,
      campusEmail: '',
      verifiedAt: 0,
      localPassword: password
    }
    users.push(created)
    localWriteUsers(users)
    cachedUser = localSaveCurrentUser(created)
    return cachedUser
  })
}

function wxLogin() {
  return init().then(function () {
    const getCode = function () {
      if (typeof wx !== 'undefined' && wx && typeof wx.login === 'function') {
        return new Promise(function (resolve, reject) {
          wx.login({
            success: function (res) { resolve(res.code || '') },
            fail: reject
          })
        })
      }
      return Promise.resolve('local_wx_code')
    }
    return getCode().then(function (code) {
      if (mode === 'remote') {
        return apiRequest('POST', '/api/auth/wx-login', {
          body: { code: code },
          noAuth: true
        }).then(function (res) {
          setToken(res.token)
          write(STORAGE_KEYS.LOGGED_OUT, '')
          cachedUser = sanitizeUser(res.user)
          return cachedUser
        })
      }
      const users = localReadUsers()
      let wxUser = users.find(function (u) { return u.id === 'u_wx_demo' })
      if (!wxUser) {
        wxUser = {
          id: 'u_wx_demo',
          username: 'wx_hust',
          nickname: '微信同学',
          avatar: '/images/avatars/avatar-2.png',
          wechat: '',
          qq: '',
          major: MAJORS[0],
          grade: GRADES[0],
          role: 'user',
          isAdmin: false,
          isVerified: false,
          campusEmail: '',
          verifiedAt: 0,
          localPassword: ''
        }
        users.push(wxUser)
        localWriteUsers(users)
      }
      cachedUser = localSaveCurrentUser(wxUser)
      return cachedUser
    })
  })
}

function logout() {
  return init().then(function () {
    if (mode === 'remote') {
      const done = function () {
        setToken('')
        write(STORAGE_KEYS.LOGGED_OUT, '1')
        cachedUser = null
      }
      return apiRequest('POST', '/api/auth/logout', { ignoreUnauthorized: true })
        .then(done, done)
    }
    cachedUser = localSaveCurrentUser(null)
  })
}

/** 调试角色切换（普通用户 / 管理员），浏览器预览侧栏与本地隐藏手势共用。 */
function switchDemoRole(role) {
  const targetRole = role === 'admin' ? 'admin' : 'user'
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/auth/demo', {
        body: { role: targetRole },
        noAuth: true
      }).then(function (res) {
        setToken(res.token)
        write(STORAGE_KEYS.LOGGED_OUT, '')
        cachedUser = sanitizeUser(res.user)
        return cachedUser
      })
    }
    const targetId = targetRole === 'admin' ? ADMIN_USER_ID : CURRENT_USER_ID
    const users = localReadUsers()
    const target = users.find(function (u) { return u.id === targetId }) ||
      (targetRole === 'admin' ? MOCK_ADMIN_USER : MOCK_USER)
    cachedUser = localSaveCurrentUser(target)
    return cachedUser
  })
}

/** 浅合并用户资料并持久化，严禁客户端直接改 role / isAdmin / isVerified。 */
function updateUser(patch) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('PATCH', '/api/users/me', { body: patch || {} })
        .then(function (res) {
          cachedUser = sanitizeUser(res.user)
          return cachedUser
        })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    USER_FIELDS.forEach(function (field) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, field)) user[field] = patch[field]
    })
    cachedUser = localSaveCurrentUser(user)
    return cachedUser
  })
}

/* ---------- 校园认证 ---------- */

function sendVerifyCode(email) {
  return init().then(function () {
    const clean = String(email || '').trim()
    if (mode === 'remote') {
      return apiRequest('POST', '/api/verify/send-code', { body: { email: clean } })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    if (!EMAIL_RE.test(clean)) throw new Error('请输入以' + CAMPUS_EMAIL_SUFFIX + '结尾的校园邮箱')
    let code = ''
    for (let i = 0; i < 6; i++) code += Math.floor(Math.random() * 10)
    localVerifyCodes[user.id] = { email: clean, code: code, expiresAt: Date.now() + 5 * 60 * 1000 }
    return { ok: true, email: clean, expiresIn: 300, cooldown: 60, devCode: code }
  })
}

function confirmVerifyCode(email, code) {
  return init().then(function () {
    const cleanEmail = String(email || '').trim()
    const cleanCode = String(code || '').trim()
    if (mode === 'remote') {
      return apiRequest('POST', '/api/verify/confirm', { body: { email: cleanEmail, code: cleanCode } })
        .then(function (res) {
          cachedUser = sanitizeUser(res.user)
          return cachedUser
        })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    if (!EMAIL_RE.test(cleanEmail)) throw new Error('请输入以' + CAMPUS_EMAIL_SUFFIX + '结尾的校园邮箱')
    if (!CODE_RE.test(cleanCode)) throw new Error('请输入 6 位数字验证码')
    const rec = localVerifyCodes[user.id]
    if (!rec) throw new Error('请先获取验证码')
    if (rec.expiresAt < Date.now()) throw new Error('验证码已过期，请重新获取')
    if (rec.email.toLowerCase() !== cleanEmail.toLowerCase()) {
      const err = new Error('邮箱已修改，请重新获取验证码')
      err.code = 'EMAIL_CHANGED'
      throw err
    }
    if (rec.code !== cleanCode) throw new Error('验证码不正确，请重新核对')
    delete localVerifyCodes[user.id]
    user.isVerified = true
    user.campusEmail = rec.email
    user.verifiedAt = Date.now()
    cachedUser = localSaveCurrentUser(user)
    return cachedUser
  })
}

/* ---------- 管理员：模拟扫码样例 ---------- */

function getAdminSampleIsbns() {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('GET', '/api/admin/sample-isbns').then(function (res) { return res.samples || [] })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    if (!user.isAdmin) throw new Error('仅管理员可执行此操作')
    return clone(ADMIN_SAMPLE_ISBNS)
  })
}

/* ---------- 商品 ---------- */

function listGoods(query) {
  const q = query || {}
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('GET', '/api/goods', {
        query: {
          keyword: q.keyword,
          district: q.district,
          category: q.category,
          status: q.status,
          sellerId: q.sellerId,
          sort: q.sort,
          page: q.page,
          pageSize: q.pageSize
        },
        noAuth: true
      })
    }
    let items = localReadGoods()
    const status = q.status || GOODS_STATUS.ON_SALE
    if (status !== 'all') items = items.filter(function (goods) { return goods.status === status })
    if (q.sellerId) items = items.filter(function (goods) { return goods.sellerId === q.sellerId })
    if (q.district && q.district !== ALL) items = items.filter(function (goods) { return goods.district === q.district })
    if (q.category && q.category !== ALL) items = items.filter(function (goods) { return goods.category === q.category })

    const keyword = String(q.keyword || '').trim()
    if (keyword) {
      items = searchUtil.searchGoods(items, keyword).map(function (entry) { return entry.goods })
    }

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
    if (mode === 'remote') {
      return apiRequest('GET', '/api/goods/' + encodeURIComponent(id), { noAuth: true })
        .then(function (res) { return res.goods || null })
        .catch(function (err) {
          if (err && err.statusCode === 404) return null
          throw err
        })
    }
    return localReadGoods().find(function (goods) { return goods.id === id }) || null
  })
}

function publishGoods(draft) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/goods', { body: draft || {} })
        .then(function (res) { return res.goods })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    const goods = buildLocalGoods(draft || {}, user)
    const list = localReadGoods()
    list.unshift(goods)
    write(STORAGE_KEYS.GOODS, list)
    return goods
  })
}

function publishBatch(drafts) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/goods/batch', { body: { drafts: asArray(drafts) } })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    const list = localReadGoods()
    const onSale = list.filter(function (goods) {
      return goods.sellerId === user.id && goods.status === GOODS_STATUS.ON_SALE
    })
    const created = []
    const skipped = []
    asArray(drafts).forEach(function (draft) {
      const duplicate = onSale.find(function (goods) { return sameTextbook(goods, draft) })
      if (duplicate) {
        skipped.push(Object.assign({}, draft, { duplicateOf: duplicate.id }))
        return
      }
      const goods = buildLocalGoods(draft, user)
      list.unshift(goods)
      onSale.push(goods)
      created.push(goods)
    })
    if (created.length) write(STORAGE_KEYS.GOODS, list)
    return { created: created, skipped: skipped }
  })
}

function updateGoods(id, patch) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('PATCH', '/api/goods/' + encodeURIComponent(id), { body: patch || {} })
        .then(function (res) { return res.goods || null })
        .catch(function (err) {
          if (err && err.statusCode === 404) return null
          throw err
        })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    const list = localReadGoods()
    const index = list.findIndex(function (goods) { return goods.id === id })
    if (index === -1) return null
    if (list[index].sellerId !== user.id && !user.isAdmin) throw new Error('只能操作自己发布的商品')
    const status = patch && patch.status
    if (status !== GOODS_STATUS.ON_SALE && status !== GOODS_STATUS.SOLD) {
      throw new Error('不支持的商品状态')
    }
    list[index] = Object.assign({}, list[index], { status: status })
    write(STORAGE_KEYS.GOODS, list)
    return list[index]
  })
}

function deleteGoods(id) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('DELETE', '/api/goods/' + encodeURIComponent(id))
        .then(function (res) { return !!res.deleted })
        .catch(function (err) {
          if (err && err.statusCode === 404) return false
          throw err
        })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    const list = localReadGoods()
    const index = list.findIndex(function (goods) { return goods.id === id })
    if (index === -1) return false
    if (list[index].sellerId !== user.id && !user.isAdmin) throw new Error('只能删除自己发布的商品')
    list.splice(index, 1)
    write(STORAGE_KEYS.GOODS, list)
    const favMap = localReadFavoritesMap()
    Object.keys(favMap).forEach(function (uid) {
      favMap[uid] = asArray(favMap[uid]).filter(function (entry) { return entry.goodsId !== id })
    })
    write(STORAGE_KEYS.FAVORITES, favMap)
    return true
  })
}

/* ---------- 收藏 ---------- */

function toggleFavorite(goodsId) {
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/favorites/toggle', { body: { goodsId: goodsId } })
        .then(function (res) { return !!res.favorited })
    }
    const user = localReadUser()
    if (!user) throw new Error('请先登录')
    const map = localReadFavoritesMap()
    const list = asArray(map[user.id]).slice()
    const index = list.findIndex(function (entry) { return entry.goodsId === goodsId })
    let favorited
    if (index >= 0) {
      list.splice(index, 1)
      favorited = false
    } else {
      list.unshift({ goodsId: goodsId, createdAt: Date.now() })
      favorited = true
    }
    map[user.id] = list
    write(STORAGE_KEYS.FAVORITES, map)
    return favorited
  })
}

function isFavorite(goodsId) {
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) return false
      return apiRequest('GET', '/api/favorites/' + encodeURIComponent(goodsId), { ignoreUnauthorized: true })
        .then(function (res) { return !!res.favorited })
        .catch(function (err) {
          if (err && err.statusCode === 401) return false
          throw err
        })
    }
    const user = localReadUser()
    if (!user) return false
    const map = localReadFavoritesMap()
    return asArray(map[user.id]).some(function (entry) { return entry.goodsId === goodsId })
  })
}

function listFavorites() {
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) return []
      return apiRequest('GET', '/api/favorites', { ignoreUnauthorized: true })
        .then(function (res) { return res.items || [] })
        .catch(function (err) {
          if (err && err.statusCode === 401) return []
          throw err
        })
    }
    const user = localReadUser()
    if (!user) return []
    const goodsById = {}
    localReadGoods().forEach(function (goods) { goodsById[goods.id] = goods })
    const map = localReadFavoritesMap()
    return asArray(map[user.id])
      .slice()
      .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
      .map(function (entry) { return goodsById[entry.goodsId] || null })
      .filter(Boolean)
  })
}

/* ---------- 搜索历史 ---------- */

function getSearchHistory() {
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) return []
      return apiRequest('GET', '/api/search-history', { ignoreUnauthorized: true })
        .then(function (res) { return res.items || [] })
        .catch(function (err) {
          if (err && err.statusCode === 401) return []
          throw err
        })
    }
    const user = localReadUser()
    if (!user) return []
    const map = localReadHistoryMap()
    return asArray(map[user.id]).filter(function (item) { return typeof item === 'string' && item })
  })
}

function addSearchHistory(keyword) {
  const value = String(keyword || '').trim()
  if (!value) return getSearchHistory()
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) return []
      return apiRequest('POST', '/api/search-history', { body: { keyword: value }, ignoreUnauthorized: true })
        .then(function (res) { return res.items || [] })
        .catch(function (err) {
          if (err && err.statusCode === 401) return []
          throw err
        })
    }
    const user = localReadUser()
    if (!user) return []
    const map = localReadHistoryMap()
    const list = asArray(map[user.id]).filter(function (item) {
      return typeof item === 'string' && item && item !== value
    })
    const next = [value].concat(list).slice(0, MAX_SEARCH_HISTORY)
    map[user.id] = next
    write(STORAGE_KEYS.HISTORY, map)
    return next
  })
}

function clearSearchHistory() {
  return init().then(function () {
    if (mode === 'remote') {
      if (!getToken()) return
      return apiRequest('DELETE', '/api/search-history', { ignoreUnauthorized: true }).then(function () {})
    }
    const user = localReadUser()
    if (!user) return
    const map = localReadHistoryMap()
    map[user.id] = []
    write(STORAGE_KEYS.HISTORY, map)
  })
}

/* ---------- 教材与联想 ---------- */

function findTextbookByIsbn(isbn) {
  return init().then(function () {
    if (mode === 'remote') {
      const normalized = normalizeIsbn(isbn)
      if (!normalized) return null
      return apiRequest('GET', '/api/textbooks/isbn/' + encodeURIComponent(normalized), { noAuth: true })
        .then(function (res) { return res.textbook || null })
    }
    const normalized = normalizeIsbn(isbn)
    if (!normalized) return null
    return localAllTextbooks().find(function (book) { return book.isbn13 === normalized }) || null
  })
}

function listTextbooks(query) {
  const q = query || {}
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('GET', '/api/textbooks', {
        query: { major: q.major, grade: q.grade },
        noAuth: true
      }).then(function (res) { return res.items || [] })
    }
    return localAllTextbooks().filter(function (book) { return matchesMajorGrade(book, q.major, q.grade) })
  })
}

function addCustomTextbook(input) {
  const data = input || {}
  return init().then(function () {
    if (mode === 'remote') {
      return apiRequest('POST', '/api/textbooks/custom', { body: data })
        .then(function (res) { return res.textbook })
    }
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
    const list = localCustomBooks().filter(function (entry) { return !isbn13 || entry.isbn13 !== isbn13 })
    list.push(book)
    write(STORAGE_KEYS.CUSTOM_BOOKS, list)
    return book
  })
}

function suggest(keyword) {
  return init().then(function () {
    if (mode === 'remote') {
      if (!searchUtil.normalizeInput(keyword)) return { textbooks: [], goods: [] }
      return apiRequest('GET', '/api/suggest', { query: { keyword: keyword }, noAuth: true })
    }
    if (!searchUtil.normalizeInput(keyword)) return { textbooks: [], goods: [] }
    const textbooks = searchUtil.searchTextbooks(localAllTextbooks(), keyword)
      .slice(0, SUGGEST_LIMIT)
      .map(function (entry) { return entry.textbook })
    const onSale = localReadGoods().filter(function (goods) { return goods.status === GOODS_STATUS.ON_SALE })
    const goods = searchUtil.searchGoods(onSale, keyword)
      .slice(0, SUGGEST_LIMIT)
      .map(function (entry) { return entry.goods })
    return { textbooks: textbooks, goods: goods }
  })
}

module.exports = {
  init,
  getMode,
  isLoggedIn,
  login,
  register,
  wxLogin,
  logout,
  switchDemoRole,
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
  sendVerifyCode,
  confirmVerifyCode,
  getAdminSampleIsbns,
  findTextbookByIsbn,
  listTextbooks,
  addCustomTextbook,
  suggest
}
