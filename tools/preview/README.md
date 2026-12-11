# 小程序浏览器预览器

把 `app.json` 里声明的页面编译成一个网页，在浏览器里模拟微信小程序运行环境。没有安装微信开发者工具时，用它看页面、调交互。

这是开发用的模拟环境，不是微信客户端；真实效果以微信开发者工具为准。预览器只在 `tools/preview/` 下，不会打进小程序包。

## 启动

```
node tools/preview/server.js
```

然后打开 <http://127.0.0.1:5173/>。需要 Node 22 或更高版本，不依赖第三方包。

| 参数 | 作用 |
| --- | --- |
| `--port 5173` | 端口。默认 5173，被占用时自动顺延；显式指定后不再顺延 |
| `--host 127.0.0.1` | 监听地址。默认只监听本机；改成其他地址后不再校验请求的 Host |
| `--no-watch` | 不监听文件改动 |

保存文件后页面自动刷新：样式改动只换样式表，脚本、模板、配置改动整页重载并停在原来的页面。

## 右侧面板

- **页面**：直接跳到某个页面（三个 tab 页和三个非 tab 页）
- **刷新页面 / 触发下拉刷新 / 重置演示数据**
- **运行错误**：页面脚本抛出的异常列在这里
- 当前页面与页面栈深度

## 自动化验证

| 命令 | 验证内容 |
| --- | --- |
| `node tools/preview/selftest.js` | 服务端：模板解析、样式编译、模块打包、HTTP 安全、热重载 |
| `node tools/preview/smoke.js` | 浏览器：无头 Chrome 把六个页面按验收流程走一遍 |
| `node tools/check-data-layer.js` | 数据层 |

`smoke.js` 需要本机有 Chrome 或 Edge（可用环境变量 `CHROME_PATH` 指定路径）。截图写到系统临时目录下的 `hust-preview-shots`，用 `--shots <目录>` 换位置。测试不改动项目里的任何文件。

## 预览环境与微信不一样的地方

- 扫码没有摄像头：点“扫码识别 ISBN”后直接输入条码，或用页面上的“模拟扫码填入”。
- 选图用电脑里的图片或内置示例图，压缩步骤直接跳过。
- 存图片（`getFileSystemManager().saveFile`）只记录调用，不真的存文件；页面拿到的长期路径和临时路径相同。
- 从电脑选的照片地址在刷新页面后会失效，演示时建议用内置示例图片。
- 转发按钮只弹出一张卡片，不会真的转发。
- 下拉刷新：在触摸屏上按住页面顶部往下拖，或点右侧的“触发下拉刷新”。
- 数据存在浏览器的 localStorage 里，刷新不丢；“重置演示数据”恢复初始状态。
- 没有后端：`wx.request`、`wx.uploadFile`、`wx.downloadFile` 一律失败。
- 页面里 `position: fixed` 的元素相对手机框里的页面区域定位。
- `wx.getSystemInfoSync()` 等接口返回按手机框尺寸算出的预览值。

## 不支持的语法

- 自定义组件（`Component()`）
- WXS、`import` / `include` 模板
- `createSelectorQuery`、`IntersectionObserver` 的真实行为
- 动画 API
- 文件系统只模拟了 `saveFile`

项目目前没有用到这些。

## 目录

| 文件 | 作用 |
| --- | --- |
| `server.js` | 编译项目，提供 HTTP 服务和热重载 |
| `wxml.js` / `wxss.js` | WXML 解析；WXSS 编译（rpx、标签选择器、`@import`、`placeholder-class`） |
| `runtime/render.js` | 浏览器端渲染与事件 |
| `runtime/shell.js` | `wx` 接口模拟、页面栈与路由、tabBar、导航栏 |
| `runtime/ui.js` | toast、modal、动作面板、图片预览、扫码、选图 |
| `runtime/index.html` | 手机外壳与右侧面板 |
| `selftest.js` / `smoke.js` | 自动化验证 |
