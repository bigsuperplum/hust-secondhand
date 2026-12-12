const dataService = require('../../services/dataService.js')
const { GOODS_STATUS } = require('../../data/constants.js')
const { toDetail } = require('../../utils/goodsView.js')
const { toErrorMessage } = require('../../utils/error.js')

Page({
  data: {
    loading: true,
    error: '',
    goods: null,
    favorited: false,
    isMine: false,
    showContact: false
  },

  onLoad(options) {
    this.id = options && options.id ? options.id : ''
    this.reqId = 0
    this.favPending = false
    if (!this.id) {
      this.setData({ loading: false, error: '缺少商品 ID' })
    }
  },

  // 回到详情页重新拉取：收藏状态和“已出”状态可能已变化
  onShow() {
    if (this.id) this.load()
  },

  onShareAppMessage() {
    const goods = this.data.goods
    if (!goods) {
      return { title: 'HUST 二手', path: '/pages/index/index' }
    }
    return {
      title: goods.title + '｜' + goods.priceText + '元 ' + goods.district,
      path: '/pages/detail/detail?id=' + goods.id,
      imageUrl: goods.image
    }
  },

  load() {
    const reqId = ++this.reqId
    // 已有内容时静默刷新，不闪骨架屏
    this.setData({ loading: !this.data.goods })

    dataService.init()
      .then(() => Promise.all([dataService.getGoods(this.id), dataService.isFavorite(this.id), dataService.getUser()]))
      .then((res) => {
        if (reqId !== this.reqId) return
        const goods = res[0]
        const favorited = res[1]
        const user = res[2]
        if (!goods) {
          this.setData({ loading: false, error: '', goods: null, favorited: false, isMine: false })
          return
        }
        this.setData({
          loading: false,
          error: '',
          goods: toDetail(goods),
          favorited: !!favorited,
          isMine: !!(user && goods.sellerId === user.id)
        })
      })
      .catch((err) => {
        if (reqId !== this.reqId) return
        this.setData({
          loading: false,
          error: this.data.goods ? '' : toErrorMessage(err, '加载失败，请重试')
        })
        if (this.data.goods) {
          wx.showToast({ title: toErrorMessage(err, '刷新失败'), icon: 'none' })
        }
      })
  },

  onRetry() {
    this.load()
  },

  onGoSquare() {
    wx.switchTab({ url: '/pages/index/index' })
  },

  onPreviewTap(e) {
    const images = this.data.goods.images
    wx.previewImage({
      current: images[e.currentTarget.dataset.index],
      urls: images
    })
  },

  onFavTap() {
    if (this.favPending || !this.data.goods) return
    this.favPending = true
    dataService.toggleFavorite(this.data.goods.id)
      .then((favorited) => {
        this.favPending = false
        this.setData({ favorited: !!favorited })
        wx.showToast({ title: favorited ? '已收藏' : '已取消收藏', icon: 'none' })
      })
      .catch((err) => {
        this.favPending = false
        wx.showToast({ title: toErrorMessage(err, '操作失败，请重试'), icon: 'none' })
      })
  },

  // “我想要”：弹出卖家联系方式；已出的商品按钮置灰，走不到这里
  onWantTap() {
    if (this.data.goods.sold) {
      wx.showToast({ title: '商品已出', icon: 'none' })
      return
    }
    this.setData({ showContact: true })
  },

  onCloseContact() {
    this.setData({ showContact: false })
  },

  onCopyTap(e) {
    const type = e.currentTarget.dataset.type
    const value = e.currentTarget.dataset.value
    if (!value) return
    wx.setClipboardData({
      data: value,
      success() {
        wx.showToast({ title: (type === 'qq' ? 'QQ 号' : '微信号') + '已复制', icon: 'none' })
      },
      fail() {
        wx.showToast({ title: '复制失败，请手动输入', icon: 'none' })
      }
    })
  },

  onMarkSoldTap() {
    if (!this.data.goods || this.data.goods.sold) return
    wx.showModal({
      title: '标记已出',
      content: '标记后买家将无法再联系你，确定吗？',
      confirmText: '标记已出',
      success: (res) => {
        if (res.confirm) this.updateStatus(GOODS_STATUS.SOLD)
      }
    })
  },

  updateStatus(status) {
    wx.showLoading({ title: '处理中', mask: true })
    dataService.updateGoods(this.data.goods.id, { status: status })
      .then((updated) => {
        wx.hideLoading()
        if (!updated) {
          wx.showToast({ title: '商品不存在或已删除', icon: 'none' })
          this.load()
          return
        }
        this.setData({ goods: toDetail(updated) })
        wx.showToast({ title: '已标记为已出', icon: 'success' })
      })
      .catch((err) => {
        wx.hideLoading()
        wx.showToast({ title: toErrorMessage(err, '操作失败，请重试'), icon: 'none' })
      })
  },

  onDeleteTap() {
    if (!this.data.goods) return
    wx.showModal({
      title: '删除商品',
      content: '删除后无法恢复，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#EF4444',
      success: (res) => {
        if (!res.confirm) return
        wx.showLoading({ title: '删除中', mask: true })
        dataService.deleteGoods(this.data.goods.id)
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已删除', icon: 'success' })
            this.leave()
          })
          .catch((err) => {
            wx.hideLoading()
            wx.showToast({ title: toErrorMessage(err, '删除失败，请重试'), icon: 'none' })
          })
      }
    })
  },

  // 删除后返回上一页；详情页是入口页（转发打开）时回到广场
  leave() {
    setTimeout(function () {
      if (getCurrentPages().length > 1) {
        wx.navigateBack()
      } else {
        wx.switchTab({ url: '/pages/index/index' })
      }
    }, 600)
  }
})
