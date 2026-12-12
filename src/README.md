# 实现说明（`src/`）

本文档说明「喻园闲置」（华中科技大学校园二手交易微信小程序）的工程架构、核心模块实现、零成本检索算法、后端 API 与安全机制，以及自研浏览器预览器和自动化验证体系。

---

## 1. 技术选型与工程原则

- **零外部依赖全栈**：小程序端完全基于原生 **WXML + WXSS + CommonJS JavaScript**，后端与开发工具完全基于 **Node.js 22+ 内置模块**（`http`、`https`、`crypto`、`fs`、`path`），无 `node_modules`，克隆后即可运行。
- **单向数据边界**：所有页面仅通过 `services/dataService.js` 读写数据，不直接依赖 `data/mockData.js`，也不在页面层散落 `wx.request` 或 `wx.setStorageSync` 调用。
- **真机与离线兼容**：数据层自动探测后端可用性，在线走真实 HTTP REST API（`remote` 模式），离线或单机环境自动降级为本地存储（`local` 模式），两套模式对外保持完全一致的 Promise 接口契约。
- **包体受控**：小程序主包静态资源与源码合计约 **1.2 MB**，通过 `project.config.json` 的 `packOptions.ignore` 自动剔除 `server/`、`tools/`、`tests/`、`docs/` 及 `.md` 文件。

---

## 2. 目录结构与职责

| 路径 | 职责 |
| --- | --- |
| `app.js` / `app.json` / `app.wxss` | 小程序生命周期、6 页面路由与 3 Tab 配置、全局 CSS 变量与基础组件样式 |
| `styles/shared.wxss` | 首页与搜索页共用的筛选条、双列瀑布流卡片、骨架屏与模式 Tab 样式 |
| `pages/index/` | **广场首页**：顶部搜索入口、5 片区 + 4 分类 + 3 排序筛选、双列瀑布流、下拉刷新与触底分页 |
| `pages/search/` | **智能搜索页**：三态状态机（`idle` 历史/热门 → `suggest` 250ms 防抖联想 → `result` 筛选结果） |
| `pages/detail/` | **商品详情页**：轮播图与全屏预览、多配送标签胶囊、课程标签与 ISBN、收藏、联系卖家复制弹层、卖家操作 |
| `pages/publish/` | **三模式发布页**：扫码快发（管理员专属模拟扫码 + 未收录入词典）、批量发教材去重、手动发布、多选配送标签、二次确认弹窗与单按钮“好的”结果弹层 |
| `pages/profile/` | **个人中心页**：账号登录/注册/微信一键登录/切换账号/退出登录、资料与微信号/QQ 校验、联系方式双空预警、我的发布与收藏管理（含并发操作锁） |
| `pages/verify/` | **校园认证页**：`@hust.edu.cn` 邮箱校验、截止时间驱动的 60 秒倒计时（后台切回重算）、后端发码与核验 |
| `services/dataService.js` | 统一数据访问层：封装 `wx.request`、Bearer Token 会话、后端接口调用与本地降级实现 |
| `server/` | 零依赖 Node.js HTTP 后端：`auth.js`（密码哈希与校验）、`store.js`（原子写盘 JSON 持久化）、`app.js`（REST API 路由与鉴权）、`index.js`（独立服务入口） |
| `data/` | `constants.js`（枚举/片区/配送标签）、`textbookDict.js`（27 本华科高频教材词典，ISBN 经校验位核验）、`synonymMap.js`（校园缩写同义词）、`pinyinTable.js`（3755 常用汉字拼音首字母表）、`mockData.js`（种子数据） |
| `utils/` | `searchUtil.js`（加权检索）、`isbn.js`（ISBN-10/13 清洗与校验位）、`goodsView.js`（视图模型转换与瀑布流分列）、`format.js`（价格/相对时间/ISBN 格式化）、`debounce.js`、`error.js` |
| `images/` | 94 张脚本生成的扁平化 PNG 资源（教材封面、非教材商品图、详情图、头像、TabBar 与功能图标、空态插画），均经 PNG Chunk 检查无多余元数据 |
| `docs/data-service-contract.md` | 前后端与数据层完整接口契约 |
| `tools/` | `preview/`（自研小程序浏览器预览器 + 自测 + 无头 Chrome 烟测）、`check-backend.js`、`check-data-layer.js`、`gen_images.py`、`gen_pinyin_table.py` |

---

## 3. 核心模块实现细节

### 3.1 零成本多字段加权检索引擎（`utils/searchUtil.js`）

前后端共用同一套纯 JS 检索逻辑，保证实时联想（`suggest`）与正式搜索（`listGoods`）排序完全一致：

1. **输入标准化与多词拆分**：统一全半角、小写化、去除多余空白并拆分为多关键词（AND 语义，要求每个词均命中）。
2. **校园同义词与拼音首字母扩展**：
   - 基于 `data/pinyinTable.js`（覆盖 GB2312 一级 3755 汉字）实时生成任意商品标题的拼音首字母串；
   - 基于 `data/synonymMap.js` 展开校园高频缩写（如 `dw` → 大学物理/大物/物理学，`gs` → 高等数学/微积分，`xd` → 线性代数，`jw` → 计算机网络，`csapp` → 深入理解计算机系统）。
3. **分层加权评分**：
   - 标题精确/包含命中（最高权重） > 课程标签 / ISBN 命中 > 拼音首字母命中 > 同义词扩展命中 > 描述/片区/配送标签辅助命中；
   - 同分按发布时间倒序；已出商品自动排除出公开搜索结果。

### 3.2 ISBN 清洗与教材词典（`utils/isbn.js` + `data/textbookDict.js`）

- 自动剔除横杠和空格，支持 **ISBN-10 自动转换为标准 ISBN-13** 并执行模 10 校验位核验，拒绝普通 13 位商品条码（如 `692...`）。
- 扫码命中教材字典时自动回填书名、版次、参考价、分类、课程标签、封面与 `textbookId`。
- 扫码识别出合法但未收录的 ISBN 时，引导卖家手动补全并可勾选存入持久化自建教材词典（`POST /api/textbooks/custom`），后续扫码与搜索联想均可立即命中。
- 批量发布教材接口（`POST /api/goods/batch`）按「当前用户 + 在售 + 同 `textbookId` 或 `isbn13`」自动去重，返回 `{ created, skipped }` 并附带 `duplicateOf`。

### 3.3 零依赖 Node.js 后端与权限安全（`server/`）

- **密码与会话安全（`server/auth.js`）**：
  - 使用 `crypto.scryptSync` + 16 字节随机盐进行密码派生，校验使用 `crypto.timingSafeEqual` 防时序攻击；响应通过 `sanitizeUser` 剥离敏感字段。
  - 登录/注册签发 32 字节随机 Bearer Token，服务端持久化会话及 7 天有效期，退出登录立即失效。
  - 预留 `POST /api/auth/wx-login`，配置 `WX_APPID` 与 `WX_SECRET` 环境变量后自动请求微信 `jscode2session`。
- **防越权与管理员隔离（`server/app.js`）**：
  - `PATCH /api/users/me` 使用字段白名单，服务端强制忽略并阻断客户端提交的 `role`、`isAdmin`、`isVerified`。
  - `GET /api/admin/sample-isbns` 强制 `requireAdmin`（未登录 `401`、普通用户 `403`、管理员 `200`）；前端发布页同步按 `isAdmin` 控制“模拟扫码填入”按钮显隐，形成前后端双重隔离。
  - `PATCH /api/goods/:id` 与 `DELETE /api/goods/:id` 校验商品归属（仅卖家本人或管理员可操作，他人返回 `403`）。
  - 片区与配送标签在后端同样按 `data/constants.js` 白名单校验与过滤（片区限定 `紫菘 / 韵苑 / 西区 / 东区 / 南区`，配送标签限定 `可送宿舍楼下 / 教学楼顺路 / 食堂门口当面 / 仅限当面交易` 且支持不限数量多选）。
- **校园邮箱后端认证**：
  - `POST /api/verify/send-code` 校验 `@hust.edu.cn` 格式并对同邮箱实施 60 秒频控（`429`），修改邮箱时自动放开重发；
  - `POST /api/verify/confirm` 校验 5 分钟有效期、邮箱一致性（域名大小写不敏感，变更返回 `EMAIL_CHANGED`）与最多 5 次错误熔断，通过后持久化认证状态。
- **原子持久化（`server/store.js`）**：数据写入采用「临时文件 + `fs.renameSync`」原子替换 `server/data/db.json`，测试环境支持 `memoryOnly` 纯内存模式隔离运行。

### 3.4 关键交互边界处理

- **发布二次确认与结果弹层**：点击「发布」或「批量发布」先执行前端必填与数值校验，再弹出 `wx.showModal`（「确认发布」/「取消」），附带 `confirming` 防重复弹窗锁；提交成功后弹出仅保留单个「好的」按钮的结果弹层并重置表单与已选配送标签。
- **图片持久化降级**：`pages/publish/publish.js` 选图后依次执行 `wx.compressImage` 与 `wx.getFileSystemManager().saveFile`，任一步骤失败均降级保留原路径并给出清晰提示，不丢失已选图片。
- **个人中心并发操作锁**：`pages/profile/profile.js` 对「标记已出」「删除」「取消收藏」按商品 ID 加锁，防止快速连点导致重复弹窗或取消收藏后被反向重新收藏。
- **剪贴板降级**：详情页点击卖家微信号/QQ 号调用 `wx.setClipboardData`，复制失败时给出明确手动输入提示。

### 3.5 自研小程序浏览器预览器（`tools/preview/`）

为解决无微信开发者工具时的快速开发与自动化验收，项目内置零依赖浏览器预览器：

- `wxml.js` / `wxss.js`：解析原生 WXML 模板为 AST 并编译 WXSS（将 `rpx` 转换为基于手机框宽度的 `calc(N * var(--rpx))`，展开 `@import` 共享样式并隔离作用域）。
- `server.js`：实时构建 CommonJS 模块包，通过 `fs.watch`（80ms 去抖，忽略 `server/` 数据写入）以 SSE 推送增量样式更新（`css`）或整页重载（`reload`），并在同源 `/api/*` 自动挂载 `server/app.js`。
- `runtime/`：实现 `App` / `Page` / 页面栈 / TabBar / `wx.request` / `wx.login` / `wx.showModal` / `wx.showActionSheet` / `wx.chooseMedia` / `wx.scanCode` / `FileSystemManager.saveFile` 模拟与右侧调试面板。

---

## 4. 自动化测试与质量保障

所有测试脚本均为零外部依赖，可在仓库根目录或 `src/` 目录直接执行：

| 测试脚本 | 覆盖范围 |
| --- | --- |
| `node src/tools/check-backend.js` | 独立启动 HTTP 后端，验证注册/登录/登出/微信登录、防越权、管理员模拟扫码 403/200、校园认证频控与熔断、合法片区与多选配送标签、商品归属 403、账号数据隔离及重启持久化 |
| `node src/tools/check-data-layer.js` | 本地降级模式数据层、演示数据完整性、拼音与同义词检索、ISBN 校验、批量发布去重、排序分页与视图工具 |
| `node src/tools/preview/selftest.js` | WXML 解析、WXSS 编译、模块路径解析、HTTP 安全防护（路径穿越/隐藏目录/非本机 Host/非白名单方法）、SSE 增量热重载 |
| `node src/tools/preview/smoke.js` | 驱动本机无头 Chrome（CDP）走完 6 个页面全流程，验证前后端联调、管理员权限切换、多选配送标签、发布二次确认、单按钮“好的”弹层、表单校验、校园认证与热重载 |
| 微信开发者工具编译校验 | 已通过微信官方 `wcc.exe` / `wcsc.exe` 编译、打包体积检查（1.2 MB）及真实基础库 3.18.2 模拟器全页面零报错验证 |
