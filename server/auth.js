'use strict'
// 认证与安全辅助：密码加盐哈希（scrypt）、随机会话令牌、6 位验证码与字段校验。

const crypto = require('crypto')
const { CAMPUS_EMAIL_SUFFIX, MAJORS, GRADES } = require('../data/constants.js')

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/
const WECHAT_RE = /^[A-Za-z_][A-Za-z0-9_-]{5,19}$/
const QQ_RE = /^\d{5,12}$/
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@hust\.edu\.cn$/i
const CODE_RE = /^\d{6}$/
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

function hashPassword(password) {
  const raw = String(password || '')
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(raw, salt, 32).toString('hex')
  return 'scrypt$' + salt + '$' + derived
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const salt = parts[1]
  const expected = Buffer.from(parts[2], 'hex')
  if (!expected.length) return false
  const actual = crypto.scryptSync(String(password || ''), salt, expected.length)
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex')
}

function generateVerifyCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0')
}

function sanitizeUser(user) {
  if (!user) return null
  const isAdmin = user.role === 'admin' || user.isAdmin === true
  return {
    id: user.id,
    username: user.username || '',
    nickname: user.nickname || '未命名',
    avatar: user.avatar || '/images/avatars/avatar-1.png',
    wechat: user.wechat || '',
    qq: user.qq || '',
    major: user.major || MAJORS[0],
    grade: user.grade || GRADES[0],
    role: isAdmin ? 'admin' : 'user',
    isAdmin: isAdmin,
    isVerified: !!user.isVerified,
    campusEmail: user.campusEmail || '',
    verifiedAt: user.verifiedAt || 0
  }
}

function validateUsername(value) {
  const s = String(value || '').trim()
  if (!USERNAME_RE.test(s)) return '用户名须为 3 到 20 位字母、数字或下划线'
  return ''
}

function validatePassword(value) {
  const s = String(value || '')
  if (s.length < 6 || s.length > 64) return '密码长度须为 6 到 64 位'
  return ''
}

function validateProfilePatch(patch) {
  const src = patch && typeof patch === 'object' ? patch : {}
  const clean = {}
  if (Object.prototype.hasOwnProperty.call(src, 'nickname')) {
    const nickname = String(src.nickname || '').trim()
    if (!nickname) return { error: '昵称不能为空' }
    if (nickname.length > 16) return { error: '昵称不能超过 16 个字' }
    clean.nickname = nickname
  }
  if (Object.prototype.hasOwnProperty.call(src, 'avatar')) {
    const avatar = String(src.avatar || '').trim()
    if (avatar.length > 256) return { error: '头像路径过长' }
    clean.avatar = avatar
  }
  if (Object.prototype.hasOwnProperty.call(src, 'wechat')) {
    const wechat = String(src.wechat || '').trim()
    if (wechat && !WECHAT_RE.test(wechat)) return { error: '微信号须以字母或下划线开头，共 6 到 20 位' }
    clean.wechat = wechat
  }
  if (Object.prototype.hasOwnProperty.call(src, 'qq')) {
    const qq = String(src.qq || '').trim()
    if (qq && !QQ_RE.test(qq)) return { error: 'QQ 号应为 5 到 12 位数字' }
    clean.qq = qq
  }
  if (Object.prototype.hasOwnProperty.call(src, 'major')) {
    const major = String(src.major || '').trim()
    if (MAJORS.indexOf(major) === -1) return { error: '不支持的专业选项' }
    clean.major = major
  }
  if (Object.prototype.hasOwnProperty.call(src, 'grade')) {
    const grade = String(src.grade || '').trim()
    if (GRADES.indexOf(grade) === -1) return { error: '不支持的年级选项' }
    clean.grade = grade
  }
  return { clean: clean }
}

function validateCampusEmail(email) {
  const s = String(email || '').trim()
  if (!EMAIL_RE.test(s)) return '请输入以' + CAMPUS_EMAIL_SUFFIX + '结尾的校园邮箱'
  return ''
}

function validateVerifyCode(code) {
  const s = String(code || '').trim()
  if (!CODE_RE.test(s)) return '请输入 6 位数字验证码'
  return ''
}

module.exports = {
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  generateToken,
  generateVerifyCode,
  sanitizeUser,
  validateUsername,
  validatePassword,
  validateProfilePatch,
  validateCampusEmail,
  validateVerifyCode
}
