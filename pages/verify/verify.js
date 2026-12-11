const dataService = require('../../services/dataService.js')
const { CAMPUS_EMAIL_SUFFIX } = require('../../data/constants.js')
const { toErrorMessage } = require('../../utils/error.js')

const COUNTDOWN_SECONDS = 60
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@hust\.edu\.cn$/i
const CODE_PATTERN = /^\d{6}$/

Page({
  data: {
    loading: true,
    error: '',
    verified: false,
    campusEmail: '',
    emailSuffix: CAMPUS_EMAIL_SUFFIX,
    email: '',
    code: '',
    demoCode: '',
    countdown: 0,
    verifying: false,
    errors: { email: '', code: '' }
  },

  onLoad() {
    this.timer = null
    this.load()
  },

  onUnload() {
    this.stopCountdown()
  },

  // 定时器在小程序切到后台时会被挂起，回来时按截止时间重新算，不从挂起前的数字接着减
  onShow() {
    if (this.timer) this.tickCountdown()
  },

  load() {
    this.setData({ loading: true, error: '' })
    dataService.init()
      .then(() => dataService.getUser())
      .then((user) => {
        const verified = !!(user && user.isVerified)
        this.setData({
          loading: false,
          verified: verified,
          campusEmail: (user && user.campusEmail) || '',
          email: verified ? (user.campusEmail || '') : (user && user.campusEmail) || ''
        })
      })
      .catch((err) => {
        this.setData({ loading: false, error: toErrorMessage(err, '加载失败，请重试') })
      })
  },

  onRetry() {
    this.load()
  },

  onEmailInput(e) {
    this.setData({ email: e.detail.value, 'errors.email': '', 'errors.code': '' })
  },

  onEmailBlur() {
    this.setData({ email: String(this.data.email || '').trim() })
  },

  onCodeInput(e) {
    this.setData({ code: e.detail.value, 'errors.code': '' })
  },

  // 模拟发送：生成 6 位验证码直接显示在页面上，并开始 60 秒倒计时
  onSendCode() {
    const email = String(this.data.email || '').trim()
    if (!EMAIL_PATTERN.test(email)) {
      this.setData({ 'errors.email': '请输入以' + CAMPUS_EMAIL_SUFFIX + '结尾的校园邮箱' })
      return
    }
    if (this.data.countdown > 0) return

    let code = ''
    for (let i = 0; i < 6; i++) code += Math.floor(Math.random() * 10)
    this.sentTo = email
    this.setData({ demoCode: code, code: '', 'errors.code': '', 'errors.email': '' })
    this.startCountdown()
    wx.showToast({ title: '演示验证码已生成', icon: 'none' })
  },

  startCountdown() {
    this.stopCountdown()
    this.deadline = Date.now() + COUNTDOWN_SECONDS * 1000
    this.setData({ countdown: COUNTDOWN_SECONDS })
    this.timer = setInterval(() => this.tickCountdown(), 1000)
  },

  tickCountdown() {
    const left = Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000))
    if (left <= 0) this.stopCountdown()
    this.setData({ countdown: left })
  },

  stopCountdown() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  },

  onVerify() {
    if (this.data.verifying) return
    const code = String(this.data.code || '').trim()
    if (!CODE_PATTERN.test(code)) {
      this.setData({ 'errors.code': '请输入 6 位数字验证码' })
      return
    }
    if (code !== this.data.demoCode) {
      this.setData({ 'errors.code': '验证码不正确，请对照页面上的演示验证码' })
      return
    }
    // 邮箱地址不区分大小写：只把域名改成大写不算修改
    const email = String(this.data.email || '').trim()
    const sameEmail = !!this.sentTo && this.sentTo.toLowerCase() === email.toLowerCase()
    if (this.sentTo && !sameEmail) {
      // 验证码是发给旧邮箱的：倒计时立刻放开，让用户马上能给新邮箱重新获取
      this.stopCountdown()
      this.setData({ countdown: 0, 'errors.code': '邮箱已修改，请重新获取验证码' })
      return
    }

    this.setData({ verifying: true })
    dataService.updateUser({ isVerified: true, campusEmail: this.sentTo, verifiedAt: Date.now() })
      .then((user) => {
        this.stopCountdown()
        this.setData({
          verifying: false,
          verified: true,
          campusEmail: user.campusEmail || this.sentTo,
          countdown: 0,
          demoCode: ''
        })
        wx.showToast({ title: '认证成功', icon: 'success' })
      })
      .catch((err) => {
        this.setData({ verifying: false })
        wx.showToast({ title: toErrorMessage(err, '认证失败，请重试'), icon: 'none' })
      })
  }
})
