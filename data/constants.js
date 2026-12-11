// 全局常量：筛选项、枚举值与本地缓存键。页面与数据层共用，改这里即可全局生效。

// 首页片区胶囊（“全部”为不限）
const DISTRICTS = ['全部', '韵苑', '紫菘', '沁苑', '西区', '东九/西十二']

// 商品分类（“全部”为不限）
const CATEGORIES = ['全部', '教材资料', '数码电子', '生活日用', '代步工具']

// 成色
const CONDITIONS = ['全新', '九成新', '八成新', '七成新', '有笔记']

// 年级
const GRADES = ['大一', '大二', '大三', '大四']

// 专业（配书用）。“工科通用”表示多数工科专业都会用到的公共课教材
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
  '可送宿舍楼下', '东九上课顺路', '图书馆自提', '食堂门口当面', '支持校内快递', '仅限当面交易'
]

// 搜索页热门标签
const HOT_KEYWORDS = ['高数', '大物', '线代', '概率论', 'C语言', '数据结构', '计网', '电路']

// 商品状态
const GOODS_STATUS = { ON_SALE: 'on_sale', SOLD: 'sold' }

// 本地缓存键（wx.setStorageSync）。改版本号可强制重新写入演示数据
const STORAGE_KEYS = {
  SEEDED: 'hust2nd:seeded:v1',
  GOODS: 'hust2nd:goods:v1',
  FAVORITES: 'hust2nd:favorites:v1',
  HISTORY: 'hust2nd:history:v1',
  USER: 'hust2nd:user:v1',
  CUSTOM_BOOKS: 'hust2nd:customBooks:v1',
  VERIFY: 'hust2nd:verify:v1'
}

// 当前登录用户（演示固定用户）
const CURRENT_USER_ID = 'u_me'

// 演示认证邮箱后缀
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
  STORAGE_KEYS,
  CURRENT_USER_ID,
  CAMPUS_EMAIL_SUFFIX,
  MAX_SEARCH_HISTORY,
  MAX_GOODS_IMAGES
}
