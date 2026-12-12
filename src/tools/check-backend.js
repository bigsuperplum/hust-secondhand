'use strict'
// 后端 API 自动化自测：node tools/check-backend.js
// 验证零依赖 Node.js HTTP 后端的用户注册/登录/登出/微信登录、资料权限隔离、
// 校园邮箱后端验证与频控、管理员专属模拟扫码权限、片区校验、商品 CRUD 与 JSON 持久化。

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { createApiServer } = require('../server/index.js')
const { DISTRICTS, PICKUP_NOTES } = require('../data/constants.js')

let failed = 0
function check(name, cond, detail) {
  if (cond) {
    console.log('  ok   ' + name)
  } else {
    failed++
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''))
  }
}

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', function () { resolve(server.address().port) })
  })
}

function close(server) {
  return new Promise(function (resolve) { server.close(resolve) })
}

function api(port, method, endpoint, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    const headers = Object.assign({}, opts.headers || {})
    let body = ''
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body)
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(body)
    }
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token
    const req = http.request({
      host: '127.0.0.1',
      port: port,
      path: endpoint,
      method: method,
      headers: headers
    }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const raw = Buffer.concat(chunks).toString('utf8')
        let data = raw
        try { data = JSON.parse(raw) } catch (e) { /* keep text */ }
        resolve({ status: res.statusCode, data: data, headers: res.headers })
      })
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hust-backend-test-'))
  const dbPath = path.join(tmpDir, 'db.json')
  let srv1 = createApiServer({ dbPath: dbPath, debugMode: true, allowDevReset: true, silentLog: true })
  let port = await listen(srv1.server)

  try {
    console.log('[健康检查与初始数据]')
    const health = await api(port, 'GET', '/api/health')
    check('健康检查返回 200', health.status === 200 && health.data.ok === true && health.data.mode === 'server')
    const allGoods = await api(port, 'GET', '/api/goods?status=all&pageSize=200')
    const validDistricts = DISTRICTS.filter(function (d) { return d !== '全部' })
    check('片区常量精确为 紫菘/韵苑/西区/东区/南区',
      JSON.stringify(validDistricts) === JSON.stringify(['紫菘', '韵苑', '西区', '东区', '南区']), validDistricts)
    check('所有初始商品均属于合法的 5 个片区',
      allGoods.status === 200 && allGoods.data.items.every(function (g) { return validDistricts.indexOf(g.district) >= 0 }))
    check('5 个片区各自都有初始在售商品', validDistricts.every(function (d) {
      return allGoods.data.items.some(function (g) { return g.district === d && g.status === 'on_sale' })
    }))

    console.log('[用户注册 / 登录 / 登出 / 微信登录]')
    const badReg = await api(port, 'POST', '/api/auth/register', { body: { username: 'ab', password: '123' } })
    check('短用户名注册被拒绝', badReg.status === 400)
    const reg = await api(port, 'POST', '/api/auth/register', {
      body: { username: 'student_a', password: 'secret123', nickname: '华科新生', major: '软件', grade: '大一' }
    })
    check('注册成功并返回 Token（默认非管理员）',
      reg.status === 201 && !!reg.data.token && reg.data.user.username === 'student_a' &&
      reg.data.user.isAdmin === false && reg.data.user.role === 'user' && reg.data.user.passwordHash === undefined)
    const dupReg = await api(port, 'POST', '/api/auth/register', {
      body: { username: 'STUDENT_A', password: 'secret123' }
    })
    check('重复用户名注册返回 409', dupReg.status === 409)

    const badLogin = await api(port, 'POST', '/api/auth/login', { body: { username: 'student_a', password: 'wrong' } })
    check('密码错误返回 401', badLogin.status === 401)
    const loginA = await api(port, 'POST', '/api/auth/login', { body: { username: 'student_a', password: 'secret123' } })
    check('账号密码登录成功', loginA.status === 200 && !!loginA.data.token && loginA.data.user.nickname === '华科新生')
    const tokenA = loginA.data.token

    const meA = await api(port, 'GET', '/api/auth/me', { token: tokenA })
    check('携带 Token 获取当前用户', meA.status === 200 && meA.data.user.username === 'student_a')
    const noAuth = await api(port, 'GET', '/api/auth/me')
    check('未携带 Token 访问 /api/auth/me 返回 401', noAuth.status === 401)

    const wxLogin = await api(port, 'POST', '/api/auth/wx-login', { body: { code: 'preview_wx_code' } })
    check('微信 wx.login 联调登录成功', wxLogin.status === 200 && !!wxLogin.data.token && wxLogin.data.user.isAdmin === false)

    console.log('[资料更新与防越权]')
    const patchOk = await api(port, 'PATCH', '/api/users/me', {
      token: tokenA,
      body: { wechat: 'hust_stu_a', qq: '98765432', role: 'admin', isAdmin: true, isVerified: true }
    })
    check('允许修改微信号/QQ 且自动忽略 role/isAdmin/isVerified 越权字段',
      patchOk.status === 200 &&
      patchOk.data.user.wechat === 'hust_stu_a' &&
      patchOk.data.user.qq === '98765432' &&
      patchOk.data.user.role === 'user' &&
      patchOk.data.user.isAdmin === false &&
      patchOk.data.user.isVerified === false, patchOk.data)
    const patchBadWx = await api(port, 'PATCH', '/api/users/me', { token: tokenA, body: { wechat: '123456' } })
    check('非法微信号格式被后端拒绝', patchBadWx.status === 400)

    console.log('[管理员角色与模拟扫码鉴权]')
    const unauthSamples = await api(port, 'GET', '/api/admin/sample-isbns')
    check('未登录访问模拟扫码样例返回 401', unauthSamples.status === 401)
    const userSamples = await api(port, 'GET', '/api/admin/sample-isbns', { token: tokenA })
    check('普通用户访问模拟扫码样例返回 403', userSamples.status === 403)
    const adminLogin = await api(port, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'admin123' } })
    check('管理员账号登录成功且下发 isAdmin=true',
      adminLogin.status === 200 && adminLogin.data.user.isAdmin === true && adminLogin.data.user.role === 'admin')
    const adminToken = adminLogin.data.token
    const adminSamples = await api(port, 'GET', '/api/admin/sample-isbns', { token: adminToken })
    check('管理员获取模拟扫码样例返回 200 且含 4 条样例',
      adminSamples.status === 200 && Array.isArray(adminSamples.data.samples) && adminSamples.data.samples.length === 4)

    console.log('[校园邮箱后端认证]')
    const badEmail = await api(port, 'POST', '/api/verify/send-code', { token: tokenA, body: { email: 'user@gmail.com' } })
    check('非 @hust.edu.cn 邮箱被拒绝', badEmail.status === 400)
    const sent = await api(port, 'POST', '/api/verify/send-code', { token: tokenA, body: { email: 'stu_a@hust.edu.cn' } })
    check('生成 6 位调试验证码', sent.status === 200 && /^\d{6}$/.test(sent.data.devCode))
    const tooFast = await api(port, 'POST', '/api/verify/send-code', { token: tokenA, body: { email: 'stu_a@hust.edu.cn' } })
    check('同邮箱 60 秒内重发被限流 429', tooFast.status === 429)
    const wrongCode = await api(port, 'POST', '/api/verify/confirm', { token: tokenA, body: { email: 'stu_a@hust.edu.cn', code: '000000' } })
    check('错误验证码返回 400', wrongCode.status === 400)
    const changedEmail = await api(port, 'POST', '/api/verify/confirm', { token: tokenA, body: { email: 'other@hust.edu.cn', code: sent.data.devCode } })
    check('修改邮箱后校验返回 EMAIL_CHANGED', changedEmail.status === 400 && changedEmail.data.code === 'EMAIL_CHANGED')
    const sent2 = await api(port, 'POST', '/api/verify/send-code', { token: tokenA, body: { email: 'stu_a@hust.edu.cn' } })
    const confirmed = await api(port, 'POST', '/api/verify/confirm', { token: tokenA, body: { email: 'stu_a@HUST.EDU.CN', code: sent2.data.devCode } })
    check('正确验证码通过认证且域名大小写不敏感',
      confirmed.status === 200 && confirmed.data.user.isVerified === true && confirmed.data.user.campusEmail === 'stu_a@hust.edu.cn')

    console.log('[商品发布 / 片区校验 / 归属鉴权 / 收藏与历史隔离]')
    const oldDistrict = await api(port, 'POST', '/api/goods', {
      token: tokenA,
      body: { title: '旧片区商品', price: 10, category: '教材资料', district: '沁苑' }
    })
    check('已移除的片区“沁苑”发布被拒绝', oldDistrict.status === 400)
    const oldDistrict2 = await api(port, 'POST', '/api/goods', {
      token: tokenA,
      body: { title: '旧片区商品2', price: 10, category: '教材资料', district: '东九/西十二' }
    })
    check('已移除的片区“东九/西十二”发布被拒绝', oldDistrict2.status === 400)

    const pub = await api(port, 'POST', '/api/goods', {
      token: tokenA,
      body: {
        title: '东区高数笔记',
        price: 12.5,
        condition: '九成新',
        category: '教材资料',
        district: '东区',
        pickupNotes: ['可送宿舍楼下', '教学楼顺路', '图书馆自提', '支持校内快递', '仅限当面交易'],
        images: ['/images/goods/box.png']
      }
    })
    check('配送标签常量精确为 4 项',
      JSON.stringify(PICKUP_NOTES) === JSON.stringify(['可送宿舍楼下', '教学楼顺路', '食堂门口当面', '仅限当面交易']), PICKUP_NOTES)
    check('合法片区“东区”发布成功且自动绑定当前认证卖家',
      pub.status === 201 && pub.data.goods.district === '东区' && pub.data.goods.sellerId === loginA.data.user.id && pub.data.goods.isVerified === true)
    check('多选配送标签保存合法项并过滤已移除标签',
      JSON.stringify(pub.data.goods.pickupNotes) === JSON.stringify(['可送宿舍楼下', '教学楼顺路', '仅限当面交易']), pub.data.goods.pickupNotes)
    const goodsId = pub.data.goods.id

    const loginXiaolin = await api(port, 'POST', '/api/auth/login', { body: { username: 'xiaolin', password: '123456' } })
    const tokenXiaolin = loginXiaolin.data.token
    const stealEdit = await api(port, 'PATCH', '/api/goods/' + goodsId, { token: tokenXiaolin, body: { status: 'sold' } })
    check('他人修改我的商品状态返回 403', stealEdit.status === 403)
    const stealDel = await api(port, 'DELETE', '/api/goods/' + goodsId, { token: tokenXiaolin })
    check('他人删除我的商品返回 403', stealDel.status === 403)

    await api(port, 'POST', '/api/favorites/toggle', { token: tokenA, body: { goodsId: 'g_phone_u_2' } })
    await api(port, 'POST', '/api/search-history', { token: tokenA, body: { keyword: '东区笔记' } })
    const favA = await api(port, 'GET', '/api/favorites', { token: tokenA })
    const histXiaolin = await api(port, 'GET', '/api/search-history', { token: tokenXiaolin })
    check('收藏与搜索历史按账号隔离',
      favA.data.items.length === 1 && favA.data.items[0].id === 'g_phone_u_2' && histXiaolin.data.items.indexOf('东区笔记') === -1)

    const logoutRes = await api(port, 'POST', '/api/auth/logout', { token: tokenXiaolin })
    const afterLogout = await api(port, 'GET', '/api/auth/me', { token: tokenXiaolin })
    check('退出登录后原 Token 立即失效', logoutRes.status === 200 && afterLogout.status === 401)

    console.log('[JSON 文件持久化（重启服务端）]')
    await close(srv1.server)
    srv1 = null
    const srv2 = createApiServer({ dbPath: dbPath, debugMode: true, allowDevReset: true, silentLog: true })
    port = await listen(srv2.server)
    try {
      const meAfterRestart = await api(port, 'GET', '/api/auth/me', { token: tokenA })
      const goodsAfterRestart = await api(port, 'GET', '/api/goods/' + goodsId)
      check('重启服务端后用户认证态、会话与发布的商品完整保留',
        meAfterRestart.status === 200 && meAfterRestart.data.user.isVerified === true &&
        goodsAfterRestart.status === 200 && goodsAfterRestart.data.goods.title === '东区高数笔记')
    } finally {
      await close(srv2.server)
    }
  } finally {
    if (srv1) await close(srv1.server)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  console.log('\n' + (failed ? failed + ' 项未通过' : '全部通过'))
  process.exit(failed ? 1 : 0)
}

main().catch(function (err) {
  console.error('后端自测异常', err)
  process.exit(2)
})
