'use strict'
// 零依赖 Node.js HTTP REST API 处理器。
// 可由 server/index.js 独立启动（默认 3000 端口），也可挂载到 tools/preview/server.js 的 /api/* 下供浏览器预览直接联调。

const https = require('https')
const {
  DISTRICTS, CATEGORIES, PICKUP_NOTES, GOODS_STATUS, CURRENT_USER_ID, ADMIN_USER_ID,
  MAX_SEARCH_HISTORY, MAJORS, GRADES
} = require('../data/constants.js')
const TEXTBOOKS = require('../data/textbookDict.js')
const searchUtil = require('../utils/searchUtil.js')
const { normalizeIsbn } = require('../utils/isbn.js')
const { createStore } = require('./store.js')
const {
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  generateToken,
  generateVerifyCode,
  sanitizeUser,
  validateUsername,
  validatePassword,
  validateProfilePatch,
  validateCampusEmail,
  validateVerifyCode
} = require('./auth.js')

const ALL = '全部'
const ALLOWED_DISTRICTS = DISTRICTS.filter(function (d) { return d !== ALL })
const ALLOWED_CATEGORIES = CATEGORIES.filter(function (c) { return c !== ALL })
const DEFAULT_BOOK_COVER = '/images/goods/box.png'
const SUGGEST_LIMIT = 5
const MAX_PAGE_SIZE = 500
const MAX_BODY_BYTES = 1024 * 1024
const VERIFY_EXPIRE_MS = 5 * 60 * 1000
const VERIFY_MAX_ATTEMPTS = 5

// 仅管理员可拉取的模拟扫码样例
const ADMIN_SAMPLE_ISBNS = [
  { label: '已收录：高等数学（上册）', code: '9787040396638' },
  { label: '已收录：数据结构（C语言版）', code: '9787115379504' },
  { label: '未收录：一本教材库里没有的书', code: '9787302726746' },
  { label: '无效：不是 ISBN 的商品条码', code: '6921168509256' }
]

let goodsSequence = 0
let userSequence = 0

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

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function roundPrice(value) {
  return Math.round(Number(value) * 100) / 100
}

function newGoodsId() {
  goodsSequence += 1
  return 'g_' + Date.now().toString(36) + '_' + goodsSequence.toString(36) + Math.random().toString(36).slice(2, 6)
}

function newUserId() {
  userSequence += 1
  return 'u_' + Date.now().toString(36) + '_' + userSequence.toString(36) + Math.random().toString(36).slice(2, 5)
}

function sameTextbook(a, b) {
  if (b.textbookId && a.textbookId === b.textbookId) return true
  return !!(b.isbn13 && a.isbn13 === b.isbn13)
}

function matchesMajorGrade(book, major, grade) {
  if (major && asArray(book.majors).indexOf(major) === -1) return false
  if (grade && asArray(book.grades).indexOf(grade) === -1) return false
  return true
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

function readJsonBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = []
    let total = 0
    req.on('data', function (chunk) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        const err = new Error('请求体过大')
        err.statusCode = 413
        reject(err)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) { resolve({}); return }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('请求体须为 JSON 对象')
          err.statusCode = 400
          reject(err)
          return
        }
        resolve(parsed)
      } catch (e) {
        const err = new Error('JSON 格式错误')
        err.statusCode = 400
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data, headOnly) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS'
  })
  res.end(headOnly ? undefined : body)
}

function wxCode2Session(code, appId, secret) {
  return new Promise(function (resolve, reject) {
    const endpoint = 'https://api.weixin.qq.com/sns/jscode2session' +
      '?appid=' + encodeURIComponent(appId) +
      '&secret=' + encodeURIComponent(secret) +
      '&js_code=' + encodeURIComponent(code) +
      '&grant_type=authorization_code'
    https.get(endpoint, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (parsed.errcode) {
            reject(new Error(parsed.errmsg || '微信登录校验失败'))
            return
          }
          resolve(parsed)
        } catch (err) {
          reject(new Error('解析微信登录响应失败'))
        }
      })
    }).on('error', reject)
  })
}

function createApiApp(options) {
  const opts = options || {}
  const store = createStore({ dbPath: opts.dbPath, memoryOnly: opts.memoryOnly })
  const debugMode = opts.debugMode !== undefined ? !!opts.debugMode : process.env.NODE_ENV !== 'production'
  const allowDevReset = opts.allowDevReset !== undefined ? !!opts.allowDevReset : debugMode
  const verifyCooldownMs = typeof opts.verifyCooldownMs === 'number' ? opts.verifyCooldownMs : 60 * 1000
  const silentLog = !!opts.silentLog

  function allTextbooks() {
    return TEXTBOOKS.concat(store.state.customBooks || [])
  }

  function findUserById(id) {
    return store.state.users.find(function (u) { return u.id === id }) || null
  }

  function findUserByUsername(username) {
    const target = String(username || '').trim().toLowerCase()
    return store.state.users.find(function (u) {
      return String(u.username || '').toLowerCase() === target
    }) || null
  }

  function createSession(userId) {
    const token = generateToken()
    const now = Date.now()
    store.state.sessions[token] = {
      userId: userId,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS
    }
    store.save()
    return token
  }

  function extractToken(req) {
    const auth = String(req.headers.authorization || '')
    const match = /^Bearer\s+(.+)$/i.exec(auth)
    return match ? match[1].trim() : ''
  }

  function getAuthContext(req) {
    const token = extractToken(req)
    if (!token) return null
    const session = store.state.sessions[token]
    if (!session) return null
    if (session.expiresAt && session.expiresAt < Date.now()) {
      delete store.state.sessions[token]
      store.save()
      return null
    }
    const user = findUserById(session.userId)
    if (!user) {
      delete store.state.sessions[token]
      store.save()
      return null
    }
    return { token: token, user: user }
  }

  function requireAuth(req, res) {
    const ctx = getAuthContext(req)
    if (!ctx) {
      sendJson(res, 401, { error: '请先登录' })
      return null
    }
    return ctx
  }

  function requireAdmin(req, res) {
    const ctx = requireAuth(req, res)
    if (!ctx) return null
    const isAdmin = ctx.user.role === 'admin' || ctx.user.isAdmin === true
    if (!isAdmin) {
      sendJson(res, 403, { error: '仅管理员可执行此操作' })
      return null
    }
    return ctx
  }

  function buildGoodsRecord(draft, user) {
    const title = String(draft.title || '').trim()
    const price = roundPrice(draft.price)
    if (!title) throw Object.assign(new Error('标题不能为空'), { statusCode: 400 })
    if (!isFinite(price) || price <= 0) throw Object.assign(new Error('价格必须大于 0'), { statusCode: 400 })
    const district = String(draft.district || '').trim()
    if (ALLOWED_DISTRICTS.indexOf(district) === -1) {
      throw Object.assign(new Error('请选择有效的校园片区（' + ALLOWED_DISTRICTS.join('、') + '）'), { statusCode: 400 })
    }
    const category = String(draft.category || ALLOWED_CATEGORIES[0]).trim()
    if (ALLOWED_CATEGORIES.indexOf(category) === -1) {
      throw Object.assign(new Error('不支持的商品分类'), { statusCode: 400 })
    }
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
      condition: String(draft.condition || '九成新').trim(),
      category: category,
      district: district,
      pickupNotes: pickupNotes,
      pickupNote: pickupNotes.join(' · '),
      images: asArray(draft.images).slice(),
      courseTags: asArray(draft.courseTags).slice(),
      isbn13: String(draft.isbn13 || '').trim(),
      textbookId: String(draft.textbookId || '').trim(),
      status: GOODS_STATUS.ON_SALE,
      createdAt: Date.now()
    }
  }

  async function handle(req, res) {
    const method = (req.method || 'GET').toUpperCase()
    const headOnly = method === 'HEAD'
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS'
      })
      res.end()
      return
    }

    let parsedUrl
    try {
      parsedUrl = new URL(req.url, 'http://localhost')
    } catch (err) {
      sendJson(res, 400, { error: '无效的请求地址' }, headOnly)
      return
    }
    const pathname = parsedUrl.pathname
    const query = parsedUrl.searchParams

    try {
      // ---------- 健康检查 ----------
      if (pathname === '/api/health' && (method === 'GET' || headOnly)) {
        sendJson(res, 200, { ok: true, mode: 'server', debugMode: debugMode, time: Date.now() }, headOnly)
        return
      }

      // ---------- 认证：注册 ----------
      if (pathname === '/api/auth/register' && method === 'POST') {
        const body = await readJsonBody(req)
        const uErr = validateUsername(body.username)
        if (uErr) { sendJson(res, 400, { error: uErr }); return }
        const pErr = validatePassword(body.password)
        if (pErr) { sendJson(res, 400, { error: pErr }); return }
        const username = String(body.username).trim()
        if (findUserByUsername(username)) {
          sendJson(res, 409, { error: '该用户名已被注册' })
          return
        }
        const nickname = String(body.nickname || '').trim() || username
        const profileCheck = validateProfilePatch({
          nickname: nickname,
          wechat: body.wechat !== undefined ? body.wechat : '',
          qq: body.qq !== undefined ? body.qq : '',
          major: body.major && MAJORS.indexOf(body.major) >= 0 ? body.major : MAJORS[0],
          grade: body.grade && GRADES.indexOf(body.grade) >= 0 ? body.grade : GRADES[0]
        })
        if (profileCheck.error) { sendJson(res, 400, { error: profileCheck.error }); return }

        const user = Object.assign({
          id: newUserId(),
          username: username,
          avatar: '/images/avatars/avatar-1.png',
          role: 'user',
          isAdmin: false,
          isVerified: false,
          campusEmail: '',
          verifiedAt: 0,
          passwordHash: hashPassword(body.password),
          createdAt: Date.now()
        }, profileCheck.clean)

        store.state.users.push(user)
        const token = createSession(user.id)
        sendJson(res, 201, { token: token, user: sanitizeUser(user) })
        return
      }

      // ---------- 认证：账号密码登录 ----------
      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req)
        const username = String(body.username || '').trim()
        const password = String(body.password || '')
        if (!username || !password) {
          sendJson(res, 400, { error: '请输入用户名和密码' })
          return
        }
        const user = findUserByUsername(username)
        if (!user || !verifyPassword(password, user.passwordHash)) {
          sendJson(res, 401, { error: '用户名或密码错误' })
          return
        }
        const token = createSession(user.id)
        sendJson(res, 200, { token: token, user: sanitizeUser(user) })
        return
      }

      // ---------- 认证：本地演示快捷登录（仅开发/演示模式开启） ----------
      if (pathname === '/api/auth/demo' && method === 'POST') {
        if (!debugMode) {
          sendJson(res, 403, { error: '生产环境已禁用演示快捷登录' })
          return
        }
        const body = await readJsonBody(req)
        const role = body.role === 'admin' ? 'admin' : 'user'
        const targetId = role === 'admin' ? ADMIN_USER_ID : CURRENT_USER_ID
        const user = findUserById(targetId)
        if (!user) {
          sendJson(res, 404, { error: '演示账号不存在' })
          return
        }
        const token = createSession(user.id)
        sendJson(res, 200, { token: token, user: sanitizeUser(user) })
        return
      }

      // ---------- 认证：微信 wx.login 登录 ----------
      if (pathname === '/api/auth/wx-login' && method === 'POST') {
        const body = await readJsonBody(req)
        const code = String(body.code || '').trim()
        if (!code) { sendJson(res, 400, { error: '缺少微信登录凭证 code' }); return }
        let openid = ''
        const appId = process.env.WX_APPID || ''
        const secret = process.env.WX_SECRET || ''
        if (appId && secret) {
          const wxRes = await wxCode2Session(code, appId, secret)
          openid = wxRes.openid || ''
        } else if (debugMode) {
          openid = 'wx_demo_openid'
        } else {
          sendJson(res, 501, { error: '服务端尚未配置 WX_APPID 与 WX_SECRET' })
          return
        }
        let user = store.state.users.find(function (u) { return u.openid === openid })
        if (!user) {
          user = {
            id: newUserId(),
            openid: openid,
            username: 'wx_' + openid.slice(-6),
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
            passwordHash: '',
            createdAt: Date.now()
          }
          store.state.users.push(user)
        }
        const token = createSession(user.id)
        sendJson(res, 200, { token: token, user: sanitizeUser(user) })
        return
      }

      // ---------- 认证：退出登录 ----------
      if (pathname === '/api/auth/logout' && method === 'POST') {
        const ctx = getAuthContext(req)
        if (ctx) {
          delete store.state.sessions[ctx.token]
          store.save()
        }
        sendJson(res, 200, { ok: true })
        return
      }

      // ---------- 认证：当前用户信息 ----------
      if (pathname === '/api/auth/me' && (method === 'GET' || headOnly)) {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        sendJson(res, 200, { user: sanitizeUser(ctx.user) }, headOnly)
        return
      }

      // ---------- 用户资料更新（严禁自提 role / isAdmin / isVerified） ----------
      if (pathname === '/api/users/me' && method === 'PATCH') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const checked = validateProfilePatch(body)
        if (checked.error) { sendJson(res, 400, { error: checked.error }); return }
        Object.assign(ctx.user, checked.clean)
        store.save()
        sendJson(res, 200, { user: sanitizeUser(ctx.user) })
        return
      }

      // ---------- 校园认证：发送验证码 ----------
      if (pathname === '/api/verify/send-code' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const email = String(body.email || '').trim()
        const emailErr = validateCampusEmail(email)
        if (emailErr) { sendJson(res, 400, { error: emailErr }); return }

        const now = Date.now()
        const prev = store.state.verifyCodes[ctx.user.id]
        if (prev && prev.email.toLowerCase() === email.toLowerCase() && now - prev.sentAt < verifyCooldownMs) {
          const waitSec = Math.ceil((verifyCooldownMs - (now - prev.sentAt)) / 1000)
          sendJson(res, 429, { error: '发送过于频繁，请 ' + waitSec + ' 秒后再试', retryAfter: waitSec })
          return
        }

        const code = generateVerifyCode()
        store.state.verifyCodes[ctx.user.id] = {
          email: email,
          code: code,
          sentAt: now,
          expiresAt: now + VERIFY_EXPIRE_MS,
          attempts: 0
        }
        store.save()
        if (!silentLog) {
          console.log('[verify] user=' + ctx.user.username + ' email=' + email + ' code=' + code)
        }
        const payload = {
          ok: true,
          email: email,
          expiresIn: Math.floor(VERIFY_EXPIRE_MS / 1000),
          cooldown: Math.floor(verifyCooldownMs / 1000)
        }
        if (debugMode) payload.devCode = code
        sendJson(res, 200, payload)
        return
      }

      // ---------- 校园认证：校验验证码 ----------
      if (pathname === '/api/verify/confirm' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const email = String(body.email || '').trim()
        const code = String(body.code || '').trim()
        const emailErr = validateCampusEmail(email)
        if (emailErr) { sendJson(res, 400, { error: emailErr }); return }
        const codeErr = validateVerifyCode(code)
        if (codeErr) { sendJson(res, 400, { error: codeErr }); return }

        const record = store.state.verifyCodes[ctx.user.id]
        if (!record) {
          sendJson(res, 400, { error: '请先获取验证码' })
          return
        }
        if (record.expiresAt < Date.now()) {
          delete store.state.verifyCodes[ctx.user.id]
          store.save()
          sendJson(res, 400, { error: '验证码已过期，请重新获取' })
          return
        }
        if (record.email.toLowerCase() !== email.toLowerCase()) {
          delete store.state.verifyCodes[ctx.user.id]
          store.save()
          sendJson(res, 400, { error: '邮箱已修改，请重新获取验证码', code: 'EMAIL_CHANGED' })
          return
        }
        if (record.attempts >= VERIFY_MAX_ATTEMPTS) {
          delete store.state.verifyCodes[ctx.user.id]
          store.save()
          sendJson(res, 429, { error: '错误次数过多，请重新获取验证码' })
          return
        }
        if (record.code !== code) {
          record.attempts += 1
          store.save()
          sendJson(res, 400, { error: '验证码不正确，请重新核对' })
          return
        }

        ctx.user.isVerified = true
        ctx.user.campusEmail = record.email
        ctx.user.verifiedAt = Date.now()
        delete store.state.verifyCodes[ctx.user.id]
        store.save()
        sendJson(res, 200, { user: sanitizeUser(ctx.user) })
        return
      }

      // ---------- 管理员专属：获取模拟扫码样例 ----------
      if (pathname === '/api/admin/sample-isbns' && (method === 'GET' || headOnly)) {
        const ctx = requireAdmin(req, res)
        if (!ctx) return
        sendJson(res, 200, { samples: ADMIN_SAMPLE_ISBNS }, headOnly)
        return
      }

      // ---------- 商品列表 ----------
      if (pathname === '/api/goods' && (method === 'GET' || headOnly)) {
        let items = store.state.goods.slice()
        const status = query.get('status') || GOODS_STATUS.ON_SALE
        const sellerId = query.get('sellerId') || ''
        const district = query.get('district') || ''
        const category = query.get('category') || ''
        const keyword = String(query.get('keyword') || '').trim()

        if (status !== 'all') items = items.filter(function (g) { return g.status === status })
        if (sellerId) items = items.filter(function (g) { return g.sellerId === sellerId })
        if (district && district !== ALL) items = items.filter(function (g) { return g.district === district })
        if (category && category !== ALL) items = items.filter(function (g) { return g.category === category })
        if (keyword) {
          items = searchUtil.searchGoods(items, keyword).map(function (entry) { return entry.goods })
        }

        const sort = query.get('sort') || (keyword ? 'relevance' : 'newest')
        if (!keyword || sort !== 'relevance') items = sortGoods(items, sort)

        const total = items.length
        const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(query.get('pageSize'), 10) || 10))
        const page = Math.max(1, parseInt(query.get('page'), 10) || 1)
        const start = (page - 1) * pageSize
        const pageItems = items.slice(start, start + pageSize)
        sendJson(res, 200, { items: pageItems, total: total, hasMore: start + pageItems.length < total }, headOnly)
        return
      }

      // ---------- 发布商品 ----------
      if (pathname === '/api/goods' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const record = buildGoodsRecord(body, ctx.user)
        store.state.goods.unshift(record)
        store.save()
        sendJson(res, 201, { goods: record })
        return
      }

      // ---------- 批量发布教材 ----------
      if (pathname === '/api/goods/batch' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const drafts = asArray(body.drafts)
        const onSale = store.state.goods.filter(function (g) {
          return g.sellerId === ctx.user.id && g.status === GOODS_STATUS.ON_SALE
        })
        const created = []
        const skipped = []
        drafts.forEach(function (draft) {
          const duplicate = onSale.find(function (g) { return sameTextbook(g, draft) })
          if (duplicate) {
            skipped.push(Object.assign({}, draft, { duplicateOf: duplicate.id }))
            return
          }
          const record = buildGoodsRecord(draft, ctx.user)
          store.state.goods.unshift(record)
          onSale.push(record)
          created.push(record)
        })
        if (created.length) store.save()
        sendJson(res, 200, { created: created, skipped: skipped })
        return
      }

      // ---------- 单件商品：查询 / 更新状态 / 删除 ----------
      const goodsMatch = /^\/api\/goods\/([^/]+)$/.exec(pathname)
      if (goodsMatch) {
        const id = decodeURIComponent(goodsMatch[1])
        if (method === 'GET' || headOnly) {
          const found = store.state.goods.find(function (g) { return g.id === id }) || null
          if (!found) { sendJson(res, 404, { error: '商品不存在' }, headOnly); return }
          sendJson(res, 200, { goods: found }, headOnly)
          return
        }
        if (method === 'PATCH') {
          const ctx = requireAuth(req, res)
          if (!ctx) return
          const body = await readJsonBody(req)
          const index = store.state.goods.findIndex(function (g) { return g.id === id })
          if (index === -1) { sendJson(res, 404, { error: '商品不存在' }); return }
          const target = store.state.goods[index]
          const isAdmin = ctx.user.role === 'admin' || ctx.user.isAdmin === true
          if (target.sellerId !== ctx.user.id && !isAdmin) {
            sendJson(res, 403, { error: '只能操作自己发布的商品' })
            return
          }
          const status = body.status
          if (status !== GOODS_STATUS.ON_SALE && status !== GOODS_STATUS.SOLD) {
            sendJson(res, 400, { error: '不支持的商品状态' })
            return
          }
          store.state.goods[index] = Object.assign({}, target, { status: status })
          store.save()
          sendJson(res, 200, { goods: store.state.goods[index] })
          return
        }
        if (method === 'DELETE') {
          const ctx = requireAuth(req, res)
          if (!ctx) return
          const index = store.state.goods.findIndex(function (g) { return g.id === id })
          if (index === -1) { sendJson(res, 404, { error: '商品不存在' }); return }
          const target = store.state.goods[index]
          const isAdmin = ctx.user.role === 'admin' || ctx.user.isAdmin === true
          if (target.sellerId !== ctx.user.id && !isAdmin) {
            sendJson(res, 403, { error: '只能删除自己发布的商品' })
            return
          }
          store.state.goods.splice(index, 1)
          Object.keys(store.state.favorites).forEach(function (uid) {
            store.state.favorites[uid] = asArray(store.state.favorites[uid]).filter(function (entry) {
              return entry.goodsId !== id
            })
          })
          store.save()
          sendJson(res, 200, { deleted: true })
          return
        }
      }

      // ---------- 收藏 ----------
      if (pathname === '/api/favorites' && (method === 'GET' || headOnly)) {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const byId = {}
        store.state.goods.forEach(function (g) { byId[g.id] = g })
        const list = asArray(store.state.favorites[ctx.user.id])
          .slice()
          .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
          .map(function (entry) { return byId[entry.goodsId] || null })
          .filter(Boolean)
        sendJson(res, 200, { items: list }, headOnly)
        return
      }

      if (pathname === '/api/favorites/toggle' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const goodsId = String(body.goodsId || '').trim()
        if (!goodsId) { sendJson(res, 400, { error: '缺少商品 ID' }); return }
        const list = asArray(store.state.favorites[ctx.user.id]).slice()
        const idx = list.findIndex(function (entry) { return entry.goodsId === goodsId })
        let favorited
        if (idx >= 0) {
          list.splice(idx, 1)
          favorited = false
        } else {
          list.unshift({ goodsId: goodsId, createdAt: Date.now() })
          favorited = true
        }
        store.state.favorites[ctx.user.id] = list
        store.save()
        sendJson(res, 200, { favorited: favorited })
        return
      }

      const favMatch = /^\/api\/favorites\/([^/]+)$/.exec(pathname)
      if (favMatch && (method === 'GET' || headOnly)) {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const goodsId = decodeURIComponent(favMatch[1])
        const favorited = asArray(store.state.favorites[ctx.user.id]).some(function (entry) {
          return entry.goodsId === goodsId
        })
        sendJson(res, 200, { favorited: favorited }, headOnly)
        return
      }

      // ---------- 搜索历史 ----------
      if (pathname === '/api/search-history') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        if (method === 'GET' || headOnly) {
          const list = asArray(store.state.history[ctx.user.id]).filter(function (s) {
            return typeof s === 'string' && s
          })
          sendJson(res, 200, { items: list }, headOnly)
          return
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const value = String(body.keyword || '').trim()
          const current = asArray(store.state.history[ctx.user.id]).filter(function (s) {
            return typeof s === 'string' && s && s !== value
          })
          const next = value ? [value].concat(current).slice(0, MAX_SEARCH_HISTORY) : current
          store.state.history[ctx.user.id] = next
          store.save()
          sendJson(res, 200, { items: next })
          return
        }
        if (method === 'DELETE') {
          store.state.history[ctx.user.id] = []
          store.save()
          sendJson(res, 200, { items: [] })
          return
        }
      }

      // ---------- 教材库与联想 ----------
      if (pathname === '/api/textbooks' && (method === 'GET' || headOnly)) {
        const major = query.get('major') || ''
        const grade = query.get('grade') || ''
        const items = allTextbooks().filter(function (book) { return matchesMajorGrade(book, major, grade) })
        sendJson(res, 200, { items: items }, headOnly)
        return
      }

      const isbnMatch = /^\/api\/textbooks\/isbn\/([^/]+)$/.exec(pathname)
      if (isbnMatch && (method === 'GET' || headOnly)) {
        const normalized = normalizeIsbn(decodeURIComponent(isbnMatch[1]))
        const textbook = normalized
          ? (allTextbooks().find(function (b) { return b.isbn13 === normalized }) || null)
          : null
        sendJson(res, 200, { textbook: textbook }, headOnly)
        return
      }

      if (pathname === '/api/textbooks/custom' && method === 'POST') {
        const ctx = requireAuth(req, res)
        if (!ctx) return
        const body = await readJsonBody(req)
        const title = String(body.title || '').trim()
        if (!title) { sendJson(res, 400, { error: '书名不能为空' }); return }
        const isbn13 = normalizeIsbn(body.isbn13)
        const book = {
          id: 'custom_' + (isbn13 || Date.now().toString(36)),
          isbn13: isbn13,
          title: title,
          edition: String(body.edition || '').trim() || '未注明版次',
          publisher: String(body.publisher || '').trim() || '未注明出版社',
          category: '教材资料',
          courses: [title],
          majors: [],
          grades: [],
          referencePrice: roundPrice(body.referencePrice) || 0,
          priceSource: 'mock',
          aliases: [],
          pinyinInitials: [searchUtil.getInitials(title)],
          cover: DEFAULT_BOOK_COVER
        }
        store.state.customBooks = asArray(store.state.customBooks).filter(function (entry) {
          return !isbn13 || entry.isbn13 !== isbn13
        })
        store.state.customBooks.push(book)
        store.save()
        sendJson(res, 201, { textbook: book })
        return
      }

      if (pathname === '/api/suggest' && (method === 'GET' || headOnly)) {
        const keyword = query.get('keyword') || ''
        if (!searchUtil.normalizeInput(keyword)) {
          sendJson(res, 200, { textbooks: [], goods: [] }, headOnly)
          return
        }
        const textbooks = searchUtil.searchTextbooks(allTextbooks(), keyword)
          .slice(0, SUGGEST_LIMIT)
          .map(function (entry) { return entry.textbook })
        const onSale = store.state.goods.filter(function (g) { return g.status === GOODS_STATUS.ON_SALE })
        const goods = searchUtil.searchGoods(onSale, keyword)
          .slice(0, SUGGEST_LIMIT)
          .map(function (entry) { return entry.goods })
        sendJson(res, 200, { textbooks: textbooks, goods: goods }, headOnly)
        return
      }

      // ---------- 开发/演示重置 ----------
      if (pathname === '/api/dev/reset' && method === 'POST') {
        if (!allowDevReset) {
          sendJson(res, 403, { error: '已禁用演示数据重置' })
          return
        }
        store.reset()
        sendJson(res, 200, { ok: true })
        return
      }

      sendJson(res, 404, { error: '接口不存在' }, headOnly)
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500
      sendJson(res, status, { error: err && err.message ? err.message : '服务端异常' }, headOnly)
    }
  }

  return {
    handle: handle,
    store: store,
    reset: store.reset
  }
}

module.exports = {
  ADMIN_SAMPLE_ISBNS,
  createApiApp
}
