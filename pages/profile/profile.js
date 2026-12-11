const dataService = require('../../services/dataService.js')
const { CURRENT_USER_ID, MAJORS, GRADES, GOODS_STATUS } = require('../../data/constants.js')
const { toCards, FALLBACK_AVATAR } = require('../../utils/goodsView.js')
const { toErrorMessage } = require('../../utils/error.js')

// 可编辑的文本字段。value 为空时点保存等于清空
const EDIT_FIELDS = {
  nickname: { title: '修改昵称', type: 'text', maxlength: 16, placeholder: '别人看到的名字' },
  wechat: { title: '设置微信号', type: 'text', maxlength: 20, placeholder: '发布商品时展示给买家' },
  qq: { title: '设置 QQ 号', type: 'number', maxlength: 12, placeholder: '发布商品时展示给买家' }
}

function toUserView(user) {
  return {
    nickname: user.nickname || '未命名',
    avatar: user.avatar || FALLBACK_AVATAR,
    wechat: user.wechat || '',
    qq: user.qq || '',
    major: user.major || '未设置',
    grade: user.grade || '未设置',
    isVerified: !!user.isVerified
  }
}

Page({
  data: {
    loading: true,
    error: '',
    user: null,
    majors: MAJORS,
    grades: GRADES,
    majorIndex: 0,
    gradeIndex: 0,
    tab: 'published',
    status: 'on_sale',
    onSale: [],
    sold: [],
    favorites: [],
    items: [],
    onSaleCount: 0,
    soldCount: 0,
    favCount: 0,
    editField: '',
    editTitle: '',
    editType: 'text',
    editMaxlength: 30,
    editPlaceholder: '',
    editValue: '',
    saving: false
  },

  // 每次回到本页都重新拉取：发布、收藏、标记已出之后数字和列表要立刻对得上
  onShow() {
    this.load()
  },

  onShareAppMessage() {
    return { title: 'HUST 二手：校园闲置交易广场', path: '/pages/index/index' }
  },

  load() {
    const reqId = (this.reqId || 0) + 1
    this.reqId = reqId
    const firstPaint = !this.data.user
    this.setData({ loading: firstPaint, error: firstPaint ? '' : this.data.error })

    return dataService.init()
      .then(() => Promise.all([
        dataService.getUser(),
        dataService.listGoods({ sellerId: CURRENT_USER_ID, status: 'all', sort: 'newest', pageSize: 200 }),
        dataService.listFavorites()
      ]))
      .then((res) => {
        if (reqId !== this.reqId) return
        const user = res[0] || {}
        const onSale = []
        const sold = []
        toCards(res[1] ? res[1].items : []).forEach(function (card) {
          ;(card.sold ? sold : onSale).push(card)
        })
        const favorites = toCards(res[2])
        this.setData({
          loading: false,
          error: '',
          user: toUserView(user),
          majorIndex: Math.max(0, MAJORS.indexOf(user.major)),
          gradeIndex: Math.max(0, GRADES.indexOf(user.grade)),
          onSale: onSale,
          sold: sold,
          favorites: favorites,
          onSaleCount: onSale.length,
          soldCount: sold.length,
          favCount: favorites.length
        })
        this.applyTab()
      })
      .catch((err) => {
        if (reqId !== this.reqId) return
        const message = toErrorMessage(err, '加载失败，请重试')
        if (this.data.user) {
          wx.showToast({ title: message, icon: 'none' })
          this.setData({ loading: false })
        } else {
          this.setData({ loading: false, error: message })
        }
      })
  },

  applyTab() {
    let items
    if (this.data.tab === 'favorites') items = this.data.favorites
    else items = this.data.status === 'sold' ? this.data.sold : this.data.onSale
    this.setData({ items: items })
  },

  onRetry() {
    this.load()
  },

  onTabTap(e) {
    const tab = e.currentTarget.dataset.tab
    if (tab === this.data.tab) return
    this.setData({ tab: tab })
    this.applyTab()
  },

  onStatusTap(e) {
    const status = e.currentTarget.dataset.status
    if (status === this.data.status) return
    this.setData({ status: status })
    this.applyTab()
  },

  onStatTap(e) {
    const tab = e.currentTarget.dataset.tab
    const status = e.currentTarget.dataset.status || this.data.status
    this.setData({ tab: tab, status: status })
    this.applyTab()
  },

  onGoodsTap(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },

  onGoPublish() {
    wx.switchTab({ url: '/pages/publish/publish' })
  },

  onGoSquare() {
    wx.switchTab({ url: '/pages/index/index' })
  },

  /* ---------- 编辑文本字段 ---------- */

  onEditTap(e) {
    const field = e.currentTarget.dataset.field
    const config = EDIT_FIELDS[field]
    if (!config) return
    this.setData({
      editField: field,
      editTitle: config.title,
      editType: config.type,
      editMaxlength: config.maxlength,
      editPlaceholder: config.placeholder,
      editValue: this.data.user[field] || ''
    })
  },

  onEditInput(e) {
    this.setData({ editValue: e.detail.value })
  },

  onEditCancel() {
    if (this.data.saving) return
    this.setData({ editField: '' })
  },

  onEditSave() {
    const field = this.data.editField
    if (!field || this.data.saving) return
    const value = String(this.data.editValue || '').trim()
    if (field === 'nickname' && !value) {
      wx.showToast({ title: '昵称不能为空', icon: 'none' })
      return
    }
    if (field === 'qq' && value && !/^\d{5,12}$/.test(value)) {
      wx.showToast({ title: 'QQ 号应为 5 到 12 位数字', icon: 'none' })
      return
    }
    if (field === 'wechat' && value && !/^[A-Za-z_][A-Za-z0-9_-]{5,19}$/.test(value)) {
      wx.showToast({ title: '微信号须以字母或下划线开头，共 6 到 20 位', icon: 'none' })
      return
    }

    this.setData({ saving: true })
    const patch = {}
    patch[field] = value
    dataService.updateUser(patch)
      .then((user) => {
        this.setData({ saving: false, editField: '', user: toUserView(user) })
        wx.showToast({ title: '已保存', icon: 'success' })
      })
      .catch((err) => {
        this.setData({ saving: false })
        wx.showToast({ title: toErrorMessage(err, '保存失败，请重试'), icon: 'none' })
      })
  },

  /* ---------- 专业 / 年级 ---------- */

  onMajorChange(e) {
    this.saveUser({ major: MAJORS[Number(e.detail.value)] })
  },

  onGradeChange(e) {
    this.saveUser({ grade: GRADES[Number(e.detail.value)] })
  },

  saveUser(patch) {
    dataService.updateUser(patch)
      .then((user) => {
        this.setData({
          user: toUserView(user),
          majorIndex: Math.max(0, MAJORS.indexOf(user.major)),
          gradeIndex: Math.max(0, GRADES.indexOf(user.grade))
        })
      })
      .catch((err) => {
        // 保存失败时把选择器恢复成数据层里的真实值
        this.setData({
          majorIndex: Math.max(0, MAJORS.indexOf(this.data.user.major)),
          gradeIndex: Math.max(0, GRADES.indexOf(this.data.user.grade))
        })
        wx.showToast({ title: toErrorMessage(err, '保存失败，请重试'), icon: 'none' })
      })
  },

  /* ---------- 商品操作 ---------- */

  // 同一件商品的操作在列表刷新完成前只执行一次。
  // 不加锁的话，连点两次“取消收藏”会切换两次，把刚取消的收藏加回去。
  lock(id) {
    const locks = this.locks || (this.locks = {})
    if (locks[id]) return false
    locks[id] = true
    return true
  },

  unlock(id) {
    if (this.locks) delete this.locks[id]
  },

  onMarkSoldTap(e) {
    const id = e.currentTarget.dataset.id
    if (!this.lock(id)) return
    wx.showModal({
      title: '标记已出',
      content: '标记后买家将无法再联系你，确定吗？',
      confirmText: '标记已出',
      success: (res) => {
        if (!res.confirm) {
          this.unlock(id)
          return
        }
        dataService.updateGoods(id, { status: GOODS_STATUS.SOLD })
          .then((updated) => {
            wx.showToast({ title: updated ? '已标记为已出' : '商品不存在或已删除', icon: updated ? 'success' : 'none' })
            return this.load()
          })
          .catch((err) => wx.showToast({ title: toErrorMessage(err, '操作失败，请重试'), icon: 'none' }))
          .then(() => this.unlock(id))
      },
      fail: () => this.unlock(id)
    })
  },

  onDeleteTap(e) {
    const id = e.currentTarget.dataset.id
    if (!this.lock(id)) return
    wx.showModal({
      title: '删除商品',
      content: '删除后无法恢复，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#EF4444',
      success: (res) => {
        if (!res.confirm) {
          this.unlock(id)
          return
        }
        dataService.deleteGoods(id)
          .then((removed) => {
            wx.showToast({ title: removed ? '已删除' : '商品不存在或已删除', icon: removed ? 'success' : 'none' })
            return this.load()
          })
          .catch((err) => wx.showToast({ title: toErrorMessage(err, '删除失败，请重试'), icon: 'none' }))
          .then(() => this.unlock(id))
      },
      fail: () => this.unlock(id)
    })
  },

  onUnfavoriteTap(e) {
    const id = e.currentTarget.dataset.id
    if (!this.lock(id)) return
    dataService.toggleFavorite(id)
      .then((favorited) => {
        wx.showToast({ title: favorited ? '已收藏' : '已取消收藏', icon: 'none' })
        return this.load()
      })
      .catch((err) => wx.showToast({ title: toErrorMessage(err, '操作失败，请重试'), icon: 'none' }))
      .then(() => this.unlock(id))
  }
})
