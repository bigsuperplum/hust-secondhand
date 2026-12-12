'use strict'

/**
 * 极简测试收集器，零依赖。
 *
 * 用法：
 *   const t = require('./harness')
 *   t.test('名称', () => { t.eq(actual, expected) })
 *   t.run()   // 返回 Promise<{ passed, failed }>，有失败时进程退出码为 1
 */

const tests = []
let current = null
let failures = 0

function test(name, fn) {
  tests.push({ name: name, fn: fn })
}

function fail(message) {
  failures++
  current.failed.push(message)
}

function show(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    return JSON.stringify(value)
  } catch (err) {
    return String(value)
  }
}

function ok(value, message) {
  if (!value) fail(message || '期望为真，实际为 ' + show(value))
}

function notOk(value, message) {
  if (value) fail(message || '期望为假，实际为 ' + show(value))
}

function eq(actual, expected, message) {
  if (actual !== expected) {
    fail((message || '不相等') + '：期望 ' + show(expected) + '，实际 ' + show(actual))
  }
}

function neq(actual, unexpected, message) {
  if (actual === unexpected) fail(message || '不应等于 ' + show(unexpected))
}

function deepEq(actual, expected, message) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) fail((message || '深度不相等') + '：期望 ' + b + '，实际 ' + a)
}

function includes(list, value, message) {
  if (!Array.isArray(list) || list.indexOf(value) === -1) {
    fail((message || '未包含') + ' ' + show(value) + '，实际 ' + show(list))
  }
}

function excludes(list, value, message) {
  if (Array.isArray(list) && list.indexOf(value) !== -1) {
    fail((message || '不应包含') + ' ' + show(value))
  }
}

function match(text, regex, message) {
  if (!regex.test(String(text))) fail((message || '不匹配') + ' ' + regex + '，实际 ' + show(text))
}

async function throws(fn, pattern, message) {
  let error = null
  try {
    await fn()
  } catch (err) {
    error = err
  }
  if (!error) {
    fail(message || '期望抛出异常，但没有')
    return
  }
  if (pattern && !pattern.test(String(error.message || error))) {
    fail((message || '异常信息不符') + '：期望匹配 ' + pattern + '，实际 ' + show(error.message || error))
  }
}

async function run() {
  let passed = 0
  const failedTests = []
  for (const item of tests) {
    current = { failed: [] }
    try {
      await item.fn()
    } catch (err) {
      current.failed.push('抛出异常：' + (err && err.stack ? err.stack : err))
    }
    if (current.failed.length) {
      failedTests.push({ name: item.name, messages: current.failed })
      console.log('  FAIL ' + item.name)
      current.failed.forEach(function (message) { console.log('       ' + message) })
    } else {
      passed++
      console.log('  ok   ' + item.name)
    }
  }
  console.log('\n' + passed + ' 通过，' + failedTests.length + ' 失败')
  return { passed: passed, failed: failedTests.length, failedTests: failedTests }
}

module.exports = {
  test: test,
  ok: ok,
  notOk: notOk,
  eq: eq,
  neq: neq,
  deepEq: deepEq,
  includes: includes,
  excludes: excludes,
  match: match,
  throws: throws,
  run: run
}
