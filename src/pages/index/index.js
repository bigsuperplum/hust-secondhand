const dataService = require('../../services/dataService.js')
const { DISTRICTS, CATEGORIES, SORT_OPTIONS } = require('../../data/constants.js')
const { toCards, splitColumns } = require('../../utils/goodsView.js')
const { toErrorMessage } = require('../../utils/error.js')

const PAGE_SIZE = 10

Page({
  data: {
    districts: DISTRICTS,
    categories: CATEGORIES,
    // 首页没有关键词检索，“综合排序”和“最新发布”结果一样，所以不展示
    sortOptions: SORT_OPTIONS.filter(function (option) { return option.key !== 'relevance' }),
    skeletonItems: [1, 2],
    district: '全部',
    category: '全部',
    sort: 'newest',
    hasFilter: false,
    left: [],
    right: [],
    total: 0,
    hasMore: false,
    loading: true,
    loadingMore: false,
    error: ''
  },

  onLoad() {
    this.reqId = 0
    this.cards = []
    this.pagesLoaded = 1
  },

  // 每次回到首页都重新拉取：发布、标记已出、删除之后回来能立刻看到变化
  onShow() {
    this.reload()
  },

  onPullDownRefresh() {
    this.reload()
  },

  onReachBottom() {
    this.loadMore()
  },

  onShareAppMessage() {
    return {
      title: 'HUST 二手：毕业季，教材数码一站配齐',
      path: '/pages/index/index'
    }
  },

  // 保持当前已加载的页数刷新，避免从详情页返回后列表变短、滚动位置悬空
  reload() {
    this.fetch(1, PAGE_SIZE * this.pagesLoaded, true)
  },

  loadMore() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return
    this.fetch(this.pagesLoaded + 1, PAGE_SIZE, false)
  },

  fetch(page, pageSize, replace) {
    const reqId = ++this.reqId
    const query = {
      district: this.data.district,
      category: this.data.category,
      sort: this.data.sort,
      page: page,
      pageSize: pageSize
    }
    const firstPaint = replace && this.cards.length === 0
    this.setData({
      loading: firstPaint,
      loadingMore: !replace,
      error: replace ? '' : this.data.error
    })

    dataService.init()
      .then(function () {
        return dataService.listGoods(query)
      })
      .then((res) => {
        if (reqId !== this.reqId) return
        const cards = toCards(res.items)
        this.cards = replace ? cards : this.cards.concat(cards)
        this.pagesLoaded = replace
          ? Math.max(1, Math.ceil(this.cards.length / PAGE_SIZE))
          : this.pagesLoaded + 1
        const columns = splitColumns(this.cards)
        this.setData({
          left: columns.left,
          right: columns.right,
          total: res.total,
          hasMore: !!res.hasMore,
          loading: false,
          loadingMore: false,
          error: ''
        })
      })
      .catch((err) => {
        if (reqId !== this.reqId) return
        const message = toErrorMessage(err, '加载失败，请重试')
        if (this.cards.length) {
          // 已有列表时只提示，不清空
          wx.showToast({ title: message, icon: 'none' })
          this.setData({ loading: false, loadingMore: false })
        } else {
          this.setData({ loading: false, loadingMore: false, error: message })
        }
      })
      .then(function () {
        wx.stopPullDownRefresh()
      })
  },

  applyFilter(key, value) {
    if (this.data[key] === value) return
    const district = key === 'district' ? value : this.data.district
    const category = key === 'category' ? value : this.data.category
    const next = {}
    next[key] = value
    next.hasFilter = district !== '全部' || category !== '全部'
    this.setData(next)
    this.pagesLoaded = 1
    this.fetch(1, PAGE_SIZE, true)
  },

  onDistrictTap(e) {
    this.applyFilter('district', e.currentTarget.dataset.value)
  },

  onCategoryTap(e) {
    this.applyFilter('category', e.currentTarget.dataset.value)
  },

  onSortTap(e) {
    this.applyFilter('sort', e.currentTarget.dataset.key)
  },

  onResetFilters() {
    if (!this.data.hasFilter) return
    this.setData({ district: '全部', category: '全部', hasFilter: false })
    this.pagesLoaded = 1
    this.fetch(1, PAGE_SIZE, true)
  },

  onRetry() {
    this.reload()
  },

  onGoodsTap(e) {
    wx.navigateTo({ url: '/pages/detail/detail?id=' + e.currentTarget.dataset.id })
  },

  onGoPublish() {
    wx.switchTab({ url: '/pages/publish/publish' })
  }
})
