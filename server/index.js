'use strict'
// 独立后端 API 服务入口：node server/index.js [--port 3000] [--host 127.0.0.1] [--db path]
// 零外部依赖，供微信小程序（wx.request）与本地联调使用。

const http = require('http')
const path = require('path')
const { createApiApp } = require('./app.js')

function parseArgs(argv) {
  const args = {
    port: parseInt(process.env.API_PORT || '3000', 10) || 3000,
    host: process.env.API_HOST || '127.0.0.1',
    dbPath: process.env.DB_PATH || '',
    help: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--port' && argv[i + 1]) args.port = parseInt(argv[++i], 10) || 0
    else if (a === '--host' && argv[i + 1]) args.host = argv[++i]
    else if (a === '--db' && argv[i + 1]) args.dbPath = path.resolve(argv[++i])
    else if (a === '--help' || a === '-h') args.help = true
  }
  return args
}

function createApiServer(options) {
  const api = createApiApp(options)
  const server = http.createServer(function (req, res) {
    api.handle(req, res)
  })
  return { server: server, api: api }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法：node server/index.js [--port 3000] [--host 127.0.0.1] [--db server/data/db.json]')
    return
  }
  const { server, api } = createApiServer({ dbPath: args.dbPath || undefined })
  server.listen(args.port, args.host, function () {
    const addr = server.address()
    const host = args.host === '0.0.0.0' || args.host === '::' ? '127.0.0.1' : args.host
    console.log('后端 API 已启动：http://' + host + ':' + addr.port + '/api/health')
    console.log('数据文件：' + api.store.dbPath)
    console.log('演示账号：普通用户 xiaolin / 123456，管理员 admin / admin123')
    console.log('按 Ctrl+C 停止。')
  })
}

if (require.main === module) {
  main()
}

module.exports = { createApiServer }
