const dataService = require('../../services/dataService.js')
const { CAMPUS_EMAIL_SUFFIX } = require('../../data/constants.js')
const { toErrorMessage } = require('../../utils/error.js')

const COUNTDOWN_SECONDS = 60
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@hust\.edu\.cn$/i
const CODE_PATTERN = /^\d{6}$/

Page({
  data: {
    loading: true,
    loggedIn: true,
    error: '',
    verified: false,
    campusEmail: '',
    emailSuffix: CAMPUS_EMAIL_SUFFIX,
    email: '',
    code: '',
    codeSent: false,
    demoCode: '',
    countdown: 0,
    sending: false,
    verifying: false,
    errors: { email: '', code: '' }
  },

  onLoad() {
    this.timer = null
    this.sentTo = ''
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
        if (!user) {
          this.setData({ loading: false, loggedIn: false, verified: false })
          return
        }
        const verified = !!user.isVerified
        this.setData({
          loading: false,
          loggedIn: true,
          verified: verified,
          campusEmail: user.campusEmail || '',
          email: user.campusEmail || ''
        })
      })
      .catch((err) => {
        this.setData({ loading: false, error: toErrorMessage(err, '加载失败，请重试') })
      })
  },

  onRetry() {
    this.load()
  },

  onGoProfile() {
    wx.switchTab({ url: '/pages/profile/profile' })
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

  // 向后端请求生成校园邮箱验证码，并启动 60 秒倒计时
  onSendCode() {
    if (this.data.sending || this.data.countdown > 0) return
    const email = String(this.data.email || '').trim()
    if (!EMAIL_PATTERN.test(email)) {
      this.setData({ 'errors.email': '请输入以' + CAMPUS_EMAIL_SUFFIX + '结尾的校园邮箱' })
      return
    }

    this.setData({ sending: true, 'errors.email': '', 'errors.code': '' })
    dataService.sendVerifyCode(email)
      .then((res) => {
        this.sentTo = (res && res.email) || email
        const devCode = res && res.devCode ? String(res.devCode) : ''
        this.setData({
          sending: false,
          codeSent: true,
          demoCode: devCode,
          code: '',
          'errors.code': '',
          'errors.email': ''
        })
        this.startCountdown((res && res.cooldown) || COUNTDOWN_SECONDS)
        wx.showToast({ title: devCode ? '验证码已生成（调试回显）' : '验证码已发送，请查收邮件', icon: 'none' })
      })
      .catch((err) => {
        this.setData({ sending: false })
        const message = toErrorMessage(err, '获取验证码失败，请重试')
        this.setData({ 'errors.email': message })
      })
  },

  startCountdown(seconds) {
    this.stopCountdown()
    const total = Number(seconds) > 0 ? Number(seconds) : COUNTDOWN_SECONDS
    this.deadline = Date.now() + total * 1000
    this.setData({ countdown: total })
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
    dataService.confirmVerifyCode(email, code)
      .then((user) => {
        this.stopCountdown()
        this.setData({
          verifying: false,
          verified: true,
          campusEmail: (user && user.campusEmail) || this.sentTo,
          countdown: 0,
          codeSent: false,
          demoCode: ''
        })
        wx.showToast({ title: '认证成功', icon: 'success' })
      })
      .catch((err) => {
        this.setData({ verifying: false })
        if (err && err.code === 'EMAIL_CHANGED') {
          this.stopCountdown()
          this.setData({ countdown: 0, 'errors.code': toErrorMessage(err, '邮箱已修改，请重新获取验证码') })
          return
        }
        this.setData({ 'errors.code': toErrorMessage(err, '认证失败，请重试') })
      })
  }
})
