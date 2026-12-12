'use strict'
// JSON 文件持久化存储层（零外部依赖，支持原子写盘与内存测试模式）。

const fs = require('fs')
const path = require('path')
const { CURRENT_USER_ID } = require('../data/constants.js')
const { MOCK_GOODS, MOCK_USER, MOCK_ADMIN_USER, MOCK_FAVORITES } = require('../data/mockData.js')
const { hashPassword } = require('./auth.js')

const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'db.json')

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function buildSeedState() {
  const now = Date.now()
  const normalUser = Object.assign(clone(MOCK_USER), {
    passwordHash: hashPassword('123456'),
    createdAt: now - 48 * 3600 * 1000
  })
  const adminUser = Object.assign(clone(MOCK_ADMIN_USER), {
    passwordHash: hashPassword('admin123'),
    createdAt: now - 72 * 3600 * 1000
  })
  const favorites = {}
  favorites[CURRENT_USER_ID] = MOCK_FAVORITES.map(function (goodsId, idx) {
    return { goodsId: goodsId, createdAt: now - idx * 1000 }
  })
  return {
    version: 2,
    users: [normalUser, adminUser],
    sessions: {},
    verifyCodes: {},
    goods: clone(MOCK_GOODS),
    favorites: favorites,
    history: {},
    customBooks: []
  }
}

function createStore(options) {
  const opts = options || {}
  const memoryOnly = !!opts.memoryOnly
  const dbPath = opts.dbPath || DEFAULT_DB_PATH
  let state = null

  function save() {
    if (memoryOnly) return
    const dir = path.dirname(dbPath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = dbPath + '.' + process.pid + '.' + Date.now() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    fs.renameSync(tmp, dbPath)
  }

  function load() {
    if (!memoryOnly && fs.existsSync(dbPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.users) && Array.isArray(parsed.goods)) {
          state = Object.assign({
            version: 2,
            users: [],
            sessions: {},
            verifyCodes: {},
            goods: [],
            favorites: {},
            history: {},
            customBooks: []
          }, parsed)
          return state
        }
      } catch (err) {
        console.warn('[server] 读取持久化文件失败，将重新初始化：' + err.message)
      }
    }
    state = buildSeedState()
    save()
    return state
  }

  function reset() {
    state = buildSeedState()
    save()
    return state
  }

  load()

  return {
    get state() { return state },
    dbPath: memoryOnly ? ':memory:' : dbPath,
    save: save,
    reset: reset
  }
}

module.exports = {
  DEFAULT_DB_PATH,
  createStore
}
