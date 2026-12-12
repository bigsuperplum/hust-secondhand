const dataService = require('../../services/dataService.js')
const {
  CATEGORIES, DISTRICTS, CONDITIONS, PICKUP_NOTES, MAJORS, GRADES, MAX_GOODS_IMAGES
} = require('../../data/constants.js')
const { formatPrice, formatIsbn } = require('../../utils/format.js')
const { normalizeIsbn } = require('../../utils/isbn.js')
const { toErrorMessage, isCancelError } = require('../../utils/error.js')

const CATEGORY_LIST = CATEGORIES.filter(function (name) { return name !== '全部' })
const DISTRICT_LIST = DISTRICTS.filter(function (name) { return name !== '全部' })
const DEFAULT_COVER = '/images/goods/box.png'
const DEFAULT_CONDITION_INDEX = Math.max(0, CONDITIONS.indexOf('九成新'))

function buildPickupOptions(selectedList) {
  const chosen = Array.isArray(selectedList) ? selectedList : []
  return PICKUP_NOTES.map(function (label) {
    return { label: label, selected: chosen.indexOf(label) >= 0 }
  })
}

function emptyForm() {
  return {
    title: '',
    description: '',
    price: '',
    conditionIndex: DEFAULT_CONDITION_INDEX,
    categoryIndex: 0,
    districtIndex: 0,
    pickupNotes: [],
    courseTagsText: '',
    images: [],
    isbn13: '',
    isbnText: '',
    textbookId: ''
  }
}

// 书名里已经带了版次（如“物理学（第六版·上册）”）就不再重复追加
function bookTitle(book) {
  const title = String(book.title || '').trim()
  const edition = String(book.edition || '').trim()
  return edition && title.indexOf(edition) === -1 ? title + ' ' + edition : title
}

function toBatchRows(books) {
  return (books || []).map(function (book) {
    return Object.assign({}, book, {
      referencePriceText: formatPrice(book.referencePrice),
      priceText: formatPrice(book.referencePrice),
      selected: false,
      listed: false
    })
  })
}

// 压缩单张图片；压缩失败时降级保留原图路径
function compress(path) {
  return new Promise(function (resolve) {
    wx.compressImage({
      src: path,
      quality: 60,
      success: function (res) { resolve(res.tempFilePath) },
      fail: function () { resolve(path) }
    })
  })
}

// 临时文件只在本次运行期间保证有效，小程序关闭后可能就被清掉，而商品图片要一直留着。
// 存成长期文件；存失败（空间不足等）时降级保留临时路径。
function persist(path) {
  return new Promise(function (resolve) {
    const fs = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null
    if (!fs || typeof fs.saveFile !== 'function') { resolve({ path: path, saved: false }); return }
    fs.saveFile({
      tempFilePath: path,
      success: function (res) { resolve({ path: res.savedFilePath || path, saved: !!res.savedFilePath }) },
      fail: function () { resolve({ path: path, saved: false }) }
    })
  })
}

Page({
  data: {
    loggedIn: true,
    isAdmin: false,
    mode: 'scan',
    categoryList: CATEGORY_LIST,
    districtList: DISTRICT_LIST,
    conditions: CONDITIONS,
    pickupOptions: buildPickupOptions([]),
    majors: MAJORS,
    grades: GRADES,
    maxImages: MAX_GOODS_IMAGES,
    form: emptyForm(),
    errors: { title: '', price: '' },
    submitting: false,
    // idle | checking | matched | unmatched | invalid
    scanState: 'idle',
    scanMessage: '',
    matchedBook: null,
    rememberCustom: false,
    customPublisher: '',
    batch: {
      loading: false,
      error: '',
      submitting: false,
      majorIndex: 0,
      gradeIndex: 0,
      districtIndex: 0,
      conditionIndex: DEFAULT_CONDITION_INDEX,
      books: []
    },
    selectedCount: 0,
    resultSheet: null
  },

  onLoad() {
    this.batchReqId = 0
    this.ready = false
    this.userId = ''
    this.listed = {}
    this.syncUser(true)
  },

  // 切换账号、管理员身份或登出后切回发布 tab，立刻更新权限与在售教材标记
  onShow() {
    if (this.ready) this.syncUser(false)
  },

  syncUser(initial) {
    dataService.init()
      .then(() => dataService.getUser())
      .then((user) => {
        const prevUserId = this.userId
        const nextUserId = user ? user.id : ''
        const changed = initial || prevUserId !== nextUserId
        this.userId = nextUserId
        this.ready = true

        const update = {
          loggedIn: !!user,
          isAdmin: !!(user && user.isAdmin)
        }
        if (user && changed) {
          update['batch.majorIndex'] = Math.max(0, MAJORS.indexOf(user.major))
          update['batch.gradeIndex'] = Math.max(0, GRADES.indexOf(user.grade))
        }
        this.setData(update)

        if (!user) {
          this.listed = {}
          return
        }
        return this.fetchListed().then(() => {
          if (this.data.mode === 'batch' && (changed || !this.data.batch.books.length)) {
            this.loadBatchBooks()
          }
        })
      })
      .catch((err) => {
        this.ready = true
        wx.showToast({ title: toErrorMessage(err, '初始化失败'), icon: 'none' })
      })
  },

  onGoProfile() {
    wx.switchTab({ url: '/pages/profile/profile' })
  },

  onUnload() {
    this.batchReqId++
  },

  onShareAppMessage() {
    return { title: 'HUST 二手：把闲置发到校园广场', path: '/pages/index/index' }
  },

  /* ---------- 模式切换 ---------- */

  onModeTap(e) {
    const mode = e.currentTarget.dataset.mode
    if (mode === this.data.mode) return
    // 手动发布是重新填一件：扫码带进来的书名、价格、封面、ISBN、教材关联不能跟过来，
    // 否则改了书名发布出去，商品还挂在那本教材名下
    if (mode === 'manual') {
      this.clearScanFields()
      this.setData({ scanState: 'idle', scanMessage: '' })
    }
    this.setData({ mode: mode })
    if (mode === 'batch' && this.ready && !this.data.batch.books.length) this.loadBatchBooks()
  },

  /* ---------- 扫码 ---------- */

  onScanTap() {
    if (this.data.scanState === 'checking') return
    wx.scanCode({ scanType: ['barCode'] })
      .then((res) => this.handleCode(res.result))
      .catch((err) => {
        if (isCancelError(err)) {
          wx.showToast({ title: '已取消扫码', icon: 'none' })
        } else {
          wx.showToast({ title: toErrorMessage(err, '扫码失败，请重试'), icon: 'none' })
        }
      })
  },

  // 仅管理员可用：从后端获取样例条码，走与真实扫码相同的识别逻辑
  onSimulateTap() {
    if (!this.data.isAdmin || this.data.scanState === 'checking') return
    dataService.getAdminSampleIsbns()
      .then((samples) => {
        if (!samples || !samples.length) {
          wx.showToast({ title: '暂无模拟扫码样例', icon: 'none' })
          return
        }
        return wx.showActionSheet({ itemList: samples.map(function (item) { return item.label }) })
          .then((res) => this.handleCode(samples[res.tapIndex].code))
      })
      .catch((err) => {
        if (!isCancelError(err)) {
          wx.showToast({ title: toErrorMessage(err, '无法打开模拟扫码'), icon: 'none' })
        }
      })
  },

  handleCode(raw) {
    // 每次扫码都从干净状态开始：上一本书的书名、价格、封面、ISBN 不能带进来
    this.clearScanFields()
    const isbn = normalizeIsbn(raw)
    if (!isbn) {
      this.setData({
        scanState: 'invalid',
        scanMessage: '这不是有效的 ISBN 条码。请扫描教材封底的 13 位条码，或直接手动填写。',
        matchedBook: null
      })
      return
    }
    this.setData({ scanState: 'checking', scanMessage: '', matchedBook: null })
    dataService.findTextbookByIsbn(isbn)
      .then((book) => {
        if (book) {
          this.fillFromTextbook(book, isbn)
        } else {
          this.setData({
            scanState: 'unmatched',
            matchedBook: null,
            'form.isbn13': isbn,
            'form.isbnText': formatIsbn(isbn),
            'form.textbookId': ''
          })
        }
      })
      .catch((err) => {
        this.setData({ scanState: 'idle' })
        wx.showToast({ title: toErrorMessage(err, '查询教材库失败'), icon: 'none' })
      })
  },

  // 清掉上一次扫码填进来的内容（书名、价格、课程标签、封面、ISBN、教材 ID）。
  // 用户自己填的描述、片区、配送标签保留。
  clearScanFields() {
    const form = emptyForm()
    form.description = this.data.form.description
    form.districtIndex = this.data.form.districtIndex
    form.pickupNotes = (this.data.form.pickupNotes || []).slice()
    this.setData({
      form: form,
      pickupOptions: buildPickupOptions(form.pickupNotes),
      errors: { title: '', price: '' },
      matchedBook: null,
      rememberCustom: false,
      customPublisher: ''
    })
  },

  fillFromTextbook(book, isbn) {
    const categoryIndex = CATEGORY_LIST.indexOf(book.category)
    this.setData({
      scanState: 'matched',
      matchedBook: Object.assign({}, book, { referencePriceText: formatPrice(book.referencePrice) }),
      'form.title': bookTitle(book),
      'form.price': formatPrice(book.referencePrice),
      'form.categoryIndex': categoryIndex >= 0 ? categoryIndex : 0,
      'form.courseTagsText': (book.courses || []).join(' '),
      'form.images': book.cover ? [{ path: book.cover }] : [],
      'form.isbn13': isbn,
      'form.isbnText': formatIsbn(isbn),
      'form.textbookId': book.id,
      'errors.title': '',
      'errors.price': ''
    })
  },

  onRememberChange(e) {
    this.setData({ rememberCustom: e.detail.value.indexOf('1') !== -1 })
  },

  onCustomPublisherInput(e) {
    this.setData({ customPublisher: e.detail.value })
  },

  /* ---------- 表单 ---------- */

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field
    const update = {}
    update['form.' + field] = e.detail.value
    if (field === 'title' || field === 'price') {
      update['errors.' + field] = ''
    }
    this.setData(update)
  },

  // 离开输入框时把价格整理成最多两位小数
  onFieldBlur(e) {
    if (e.currentTarget.dataset.field !== 'price') return
    const value = Number(this.data.form.price)
    if (isFinite(value) && value > 0) {
      this.setData({ 'form.price': formatPrice(value) })
    }
  },

  onPickerChange(e) {
    const field = e.currentTarget.dataset.field
    const update = {}
    update['form.' + field] = Number(e.detail.value)
    this.setData(update)
  },

  onPickupTap(e) {
    const value = e.currentTarget.dataset.value
    const current = (this.data.form.pickupNotes || []).slice()
    const idx = current.indexOf(value)
    if (idx >= 0) current.splice(idx, 1)
    else current.push(value)
    this.setData({
      'form.pickupNotes': current,
      pickupOptions: buildPickupOptions(current)
    })
  },

  onAddImage() {
    const remain = MAX_GOODS_IMAGES - this.data.form.images.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['original', 'compressed'],
      sourceType: ['album', 'camera']
    })
      .then((res) => Promise.all(res.tempFiles.map(function (file) { return compress(file.tempFilePath) })))
      .then((paths) => Promise.all(paths.map(persist)))
      .then((results) => {
        const images = this.data.form.images.concat(results.map(function (item) { return { path: item.path } }))
        this.setData({ 'form.images': images.slice(0, MAX_GOODS_IMAGES) })
        if (results.some(function (item) { return !item.saved })) {
          wx.showToast({ title: '图片未能长期保存，重新打开后可能无法显示', icon: 'none' })
        }
      })
      .catch((err) => {
        if (!isCancelError(err)) {
          wx.showToast({ title: toErrorMessage(err, '选择图片失败'), icon: 'none' })
        }
      })
  },

  onRemoveImage(e) {
    const index = e.currentTarget.dataset.index
    const images = this.data.form.images.slice()
    images.splice(index, 1)
    this.setData({ 'form.images': images })
  },

  // 校验通过返回草稿对象，否则返回 null 并把错误写进 errors
  buildDraft() {
    const form = this.data.form
    const errors = { title: '', price: '' }
    const title = String(form.title || '').trim()
    const price = Number(form.price)
    if (!title) errors.title = '请填写标题'
    if (!form.price || !isFinite(price) || price <= 0) errors.price = '请填写大于 0 的价格'
    if (errors.title || errors.price) {
      this.setData({ errors: errors })
      wx.showToast({ title: errors.title || errors.price, icon: 'none' })
      return null
    }
    const category = CATEGORY_LIST[form.categoryIndex] || CATEGORY_LIST[0]
    const images = form.images.length
      ? form.images.map(function (item) { return item.path })
      : [DEFAULT_COVER]
    return {
      title: title,
      description: String(form.description || '').trim(),
      price: Math.round(price * 100) / 100,
      condition: CONDITIONS[form.conditionIndex] || CONDITIONS[0],
      category: category,
      district: DISTRICT_LIST[form.districtIndex] || DISTRICT_LIST[0],
      pickupNotes: (form.pickupNotes || []).slice(),
      pickupNote: (form.pickupNotes || []).join(' · '),
      images: images,
      courseTags: String(form.courseTagsText || '').split(/[\s,，、]+/).filter(Boolean),
      isbn13: form.isbn13,
      textbookId: form.textbookId
    }
  },

  onSubmit() {
    // 防重复提交：弹窗确认中或提交中直接忽略
    if (this.confirming || this.data.submitting) return
    const draft = this.buildDraft()
    if (!draft) return

    this.confirming = true
    wx.showModal({
      title: '确认发布',
      content: '确定发布《' + draft.title + '》（¥' + formatPrice(draft.price) + '）吗？',
      confirmText: '确认发布',
      cancelText: '取消',
      success: (res) => {
        this.confirming = false
        if (res.confirm) this.submitDraft(draft)
      },
      fail: () => {
        this.confirming = false
      }
    })
  },

  submitDraft(draft) {
    if (this.data.submitting) return
    this.setData({ submitting: true })
    wx.showLoading({ title: '发布中', mask: true })

    const form = this.data.form
    const remember = this.data.mode === 'scan' &&
      this.data.scanState === 'unmatched' &&
      this.data.rememberCustom &&
      !!form.isbn13
    const customBook = {
      isbn13: form.isbn13,
      title: draft.title,
      publisher: String(this.data.customPublisher || '').trim(),
      referencePrice: draft.price
    }

    // 未命中的教材先写进本地词典；写失败不挡发布
    const dictionary = remember
      ? dataService.addCustomTextbook(customBook).then(function () { return true }, function () { return false })
      : Promise.resolve(false)

    dictionary
      .then((saved) => dataService.publishGoods(draft).then(function (goods) {
        return { goods: goods, saved: saved }
      }))
      .then((res) => {
        wx.hideLoading()
        this.resetAfterPublish()
        const lines = ['《' + res.goods.title + '》已上架']
        if (remember && !res.saved) lines.push('未能存入本地教材词典，不影响本次发布')
        this.setData({
          submitting: false,
          resultSheet: { title: '发布成功', lines: lines }
        })
      })
      .catch((err) => {
        wx.hideLoading()
        this.setData({ submitting: false })
        wx.showToast({ title: toErrorMessage(err, '发布失败，请重试'), icon: 'none' })
      })
  },

  resetAfterPublish() {
    this.setData({
      form: emptyForm(),
      pickupOptions: buildPickupOptions([]),
      errors: { title: '', price: '' },
      scanState: 'idle',
      scanMessage: '',
      matchedBook: null,
      rememberCustom: false,
      customPublisher: ''
    })
  },

  /* ---------- 批量发教材 ---------- */

  // 当前用户已在售的教材键集合：{ 'id:<textbookId>': true, 'isbn:<isbn13>': true }
  fetchListed() {
    if (!this.userId) {
      this.listed = {}
      return Promise.resolve({})
    }
    return dataService.listGoods({ sellerId: this.userId, status: 'on_sale', pageSize: 200 })
      .then((res) => {
        const keys = {}
        ;(res.items || []).forEach(function (goods) {
          if (goods.textbookId) keys['id:' + goods.textbookId] = true
          if (goods.isbn13) keys['isbn:' + goods.isbn13] = true
        })
        this.listed = keys
        return keys
      })
  },

  loadBatchBooks() {
    const reqId = ++this.batchReqId
    const batch = this.data.batch
    this.setData({ 'batch.loading': true, 'batch.error': '' })
    dataService.listTextbooks({ major: MAJORS[batch.majorIndex], grade: GRADES[batch.gradeIndex] })
      .then((books) => {
        if (reqId !== this.batchReqId) return
        const rows = toBatchRows(books)
        const listed = this.listed || {}
        rows.forEach(function (row) {
          row.listed = !!(listed['id:' + row.id] || (row.isbn13 && listed['isbn:' + row.isbn13]))
        })
        this.setData({ 'batch.loading': false, 'batch.books': rows, selectedCount: 0 })
      })
      .catch((err) => {
        if (reqId !== this.batchReqId) return
        this.setData({ 'batch.loading': false, 'batch.error': toErrorMessage(err, '教材加载失败') })
      })
  },

  onBatchRetry() {
    this.loadBatchBooks()
  },

  onBatchSettingChange(e) {
    const field = e.currentTarget.dataset.field
    const update = {}
    update['batch.' + field] = Number(e.detail.value)
    this.setData(update)
    if (field === 'majorIndex' || field === 'gradeIndex') this.loadBatchBooks()
  },

  onBatchToggle(e) {
    const index = e.currentTarget.dataset.index
    const key = 'batch.books[' + index + '].selected'
    const selected = !this.data.batch.books[index].selected
    this.setData({ [key]: selected })
    this.setData({ selectedCount: this.data.selectedCount + (selected ? 1 : -1) })
  },

  onBatchPrice(e) {
    const index = e.currentTarget.dataset.index
    this.setData({ ['batch.books[' + index + '].priceText']: e.detail.value })
  },

  onBatchClear() {
    const books = this.data.batch.books.map(function (book) {
      return Object.assign({}, book, { selected: false })
    })
    this.setData({ 'batch.books': books, selectedCount: 0 })
  },

  onBatchSubmit() {
    // 防重复提交
    if (this.confirming || this.data.batch.submitting) return
    const batch = this.data.batch
    const selected = batch.books.filter(function (book) { return book.selected })
    if (!selected.length) return

    const invalid = selected.filter(function (book) {
      const price = Number(book.priceText)
      return !book.priceText || !isFinite(price) || price <= 0
    })
    if (invalid.length) {
      wx.showToast({ title: '请填写《' + invalid[0].title + '》的价格', icon: 'none' })
      return
    }

    const condition = CONDITIONS[batch.conditionIndex] || CONDITIONS[0]
    const district = DISTRICT_LIST[batch.districtIndex] || DISTRICT_LIST[0]
    const drafts = selected.map(function (book) {
      return {
        title: bookTitle(book),
        description: '',
        price: Math.round(Number(book.priceText) * 100) / 100,
        condition: condition,
        category: '教材资料',
        district: district,
        pickupNotes: [],
        pickupNote: '',
        images: [book.cover || DEFAULT_COVER],
        courseTags: book.courses || [],
        isbn13: book.isbn13 || '',
        textbookId: book.id
      }
    })

    this.confirming = true
    wx.showModal({
      title: '确认发布',
      content: '确定批量发布已选的 ' + drafts.length + ' 本教材吗？',
      confirmText: '确认发布',
      cancelText: '取消',
      success: (res) => {
        this.confirming = false
        if (res.confirm) this.submitBatchDrafts(drafts)
      },
      fail: () => {
        this.confirming = false
      }
    })
  },

  submitBatchDrafts(drafts) {
    if (this.data.batch.submitting) return
    this.setData({ 'batch.submitting': true })
    wx.showLoading({ title: '发布中', mask: true })
    dataService.publishBatch(drafts)
      .then((res) => {
        wx.hideLoading()
        const created = res.created || []
        const skipped = res.skipped || []
        this.setData({ 'batch.submitting': false })
        // 以数据层为准重新标记“已在售”，再刷新教材列表
        this.fetchListed()
          .catch(function () {})
          .then(() => this.loadBatchBooks())

        const lines = ['成功发布 ' + created.length + ' 件']
        if (skipped.length) lines.push('跳过 ' + skipped.length + ' 件：你已有同一本教材在售')
        if (!created.length && !skipped.length) lines.push('没有可发布的教材')
        this.setData({ resultSheet: { title: created.length ? '批量发布完成' : '没有发布新商品', lines: lines } })
      })
      .catch((err) => {
        wx.hideLoading()
        this.setData({ 'batch.submitting': false })
        wx.showToast({ title: toErrorMessage(err, '批量发布失败，请重试'), icon: 'none' })
      })
  },

  /* ---------- 结果弹层 ---------- */

  onCloseResult() {
    this.setData({ resultSheet: null })
  }
})
