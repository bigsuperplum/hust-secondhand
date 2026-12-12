// 把 dataService 返回的原始商品对象转成页面直接可渲染的视图模型。
// 页面不自己拼价格文本和相对时间，统一走这里。

const { formatPrice, formatRelativeTime, formatIsbn } = require('./format.js')

const FALLBACK_IMAGE = '/images/goods/box.png'
const FALLBACK_AVATAR = '/images/avatars/avatar-1.png'

function firstImage(goods) {
  const list = goods && goods.images
  return list && list.length ? list[0] : FALLBACK_IMAGE
}

function normalizePickupNotes(goods) {
  if (goods && Array.isArray(goods.pickupNotes)) {
    return goods.pickupNotes.map(function (s) { return String(s || '').trim() }).filter(Boolean)
  }
  const single = goods && goods.pickupNote ? String(goods.pickupNote).trim() : ''
  return single ? [single] : []
}

// 卡片 / 列表行共用的字段
function toCard(goods, now) {
  const pickupNotes = normalizePickupNotes(goods)
  return {
    id: goods.id,
    title: goods.title,
    image: firstImage(goods),
    priceText: formatPrice(goods.price),
    district: goods.district,
    category: goods.category,
    condition: goods.condition,
    timeText: formatRelativeTime(goods.createdAt, now),
    sold: goods.status === 'sold',
    pickupNotes: pickupNotes,
    pickupNote: pickupNotes.join(' · '),
    sellerName: goods.sellerName,
    sellerAvatar: goods.sellerAvatar || FALLBACK_AVATAR,
    verified: !!goods.isVerified
  }
}

function toCards(list, now) {
  return (list || []).map(function (goods) {
    return toCard(goods, now)
  })
}

// 双列瀑布流：按顺序奇偶分列。所有封面都是正方形，奇偶分列不会造成明显的高度差。
function splitColumns(cards) {
  const left = []
  const right = []
  ;(cards || []).forEach(function (card, index) {
    ;(index % 2 === 0 ? left : right).push(card)
  })
  return { left: left, right: right }
}

// 详情页
function toDetail(goods, now) {
  const card = toCard(goods, now)
  const contact = goods.sellerContact || {}
  const images = goods.images && goods.images.length ? goods.images.slice() : [FALLBACK_IMAGE]
  return Object.assign(card, {
    image: images[0],
    images: images,
    description: goods.description || '',
    courseTags: goods.courseTags || [],
    isbn13: goods.isbn13 || '',
    isbnText: goods.isbn13 ? formatIsbn(goods.isbn13) : '',
    sellerId: goods.sellerId,
    sellerWechat: contact.wechat || '',
    sellerQQ: contact.qq || '',
    hasContact: !!(contact.wechat || contact.qq)
  })
}

module.exports = {
  FALLBACK_IMAGE,
  FALLBACK_AVATAR,
  toCard,
  toCards,
  splitColumns,
  toDetail
}
