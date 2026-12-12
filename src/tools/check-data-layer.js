// 数据层自测（本地降级模式）：node tools/check-data-layer.js
// 在 Node 里直接跑 services/dataService.js 和 utils/searchUtil.js（没有 wx 时自动退回到内存存储），
// 覆盖演示数据、搜索、ISBN、批量发布、片区/分类/排序、用户与管理员鉴权、校园认证、持久化与展示工具。

const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ds = require('../services/dataService.js')
const { DISTRICTS, PICKUP_NOTES } = require('../data/constants.js')
const { MOCK_GOODS } = require('../data/mockData.js')
const isbn = require('../utils/isbn.js')
const gv = require('../utils/goodsView.js')
const fmt = require('../utils/format.js')
const err = require('../utils/error.js')

let failed = 0
function check(name, cond, detail) {
  if (cond) {
    console.log('  ok   ' + name)
  } else {
    failed++
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + detail : ''))
  }
}
const titles = function (list) { return list.map(function (goods) { return goods.title }) }
const has = function (list, word) { return list.some(function (t) { return t.indexOf(word) >= 0 }) }

async function main() {
  await ds.init()

  console.log('[演示数据与片区]')
  const allowedDistricts = DISTRICTS.filter(function (d) { return d !== '全部' })
  check('片区选项为 紫菘/韵苑/西区/东区/南区',
    JSON.stringify(DISTRICTS) === JSON.stringify(['全部', '紫菘', '韵苑', '西区', '东区', '南区']), DISTRICTS)
  check('配送标签为 4 项（无图书馆自提、无支持校内快递）',
    JSON.stringify(PICKUP_NOTES) === JSON.stringify(['可送宿舍楼下', '教学楼顺路', '食堂门口当面', '仅限当面交易']), PICKUP_NOTES)
  check('所有演示商品配送标签均为合法项', MOCK_GOODS.every(function (g) {
    return (g.pickupNotes || []).every(function (tag) { return PICKUP_NOTES.indexOf(tag) >= 0 })
  }))
  check('商品数量不少于 25', MOCK_GOODS.length >= 25, MOCK_GOODS.length)
  check('所有演示商品均属于 5 个合法片区', MOCK_GOODS.every(function (g) { return allowedDistricts.indexOf(g.district) >= 0 }))
  check('5 个片区都有在售演示商品', allowedDistricts.every(function (d) {
    return MOCK_GOODS.some(function (g) { return g.district === d && g.status === 'on_sale' })
  }))
  const missing = []
  MOCK_GOODS.forEach(function (goods) {
    goods.images.concat([goods.sellerAvatar]).forEach(function (src) {
      const abs = path.join(ROOT, src.replace(/^\//, ''))
      if (!fs.existsSync(abs)) missing.push(goods.id + ' ' + src)
    })
  })
  check('引用的图片全部存在', missing.length === 0, missing.join('; '))
  check('每件商品都有图片', MOCK_GOODS.every(function (goods) { return goods.images.length > 0 }))
  const ids = MOCK_GOODS.map(function (goods) { return goods.id })
  check('商品 ID 不重复', ids.length === new Set(ids).size)
  check('书名不重复拼接版次', titles(MOCK_GOODS).indexOf('物理学（第六版·上册） 第六版') === -1)
  check('初始收藏都能查到商品', (await ds.listFavorites()).length === 2)

  console.log('[验收 1] 搜索 dw / gs')
  const dw = titles((await ds.listGoods({ keyword: 'dw' })).items)
  const gs = titles((await ds.listGoods({ keyword: 'gs' })).items)
  console.log('     dw -> ' + dw.join(' | '))
  console.log('     gs -> ' + gs.join(' | '))
  check('dw 第一条是大学物理上册', dw[0] && dw[0].indexOf('物理学') === 0 && dw[0].indexOf('上册') > 0, dw[0])
  check('dw 依次是上册、下册、实验', dw.length === 3 && dw[1].indexOf('下册') > 0 && dw[2].indexOf('实验') > 0, dw.join('|'))
  check('gs 第一条是高等数学上册', gs[0] && gs[0].indexOf('高等数学') === 0 && gs[0].indexOf('上册') > 0, gs[0])
  check('gs 上册排在下册之前', gs.length === 2 && gs[1].indexOf('下册') > 0, gs.join('|'))
  check('gs 不混入线代、概率论', gs.every(function (t) { return t.indexOf('高等数学') === 0 }))
  check('xd -> 线性代数', titles((await ds.listGoods({ keyword: 'xd' })).items)[0].indexOf('线性代数') === 0)
  check('jw -> 计算机网络', titles((await ds.listGoods({ keyword: 'jw' })).items)[0].indexOf('计算机网络') === 0)
  check('大物（中文俗称）', has(titles((await ds.listGoods({ keyword: '大物' })).items), '物理学'))
  check('csapp -> 深入理解计算机系统', titles((await ds.listGoods({ keyword: 'csapp' })).items)[0].indexOf('深入理解') === 0)
  check('手机 -> 二手手机', titles((await ds.listGoods({ keyword: '手机' })).items)[0].indexOf('二手手机') === 0)
  check('自行车 -> 自行车', titles((await ds.listGoods({ keyword: '自行车' })).items)[0] === '自行车')
  const multi = titles((await ds.listGoods({ keyword: '高数 上册' })).items)
  check('多词检索要求全部命中', multi.length === 1 && multi[0].indexOf('上册') > 0, multi.join('|'))
  check('无关词无结果', (await ds.listGoods({ keyword: 'zzzzqqq' })).total === 0)
  check('已出商品不进搜索结果', (await ds.listGoods({ keyword: '小风扇' })).total === 0)
  const exact = (await ds.listGoods({ keyword: '电路' })).items[0]
  check('标题命中的排在同义词命中之前', exact.title.indexOf('电路') === 0)

  console.log('[验收 2] ISBN')
  check('带横杠的 ISBN', isbn.normalizeIsbn('978-7-04-039663-8') === '9787040396638')
  check('ISBN-10 转 ISBN-13', isbn.normalizeIsbn('7-04-039663-7') === '9787040396638', isbn.normalizeIsbn('7-04-039663-7'))
  check('非 ISBN 的商品条码被拒绝', isbn.normalizeIsbn('6921168509256') === '')
  check('校验位错误被拒绝', isbn.normalizeIsbn('9787040396630') === '')
  check('样例“未收录”条码本身合法', isbn.normalizeIsbn('9787302726746') === '9787302726746')
  const hit = await ds.findTextbookByIsbn('978-7-04-039663-8')
  check('扫码命中高等数学', hit && hit.id === 'gs_sx', hit && hit.id)
  check('未收录的 ISBN 返回 null', (await ds.findTextbookByIsbn('9787302726746')) === null)
  const custom = await ds.addCustomTextbook({ isbn13: '9787302726746', title: '软件工程导论', publisher: '清华大学出版社', referencePrice: 59.9 })
  check('自建教材写入本地词典', !!custom.id && custom.priceSource === 'mock')
  check('自建教材可按 ISBN 查到', (await ds.findTextbookByIsbn('9787302726746')).title === '软件工程导论')
  check('自建教材可被联想', (await ds.suggest('软件工程')).textbooks.length === 1)
  check('空 ISBN 返回 null', (await ds.findTextbookByIsbn('')) === null)

  console.log('[验收 3] 批量发布与教材词典')
  const before = (await ds.listGoods({ status: 'all', pageSize: 500 })).total
  const batch = await ds.publishBatch([
    { title: '高等数学（上册） 第七版', price: 9.9, condition: '九成新', category: '教材资料', district: '韵苑', images: ['/images/goods/book-gaoshu-shang.png'], courseTags: ['高等数学'], isbn13: '9787040396638', textbookId: 'gs_sx' },
    { title: '线性代数 第六版', price: 7, condition: '全新', category: '教材资料', district: '韵苑', images: ['/images/goods/book-xiandai.png'], courseTags: ['线性代数'], isbn13: '9787040396614', textbookId: 'xd' },
    { title: '线性代数 第六版', price: 6, condition: '全新', category: '教材资料', district: '韵苑', images: ['/images/goods/book-xiandai.png'], courseTags: ['线性代数'], isbn13: '9787040396614', textbookId: 'xd' },
    { title: 'C程序设计 第五版', price: 10, condition: '九成新', category: '教材资料', district: '韵苑', images: ['/images/goods/book-cyuyan.png'], courseTags: ['C语言程序设计'], isbn13: '9787302481447', textbookId: 'cyy' }
  ])
  check('新建 2 件（高数、C语言）', batch.created.length === 2, batch.created.map(function (g) { return g.textbookId }).join(','))
  check('跳过 2 件（线代已在售 + 同批重复）', batch.skipped.length === 2, batch.skipped.length)
  check('被跳过的草稿带 duplicateOf', batch.skipped.every(function (d) { return !!d.duplicateOf }))
  const after = (await ds.listGoods({ status: 'all', pageSize: 500 })).total
  check('总数只增加 2', after === before + 2, before + ' -> ' + after)
  const mine = await ds.listGoods({ sellerId: 'u_me', status: 'on_sale', pageSize: 500 })
  const mineBooks = mine.items.filter(function (g) { return !!g.textbookId }).map(function (g) { return g.textbookId })
  check('我的在售教材没有重复', mineBooks.length === new Set(mineBooks).size, mineBooks.join(','))
  const newest = (await ds.listGoods({ pageSize: 1 })).items[0]
  check('新商品立刻出现在广场', newest.textbookId === 'cyy' && newest.price === 10, newest.title)
  const again = await ds.publishBatch([{ title: '线性代数 第六版', price: 5, condition: '全新', category: '教材资料', district: '韵苑', images: [], courseTags: [], isbn13: '9787040396614', textbookId: 'xd' }])
  check('重复发布同一本被跳过', again.created.length === 0 && again.skipped.length === 1)
  let threw = ''
  try { await ds.publishGoods({ title: '', price: 1, district: '东区' }) } catch (e) { threw = e.message }
  check('空标题被拒绝', threw.indexOf('标题') >= 0, threw)
  threw = ''
  try { await ds.publishGoods({ title: 'x', price: 0, district: '东区' }) } catch (e) { threw = e.message }
  check('零价格被拒绝', threw.indexOf('价格') >= 0, threw)
  threw = ''
  try { await ds.publishGoods({ title: 'x', price: 5, district: '沁苑' }) } catch (e) { threw = e.message }
  check('旧片区“沁苑”被拒绝', threw.indexOf('片区') >= 0, threw)

  const books = await ds.listTextbooks({ major: '工科通用', grade: '大一' })
  check('批量发教材词典按专业年级过滤', books.length >= 8 && books.every(function (b) {
    return b.majors.indexOf('工科通用') >= 0 && b.grades.indexOf('大一') >= 0
  }), books.length)
  check('教材列表不带条件时返回全部（字典 27 + 自建 1）', (await ds.listTextbooks()).length === 28)

  console.log('[验收 4] 片区 + 分类 + 排序')
  const combo = await ds.listGoods({ district: '韵苑', category: '教材资料', sort: 'price_asc', pageSize: 500 })
  const prices = combo.items.map(function (goods) { return goods.price })
  check('片区和分类同时生效', combo.items.length >= 3 && combo.items.every(function (goods) {
    return goods.district === '韵苑' && goods.category === '教材资料'
  }), combo.items.length)
  check('价格升序', prices.every(function (p, i) { return i === 0 || prices[i - 1] <= p }), prices.join(','))
  const desc = (await ds.listGoods({ sort: 'price_desc', pageSize: 500 })).items.map(function (goods) { return goods.price })
  check('价格降序', desc.every(function (p, i) { return i === 0 || desc[i - 1] >= p }))
  const times = (await ds.listGoods({ sort: 'newest', pageSize: 500 })).items.map(function (goods) { return goods.createdAt })
  check('最新发布在前', times.every(function (t, i) { return i === 0 || times[i - 1] >= t }))
  const p1 = await ds.listGoods({ page: 1, pageSize: 10 })
  const p2 = await ds.listGoods({ page: 2, pageSize: 10 })
  check('分页', p1.items.length === 10 && p2.items.length === 10 && p1.hasMore && p1.total === p2.total && p1.items[0].id !== p2.items[0].id)
  const lastPage = Math.ceil(p1.total / 10)
  const last = await ds.listGoods({ page: lastPage, pageSize: 10 })
  check('最后一页 hasMore 为 false', last.items.length > 0 && last.items.length <= 10 && !last.hasMore && (lastPage - 1) * 10 + last.items.length === p1.total, last.items.length)
  const beyond = await ds.listGoods({ page: lastPage + 1, pageSize: 10 })
  check('超出范围的页返回空列表', beyond.items.length === 0 && !beyond.hasMore && beyond.total === p1.total)
  check('片区“全部”等于不筛选', (await ds.listGoods({ district: '全部', pageSize: 500 })).total === (await ds.listGoods({ pageSize: 500 })).total)

  console.log('[验收 5] 用户鉴权、管理员权限与持久化')
  const initialUser = await ds.getUser()
  check('默认用户为普通用户（非管理员）', initialUser.username === 'xiaolin' && initialUser.isAdmin === false)
  threw = ''
  try { await ds.getAdminSampleIsbns() } catch (e) { threw = e.message }
  check('普通用户调用模拟扫码样例被拒绝', threw.indexOf('管理员') >= 0, threw)

  const g = await ds.publishGoods({
    title: '测试持久化', description: 'd', price: 3.5, condition: '全新', category: '生活日用', district: '南区',
    pickupNotes: ['可送宿舍楼下', '食堂门口当面', '仅限当面交易'], images: ['/images/goods/box.png'], courseTags: [], isbn13: '', textbookId: ''
  })
  check('发布时快照卖家联系方式与多选配送标签',
    g.sellerContact.wechat === 'hust_xiaolin' && g.sellerId === 'u_me' && g.status === 'on_sale' && g.district === '南区' &&
    JSON.stringify(g.pickupNotes) === JSON.stringify(['可送宿舍楼下', '食堂门口当面', '仅限当面交易']))
  check('价格保留两位小数', g.price === 3.5)
  check('收藏', (await ds.toggleFavorite(g.id)) === true && (await ds.isFavorite(g.id)) === true)
  check('取消收藏', (await ds.toggleFavorite(g.id)) === false && (await ds.isFavorite(g.id)) === false)
  await ds.toggleFavorite(g.id)
  let hist = await ds.addSearchHistory('dw')
  hist = await ds.addSearchHistory('gs')
  hist = await ds.addSearchHistory('dw')
  check('历史去重，最近的在前', hist.join(',') === 'dw,gs', hist.join(','))
  for (let i = 0; i < 15; i++) await ds.addSearchHistory('k' + i)
  check('历史最多保留 10 条', (await ds.getSearchHistory()).length === 10)
  check('空关键词不记入历史', (await ds.addSearchHistory('   ')).length === 10)
  await ds.clearSearchHistory()
  check('清空历史', (await ds.getSearchHistory()).length === 0)
  const sold = await ds.updateGoods(g.id, { status: 'sold' })
  check('标记已出', !!sold && sold.status === 'sold')
  check('已出商品不在广场', !(await ds.listGoods({ pageSize: 500 })).items.some(function (x) { return x.id === g.id }))
  check('已出商品在“我的已出”里', (await ds.listGoods({ sellerId: 'u_me', status: 'sold', pageSize: 500 })).items.some(function (x) { return x.id === g.id }))
  check('已出商品仍可被收藏', (await ds.isFavorite(g.id)) === true)
  threw = ''
  try { await ds.updateGoods(g.id, { status: 'deleted' }) } catch (e) { threw = e.message }
  check('非法状态被拒绝', threw.indexOf('状态') >= 0, threw)

  const updated = await ds.updateUser({ wechat: 'new_wx', role: 'admin', isAdmin: true, isVerified: true })
  check('用户资料更新合并保存且忽略越权字段',
    updated.wechat === 'new_wx' && updated.nickname === '小林同学' && updated.isAdmin === false && updated.isVerified === false)
  const codeRes = await ds.sendVerifyCode('a@hust.edu.cn')
  const verifiedUser = await ds.confirmVerifyCode('a@hust.edu.cn', codeRes.devCode)
  check('校园认证流程通过并保存邮箱', verifiedUser.isVerified === true && verifiedUser.campusEmail === 'a@hust.edu.cn')

  const adminUser = await ds.login('admin', 'admin123')
  check('管理员登录成功', adminUser.isAdmin === true && adminUser.role === 'admin')
  const samples = await ds.getAdminSampleIsbns()
  check('管理员可获取模拟扫码样例', samples.length === 4)
  await ds.switchDemoRole('user')

  check('删除商品', (await ds.deleteGoods(g.id)) === true && (await ds.getGoods(g.id)) === null && (await ds.isFavorite(g.id)) === false)
  check('删除不存在的商品返回 false', (await ds.deleteGoods('nope')) === false)
  check('更新不存在的商品返回 null', (await ds.updateGoods('nope', { status: 'sold' })) === null)
  check('查询不存在的商品返回 null', (await ds.getGoods('nope')) === null)

  console.log('[验收 6] 详情页数据与联想')
  const phone = await ds.getGoods('g_phone_u_2')
  check('有联系方式的卖家', phone.sellerContact.wechat === 'aze_hust' && phone.isVerified === true)
  const anon = await ds.getGoods('g_kettle_u_7')
  check('联系方式缺失的卖家', anon.sellerContact.wechat === '' && anon.sellerContact.qq === '')
  const fan = await ds.getGoods('g_fan_u_3')
  check('已出商品', fan.status === 'sold')
  const s = await ds.suggest('dw')
  check('联想教材', s.textbooks.length === 3 && s.textbooks[0].title.indexOf('物理学') === 0, s.textbooks.map(function (b) { return b.title }).join('|'))
  check('联想商品不超过 5 条', s.goods.length >= 2 && s.goods.length <= 5)
  check('空输入不联想', (await ds.suggest('  ')).goods.length === 0 && (await ds.suggest('')).textbooks.length === 0)
  check('联想与正式搜索排序一致', s.goods[0].id === (await ds.listGoods({ keyword: 'dw' })).items[0].id)

  console.log('[展示工具]')
  const d = gv.toDetail(phone)
  check('详情视图字段', d.priceText === '899' && d.isbnText === '' && d.hasContact && d.images.length === 2 && d.sellerWechat === 'aze_hust' && !d.sold)
  check('详情视图：已出', gv.toDetail(fan).sold === true)
  check('详情视图：缺图时用默认图', gv.toDetail({ images: [] }).image === gv.FALLBACK_IMAGE)
  const cols = gv.splitColumns([1, 2, 3, 4, 5].map(function (n) { return { id: n } }))
  check('瀑布流分列', cols.left.length === 3 && cols.right.length === 2 && cols.left[0].id === 1 && cols.right[0].id === 2)
  check('价格格式', fmt.formatPrice(15) === '15' && fmt.formatPrice(15.9) === '15.9' && fmt.formatPrice(15.05) === '15.05' && fmt.formatPrice(7.006) === '7.01')
  const now = Date.now()
  check('相对时间', fmt.formatRelativeTime(now - 30000, now) === '刚刚' &&
    fmt.formatRelativeTime(now - 5 * 60000, now) === '5分钟前' &&
    fmt.formatRelativeTime(now - 3 * 3600000, now) === '3小时前' &&
    fmt.formatRelativeTime(now - 30 * 3600000, now) === '昨天' &&
    fmt.formatRelativeTime(now - 3 * 86400000, now) === '3天前')
  check('错误信息', err.toErrorMessage({ errMsg: 'scanCode:fail cancel' }) === 'cancel' &&
    err.toErrorMessage(new Error('x')) === 'x' && err.toErrorMessage(null, 'fb') === 'fb' &&
    err.isCancelError({ errMsg: 'chooseMedia:fail cancel' }))

  console.log('\n' + (failed ? failed + ' 项未通过' : '全部通过'))
  process.exit(failed ? 1 : 0)
}

main().catch(function (e) {
  console.error('脚本异常', e)
  process.exit(2)
})
