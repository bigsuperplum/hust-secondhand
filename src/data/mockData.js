// 演示用的初始数据（所有微信号、QQ 号、账号密码均为虚构演示值）。
// 后端首次启动或本地离线降级时把这里的内容写入持久化存储，之后以持久化数据为准。页面不直接引用本文件。

const TEXTBOOKS = require('./textbookDict.js')
const { CURRENT_USER_ID, ADMIN_USER_ID, GOODS_STATUS } = require('./constants.js')

const HOUR = 60 * 60 * 1000
const NOW = Date.now()

// 卖家。u_7 没有填联系方式，用来演示“联系方式缺失”的情况
const SELLERS = {
  u_me: { name: '小林同学', avatar: '/images/avatars/avatar-1.png', wechat: 'hust_xiaolin', qq: '20481024', verified: false },
  u_2: { name: '阿泽', avatar: '/images/avatars/avatar-2.png', wechat: 'aze_hust', qq: '315802471', verified: true },
  u_3: { name: '图书馆常客', avatar: '/images/avatars/avatar-3.png', wechat: 'lib_owl', qq: '', verified: true },
  u_4: { name: '西区小周', avatar: '/images/avatars/avatar-4.png', wechat: '', qq: '774102938', verified: false },
  u_5: { name: '南区学姐', avatar: '/images/avatars/avatar-5.png', wechat: 'nanqu_xj', qq: '1902847563', verified: true },
  u_6: { name: '东区同学', avatar: '/images/avatars/avatar-6.png', wechat: 'dongqu_hust', qq: '', verified: false },
  u_7: { name: '匿名卖家', avatar: '/images/avatars/avatar-7.png', wechat: '', qq: '', verified: false },
  u_admin: { name: '校园管理员', avatar: '/images/avatars/avatar-8.png', wechat: 'hust_admin', qq: '', verified: true }
}

function item(id, sellerId, hoursAgo, fields) {
  const seller = SELLERS[sellerId]
  return Object.assign({
    id: id,
    sellerId: sellerId,
    sellerName: seller.name,
    sellerAvatar: seller.avatar,
    sellerContact: { wechat: seller.wechat, qq: seller.qq },
    isVerified: seller.verified,
    status: GOODS_STATUS.ON_SALE,
    createdAt: NOW - hoursAgo * HOUR
  }, fields)
}

function normalizeNotes(extra) {
  const src = extra || {}
  const notes = Array.isArray(src.pickupNotes)
    ? src.pickupNotes.filter(Boolean)
    : (src.pickupNote ? [src.pickupNote] : [])
  return { pickupNotes: notes, pickupNote: notes.join(' · ') }
}

// 教材类商品：标题、ISBN、课程标签、封面都来自教材字典
function book(id, sellerId, hoursAgo, price, condition, district, description, extra) {
  const dict = TEXTBOOKS.find(function (entry) { return entry.id === id })
  if (!dict) throw new Error('mockData: 教材字典里没有 ' + id)
  const title = dict.title.indexOf(dict.edition) === -1 ? dict.title + ' ' + dict.edition : dict.title
  return item('g_' + id + '_' + sellerId, sellerId, hoursAgo, Object.assign({
    title: title,
    description: description,
    price: price,
    condition: condition,
    category: '教材资料',
    district: district,
    pickupNote: '',
    pickupNotes: [],
    images: [dict.cover],
    courseTags: dict.courses.slice(),
    isbn13: dict.isbn13,
    textbookId: dict.id
  }, extra, normalizeNotes(extra)))
}

// 非教材商品
function goods(id, sellerId, hoursAgo, title, price, condition, category, district, description, extra) {
  return item(id + '_' + sellerId, sellerId, hoursAgo, Object.assign({
    title: title,
    description: description,
    price: price,
    condition: condition,
    category: category,
    district: district,
    pickupNote: '',
    pickupNotes: [],
    images: [],
    courseTags: [],
    isbn13: '',
    textbookId: ''
  }, extra, normalizeNotes(extra)))
}

const MOCK_GOODS = [
  // ---------- 教材 ----------
  book('gs_sx', 'u_2', 30, 15, '九成新', '韵苑', '上册只写到第三章，课后习题没做，无笔记无划线。', {
    pickupNotes: ['可送宿舍楼下', '教学楼顺路'],
    images: ['/images/goods/book-gaoshu-shang.png', '/images/goods/detail-book-1.png']
  }),
  book('gs_xx', 'u_3', 52, 12, '八成新', '紫菘', '下册有少量铅笔笔记，配套习题册一起给。', {
    images: ['/images/goods/book-gaoshu-xia.png', '/images/goods/detail-book-2.png']
  }),
  book('xd', CURRENT_USER_ID, 20, 8, '九成新', '韵苑', '期末复习用了一个月，书角有轻微折痕。', {
    pickupNotes: ['食堂门口当面', '仅限当面交易']
  }),
  book('gl', 'u_5', 8, 15, '全新', '东区', '买重了，全新没翻开过。', {
    pickupNote: '食堂门口当面'
  }),
  book('dw', 'u_2', 26, 14, '九成新', '韵苑', '上册保存得很好，附赠自己整理的公式卡。'),
  book('dw_xia', 'u_6', 40, 12, '八成新', '东区', '下册电磁学部分有笔记，不影响使用。', {
    pickupNote: '教学楼顺路'
  }),
  book('dw_sy', 'u_4', 70, 8, '七成新', '紫菘', '实验报告写了三页，其余空白。'),
  book('cyy', 'u_5', 12, 18, '九成新', '南区', '谭浩强第五版，附课后习题答案册。', {
    images: ['/images/goods/book-cyuyan.png', '/images/goods/detail-book-2.png']
  }),
  book('sjjg', 'u_6', 5, 12, '九成新', '东区', '考完数据结构就出，书里夹了重点笔记（可取）。', {
    pickupNote: '教学楼顺路'
  }),
  book('jw', 'u_3', 60, 20, '八成新', '紫菘', '谢希仁第8版，前四章有划线。'),
  book('czxt', 'u_2', 16, 18, '九成新', '韵苑', '汤小丹第四版，几乎全新。', {
    pickupNote: '可送宿舍楼下'
  }),
  book('csapp', 'u_5', 36, 55, '九成新', '南区', '原书第3版，看了两章，书脊没有折痕。'),
  book('dl', 'u_4', 48, 18, '八成新', '西区', '邱关源第5版，习题做过一部分。'),
  book('md', 'u_4', 90, 16, '有笔记', '西区', '模电笔记比较多，字迹工整。'),
  book('jxsj', 'u_7', 28, 14, '九成新', '南区', '机械设计第九版，附课程设计资料。'),
  book('dy', 'u_3', 100, 10, '八成新', '韵苑', '读写教程1，配套学习码未使用。'),
  book('jqxx', 'u_5', 3, 45, '九成新', '紫菘', '周志华西瓜书，只看了前两章。', {
    pickupNotes: ['可送宿舍楼下', '食堂门口当面']
  }),
  book('xh', 'u_6', 44, 15, '九成新', '东区', '信号与系统上册，郑君里第三版。'),

  // ---------- 数码电子 ----------
  goods('g_phone', 'u_2', 6, '二手手机 128G', 899, '八成新', '数码电子', '韵苑', '电池健康 89%，无拆修，原装充电线。', {
    pickupNote: '可送宿舍楼下',
    images: ['/images/goods/phone.png', '/images/goods/detail-phone-1.png']
  }),
  goods('g_laptop', 'u_5', 18, '笔记本电脑 16G + 512G', 2399, '九成新', '数码电子', '紫菘', '附原装充电器，键盘无磨损，续航正常。', {
    images: ['/images/goods/laptop.png', '/images/goods/detail-laptop-1.png']
  }),
  goods('g_keyboard', 'u_6', 22, '机械键盘 87 键', 129, '九成新', '数码电子', '东区', '红轴，自用一年，键帽全套。', {
    images: ['/images/goods/keyboard.png']
  }),
  goods('g_earbuds', 'u_3', 10, '蓝牙耳机', 79, '全新', '数码电子', '南区', '包装未拆。', {
    images: ['/images/goods/earbuds.png']
  }),
  goods('g_monitor', 'u_4', 34, '显示器 24 寸', 399, '九成新', '数码电子', '西区', '1080P，无坏点，含 HDMI 线。', {
    images: ['/images/goods/monitor.png']
  }),

  // ---------- 生活日用 ----------
  goods('g_lamp', CURRENT_USER_ID, 14, '护眼台灯', 25, '九成新', '生活日用', '韵苑', '三档调光，宿舍用了一学期。', {
    images: ['/images/goods/lamp.png']
  }),
  goods('g_kettle', 'u_7', 50, '电热水壶 1.5L', 20, '八成新', '生活日用', '紫菘', '功能正常，无异味。', {
    images: ['/images/goods/kettle.png', '/images/goods/detail-daily-1.png']
  }),
  goods('g_box', CURRENT_USER_ID, 2, '收纳箱两个', 12, '九成新', '生活日用', '韵苑', '打包出，塑料材质，无破损。', {
    pickupNote: '食堂门口当面',
    images: ['/images/goods/box.png']
  }),

  // ---------- 代步工具 ----------
  goods('g_bike', 'u_2', 9, '自行车', 150, '八成新', '代步工具', '韵苑', '含车锁和车铃，刹车灵敏。', {
    pickupNote: '仅限当面交易',
    images: ['/images/goods/bike.png', '/images/goods/detail-bike-1.png']
  }),
  goods('g_scooter', 'u_4', 25, '电动车', 680, '七成新', '代步工具', '西区', '续航约 30 公里，有校园通行证。', {
    images: ['/images/goods/scooter.png']
  }),
  goods('g_skateboard', 'u_5', 38, '长板', 120, '九成新', '代步工具', '紫菘', '轴承顺滑，附护腕一对。', {
    images: ['/images/goods/skateboard.png']
  }),

  // ---------- 已出（默认不出现在广场，只在“我的 → 已出”里） ----------
  goods('g_fan', 'u_3', 80, '小风扇', 15, '全新', '生活日用', '东区', '全新，包装在。', {
    status: GOODS_STATUS.SOLD,
    images: ['/images/goods/fan.png']
  }),
  book('cyy', CURRENT_USER_ID, 75, 15, '九成新', '韵苑', 'C程序设计第五版，已出。', {
    status: GOODS_STATUS.SOLD
  })
]

// 默认普通演示用户
const MOCK_USER = {
  id: CURRENT_USER_ID,
  username: 'xiaolin',
  nickname: SELLERS[CURRENT_USER_ID].name,
  avatar: SELLERS[CURRENT_USER_ID].avatar,
  wechat: SELLERS[CURRENT_USER_ID].wechat,
  qq: SELLERS[CURRENT_USER_ID].qq,
  major: '计算机',
  grade: '大二',
  role: 'user',
  isAdmin: false,
  isVerified: false,
  campusEmail: '',
  verifiedAt: 0
}

// 预设管理员演示用户
const MOCK_ADMIN_USER = {
  id: ADMIN_USER_ID,
  username: 'admin',
  nickname: SELLERS[ADMIN_USER_ID].name,
  avatar: SELLERS[ADMIN_USER_ID].avatar,
  wechat: SELLERS[ADMIN_USER_ID].wechat,
  qq: SELLERS[ADMIN_USER_ID].qq,
  major: '计算机',
  grade: '大三',
  role: 'admin',
  isAdmin: true,
  isVerified: true,
  campusEmail: 'admin@hust.edu.cn',
  verifiedAt: NOW - 24 * HOUR
}

// 当前用户的初始收藏
const MOCK_FAVORITES = ['g_csapp_u_5', 'g_phone_u_2']

module.exports = {
  MOCK_GOODS,
  MOCK_USER,
  MOCK_ADMIN_USER,
  MOCK_FAVORITES
}
