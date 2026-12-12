const dataService = require('../../services/dataService.js')
const { MAJORS, GRADES, GOODS_STATUS } = require('../../data/constants.js')
const { toCards, FALLBACK_AVATAR } = require('../../utils/goodsView.js')
const { toErrorMessage } = require('../../utils/error.js')

// 可编辑的文本字段。value 为空时点保存等于清空
const EDIT_FIELDS = {
  nickname: { title: '修改昵称', type: 'text', maxlength: 16, placeholder: '别人看到的名字' },
  wechat: { title: '设置微信号', type: 'text', maxlength: 20, placeholder: '发布商品时展示给买家' },
  qq: { title: '设置 QQ 号', type: 'number', maxlength: 12, placeholder: '发布商品时展示给买家' }
}

function emptyAuthForm() {
  return { username: '', password: '', nickname: '' }
}

function toUserView(user) {
  if (!user) return null
  return {
    id: user.id || '',
    username: user.username || '',
    nickname: user.nickname || '未命名',
    avatar: user.avatar || FALLBACK_AVATAR,
    wechat: user.wechat || '',
    qq: user.qq || '',
    major: user.major || '未设置',
    grade: user.grade || '未设置',
    role: user.role || (user.isAdmin ? 'admin' : 'user'),
    isAdmin: !!user.isAdmin,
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
    saving: false,
    showAuthSheet: false,
    authMode: 'login',
    authForm: emptyAuthForm(),
    authError: '',
    authSubmitting: false
  },

  // 每次回到本页都重新拉取：发布、收藏、标记已出或切换账号后数字和列表立刻对得上
  onShow() {
    this.load()
  },

  onShareAppMessage() {
    return { title: 'HUST 二手：校园闲置交易广场', path: '/pages/index/index' }
  },

  load() {
    const reqId = (this.reqId || 0) + 1
    this.reqId = reqId
    const firstPaint = !this.hasLoaded
    this.setData({ loading: firstPaint, error: firstPaint ? '' : this.data.error })

    return dataService.init()
      .then(() => dataService.getUser())
      .then((user) => {
        if (reqId !== this.reqId) return
        if (!user) {
          this.hasLoaded = true
          this.setData({
            loading: false,
            error: '',
            user: null,
            onSale: [],
            sold: [],
            favorites: [],
            items: [],
            onSaleCount: 0,
            soldCount: 0,
            favCount: 0
          })
          return
        }
        return Promise.all([
          dataService.listGoods({ sellerId: user.id, status: 'all', sort: 'newest', pageSize: 200 }),
          dataService.listFavorites()
        ]).then((res) => {
          if (reqId !== this.reqId) return
          this.hasLoaded = true
          const onSale = []
          const sold = []
          toCards(res[0] ? res[0].items : []).forEach(function (card) {
            ;(card.sold ? sold : onSale).push(card)
          })
          const favorites = toCards(res[1])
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
      })
      .catch((err) => {
        if (reqId !== this.reqId) return
        const message = toErrorMessage(err, '加载失败，请重试')
        if (this.hasLoaded) {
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

  /* ---------- 隐藏调试手势：2 秒内连点头像 5 次切换普通/管理员演示账号 ---------- */

  onAvatarTap() {
    const now = Date.now()
    const taps = (this.avatarTaps || []).filter(function (t) { return now - t <= 2000 })
    taps.push(now)
    this.avatarTaps = taps
    if (taps.length < 5) return
    this.avatarTaps = []
    const nextRole = this.data.user && this.data.user.isAdmin ? 'user' : 'admin'
    dataService.switchDemoRole(nextRole)
      .then((user) => {
        wx.showToast({ title: user.isAdmin ? '已切换为管理员' : '已切换为普通用户', icon: 'none' })
        return this.load()
      })
      .catch((err) => wx.showToast({ title: toErrorMessage(err, '切换角色失败'), icon: 'none' }))
  },

  /* ---------- 登录 / 注册 / 退出 ---------- */

  onOpenAuthSheet() {
    this.setData({
      showAuthSheet: true,
      authMode: 'login',
      authForm: emptyAuthForm(),
      authError: ''
    })
  },

  onCloseAuthSheet() {
    if (this.data.authSubmitting) return
    this.setData({ showAuthSheet: false, authError: '' })
  },

  onAuthModeTap(e) {
    const mode = e.currentTarget.dataset.mode
    if (mode === this.data.authMode) return
    this.setData({ authMode: mode, authError: '' })
  },

  onAuthInput(e) {
    const field = e.currentTarget.dataset.field
    const update = { authError: '' }
    update['authForm.' + field] = e.detail.value
    this.setData(update)
  },

  onAuthSubmit() {
    if (this.data.authSubmitting) return
    const form = this.data.authForm
    const username = String(form.username || '').trim()
    const password = String(form.password || '')
    const nickname = String(form.nickname || '').trim()
    if (!username) {
      this.setData({ authError: '请输入用户名' })
      return
    }
    if (!password) {
      this.setData({ authError: '请输入密码' })
      return
    }

    this.setData({ authSubmitting: true, authError: '' })
    const action = this.data.authMode === 'register'
      ? dataService.register({ username: username, password: password, nickname: nickname })
      : dataService.login(username, password)

    action
      .then((user) => {
        this.setData({
          authSubmitting: false,
          showAuthSheet: false,
          authForm: emptyAuthForm(),
          authError: ''
        })
        wx.showToast({ title: user.isAdmin ? '管理员已登录' : '登录成功', icon: 'success' })
        return this.load()
      })
      .catch((err) => {
        this.setData({
          authSubmitting: false,
          authError: toErrorMessage(err, this.data.authMode === 'register' ? '注册失败，请重试' : '登录失败，请检查账号密码')
        })
      })
  },

  onWxLoginTap() {
    if (this.data.authSubmitting) return
    this.setData({ authSubmitting: true, authError: '' })
    dataService.wxLogin()
      .then(() => {
        this.setData({ authSubmitting: false, showAuthSheet: false, authForm: emptyAuthForm() })
        wx.showToast({ title: '登录成功', icon: 'success' })
        return this.load()
      })
      .catch((err) => {
        this.setData({ authSubmitting: false, authError: toErrorMessage(err, '微信登录失败') })
      })
  },

  onLogoutTap() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需重新登录才能发布或管理商品，确定退出吗？',
      confirmText: '退出登录',
      confirmColor: '#EF4444',
      success: (res) => {
        if (!res.confirm) return
        dataService.logout()
          .then(() => {
            this.setData({
              authMode: 'login',
              authForm: emptyAuthForm(),
              authError: ''
            })
            wx.showToast({ title: '已退出登录', icon: 'none' })
            return this.load()
          })
          .catch((err) => wx.showToast({ title: toErrorMessage(err, '退出失败'), icon: 'none' }))
      }
    })
  },

  /* ---------- 标签与跳转 ---------- */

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
    if (!config || !this.data.user) return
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
        this.setData({
          majorIndex: Math.max(0, MAJORS.indexOf(this.data.user.major)),
          gradeIndex: Math.max(0, GRADES.indexOf(this.data.user.grade))
        })
        wx.showToast({ title: toErrorMessage(err, '保存失败，请重试'), icon: 'none' })
      })
  },

  /* ---------- 商品操作 ---------- */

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
