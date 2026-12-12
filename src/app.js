const dataService = require('./services/dataService.js')

App({
  globalData: {
    ready: false,
    initError: ''
  },

  onLaunch() {
    // 数据层初始化（首次启动把 mock 数据写入本地缓存）；页面里也会 await dataService.init()，幂等
    dataService.init().then(() => {
      this.globalData.ready = true
    }).catch((err) => {
      this.globalData.initError = err && err.message ? err.message : String(err)
      console.error('[app] 数据初始化失败', err)
    })
  },

  onShow() {},

  onError(err) {
    console.error('[app] 未捕获错误', err)
  }
})
