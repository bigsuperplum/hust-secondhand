// 全局常量：筛选项、枚举值、后端地址与本地缓存键。页面、数据层与后端共用，改这里即可全局生效。

// 首页与搜索页片区胶囊（“全部”为不限；实际可选片区为：紫菘、韵苑、西区、东区、南区）
const DISTRICTS = ['全部', '紫菘', '韵苑', '西区', '东区', '南区']

// 商品分类（“全部”为不限）
const CATEGORIES = ['全部', '教材资料', '数码电子', '生活日用', '代步工具']

// 成色
const CONDITIONS = ['全新', '九成新', '八成新', '七成新', '有笔记']

// 年级（个人资料与批量发教材用）
const GRADES = ['大一', '大二', '大三', '大四']

// 专业（个人资料与批量发教材用）。“工科通用”表示多数工科专业都会用到的公共课教材
const MAJORS = [
  '工科通用', '计算机', '软件', '电信', '电气', '自动化', '机械',
  '光电', '能源', '材料', '土木', '数学', '物理', '经济', '管理'
]

// 排序方式。relevance 仅在带关键词检索时生效，无关键词时等价于 newest
const SORT_OPTIONS = [
  { key: 'relevance', label: '综合排序' },
  { key: 'newest', label: '最新发布' },
  { key: 'price_asc', label: '价格升序' },
  { key: 'price_desc', label: '价格降序' }
]

// 顺路标签（发布页快捷选择）
const PICKUP_NOTES = [
  '可送宿舍楼下', '教学楼顺路', '图书馆自提', '食堂门口当面', '支持校内快递', '仅限当面交易'
]

// 搜索页热门标签
const HOT_KEYWORDS = ['高数', '大物', '线代', '概率论', 'C语言', '数据结构', '计网', '电路']

// 商品状态
const GOODS_STATUS = { ON_SALE: 'on_sale', SOLD: 'sold' }

// 后端 API 地址（独立运行 `node server/index.js` 时默认 3000 端口；浏览器预览器自动走同源 /api）
const API_BASE_URL = 'http://127.0.0.1:3000'

// 本地缓存键（wx.setStorageSync）。改版本号可强制重新写入演示数据
const STORAGE_KEYS = {
  SEEDED: 'hust2nd:seeded:v2',
  GOODS: 'hust2nd:goods:v2',
  FAVORITES: 'hust2nd:favorites:v2',
  HISTORY: 'hust2nd:history:v2',
  USER: 'hust2nd:user:v2',
  USERS: 'hust2nd:users:v2',
  CUSTOM_BOOKS: 'hust2nd:customBooks:v2',
  VERIFY: 'hust2nd:verify:v2',
  TOKEN: 'hust2nd:token:v2',
  LOGGED_OUT: 'hust2nd:loggedOut:v2'
}

// 默认演示普通用户 ID
const CURRENT_USER_ID = 'u_me'

// 预设管理员用户 ID
const ADMIN_USER_ID = 'u_admin'

// 校园认证邮箱后缀
const CAMPUS_EMAIL_SUFFIX = '@hust.edu.cn'

// 搜索历史条数上限
const MAX_SEARCH_HISTORY = 10

// 单件商品最多图片数
const MAX_GOODS_IMAGES = 6

module.exports = {
  DISTRICTS,
  CATEGORIES,
  CONDITIONS,
  GRADES,
  MAJORS,
  SORT_OPTIONS,
  PICKUP_NOTES,
  HOT_KEYWORDS,
  GOODS_STATUS,
  API_BASE_URL,
  STORAGE_KEYS,
  CURRENT_USER_ID,
  ADMIN_USER_ID,
  CAMPUS_EMAIL_SUFFIX,
  MAX_SEARCH_HISTORY,
  MAX_GOODS_IMAGES
}
