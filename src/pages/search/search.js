const dataService = require('../../services/dataService.js')
const { DISTRICTS, CATEGORIES, SORT_OPTIONS, HOT_KEYWORDS } = require('../../data/constants.js')
const { toCards } = require('../../utils/goodsView.js')
const { formatPrice } = require('../../utils/format.js')
const { debounce } = require('../../utils/debounce.js')
const { toErrorMessage } = require('../../utils/error.js')

const PAGE_SIZE = 10
const SUGGEST_DEBOUNCE_MS = 250

function toTextbookRows(list) {
  return (list || []).map(function (book) {
    return Object.assign({}, book, { referencePriceText: formatPrice(book.referencePrice) })
  })
}

Page({
  data: {
    // idle：未输入；suggest：输入中；result：结果列表
    view: 'idle',
    keyword: '',
    searchedKeyword: '',
    focus: false,
    history: [],
    hotKeywords: HOT_KEYWORDS,
    suggesting: false,
    suggestTextbooks: [],
    suggestGoods: [],
    districts: DISTRICTS,
    categories: CATEGORIES,
    sortOptions: SORT_OPTIONS,
    skeletonItems: [1, 2, 3],
    district: '全部',
    category: '全部',
    sort: 'relevance',
    hasFilter: false,
    items: [],
    total: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: ''
  },

  onLoad(options) {
    this.reqId = 0
    this.suggestReqId = 0
    this.cards = []
    this.pagesLoaded = 1
    this.searchedKeyword = ''
    this.ready = false
    this.debouncedSuggest = debounce((keyword) => this.runSuggest(keyword), SUGGEST_DEBOUNCE_MS)

    // 转发链接可能带着关键词（?keyword=高数），打开后直接出结果
    const shared = options && options.keyword ? String(options.keyword).trim() : ''
    this.setData({ focus: !shared })

    dataService.init()
      .then(() => dataService.getSearchHistory())
      .then((history) => {
        this.ready = true
        this.setData({ history: history || [] })
        if (shared) this.search(shared)
      })
      .catch((err) => {
        this.ready = true
        this.setData({ view: 'result', loading: false, error: toErrorMessage(err, '初始化失败，请重试') })
      })
  },

  // 从详情页返回时刷新：商品可能已被标记已出或删除；历史也可能变化
  onShow() {
    if (!this.ready) return
    dataService.getSearchHistory()
      .then((history) => this.setData({ history: history || [] }))
      .catch(function () {})
    if (this.data.view === 'result') this.reload()
  },

  onUnload() {
    this.debouncedSuggest.cancel()
  },

  onReachBottom() {
    this.loadMore()
  },

  onShareAppMessage() {
    if (this.data.view === 'result' && this.searchedKeyword) {
      return {
        title: 'HUST 二手：搜“' + this.searchedKeyword + '”',
        path: '/pages/search/search?keyword=' + encodeURIComponent(this.searchedKeyword)
      }
    }
    return { title: 'HUST 二手：搜教材、数码、日用', path: '/pages/search/search' }
  },

  /* ---------- 搜索 ---------- */

  onInput(e) {
    const value = e.detail.value
    this.setData({ keyword: value })
    if (!value.trim()) {
      this.debouncedSuggest.cancel()
      this.suggestReqId++
      this.setData({ view: 'idle', suggesting: false, suggestTextbooks: [], suggestGoods: [] })
      return
    }
    if (this.data.view !== 'suggest') {
      this.setData({ view: 'suggest', suggesting: true, suggestTextbooks: [], suggestGoods: [] })
    }
    this.debouncedSuggest(value)
  },

  runSuggest(keyword) {
    const reqId = ++this.suggestReqId
    this.setData({ suggesting: true })
    dataService.suggest(keyword)
      .then((res) => {
        if (reqId !== this.suggestReqId || this.data.view !== 'suggest') return
        this.setData({
          suggesting: false,
          suggestTextbooks: toTextbookRows(res.textbooks),
          suggestGoods: toCards(res.goods)
        })
      })
      .catch((err) => {
        if (reqId !== this.suggestReqId || this.data.view !== 'suggest') return
        this.setData({ suggesting: false, suggestTextbooks: [], suggestGoods: [] })
        wx.showToast({ title: toErrorMessage(err, '联想失败'), icon: 'none' })
      })
  },

  onConfirm(e) {
    this.search(e.detail.value)
  },

  onKeywordTap(e) {
    this.search(e.currentTarget.dataset.keyword)
  },

  search(raw) {
    const keyword = String(raw || '').trim()
    if (!keyword) {
      wx.showToast({ title: '请输入关键词', icon: 'none' })
      return
    }
    this.debouncedSuggest.cancel()
    this.suggestReqId++
    this.searchedKeyword = keyword
    this.pagesLoaded = 1
    this.setData({ keyword: keyword, searchedKeyword: keyword, view: 'result', suggesting: false })
    this.fetch(1, PAGE_SIZE, true)

    dataService.addSearchHistory(keyword)
      .then((history) => this.setData({ history: history || [] }))
      .catch(function () {})
  },

  onClearTap() {
    this.debouncedSuggest.cancel()
    this.suggestReqId++
    this.searchedKeyword = ''
    this.setData({
      keyword: '',
      searchedKeyword: '',
      view: 'idle',
      focus: true,
      suggesting: false,
      suggestTextbooks: [],
      suggestGoods: []
    })
  },

  onClearHistory() {
    wx.showModal({
      title: '清空搜索历史',
      content: '确定清空全部搜索历史吗？',
      confirmText: '清空',
      success: (res) => {
        if (!res.confirm) return
        dataService.clearSearchHistory()
          .then(() => this.setData({ history: [] }))
          .catch((err) => wx.showToast({ title: toErrorMessage(err, '清空失败'), icon: 'none' }))
      }
    })
  },

  /* ---------- 结果 ---------- */

  reload() {
    this.fetch(1, PAGE_SIZE * this.pagesLoaded, true)
  },

  loadMore() {
    if (this.data.view !== 'result' || this.data.loading || this.data.loadingMore || !this.data.hasMore) return
    this.fetch(this.pagesLoaded + 1, PAGE_SIZE, false)
  },

  fetch(page, pageSize, replace) {
    const reqId = ++this.reqId
    const query = {
      keyword: this.searchedKeyword,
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

    dataService.listGoods(query)
      .then((res) => {
        if (reqId !== this.reqId) return
        const cards = toCards(res.items)
        this.cards = replace ? cards : this.cards.concat(cards)
        this.pagesLoaded = replace
          ? Math.max(1, Math.ceil(this.cards.length / PAGE_SIZE))
          : this.pagesLoaded + 1
        this.setData({
          items: this.cards,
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
          wx.showToast({ title: message, icon: 'none' })
          this.setData({ loading: false, loadingMore: false })
        } else {
          this.setData({ loading: false, loadingMore: false, error: message })
        }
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

  onGoSquare() {
    wx.switchTab({ url: '/pages/index/index' })
  }
})
