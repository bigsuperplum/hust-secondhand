# dataService 与后端接口契约

页面只通过 `services/dataService.js` 读写数据，不直接修改 `data/mockData.js`，也不直接调用 `wx.setStorageSync` 或 `wx.request`。
所有方法返回 Promise，失败时 reject，页面负责提示。

- 运行模式：
  - `remote`（默认）：启动 `node tools/preview/server.js`（挂载 `/api/*`）或独立 `node server/index.js`（`http://127.0.0.1:3000`）时，通过 `wx.request` 调用真实后端并持久化到 `server/data/db.json`。
  - `local`（降级）：在 Node 无服务环境或未启动后端时，自动退回到本地缓存/内存存储。

## 1. 初始化与运行模式

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `init()` | `Promise<void>` | 幂等。探测 `/api/health` 决定 `remote` 或 `local` 模式，并恢复/建立会话 |
| `getMode()` | `'remote' \| 'local'` | 当前运行模式 |

## 2. 用户、鉴权与管理员权限

User 字段：`id / username / nickname / avatar / wechat / qq / major / grade / role / isAdmin / isVerified / campusEmail / verifiedAt`。
`major`、`grade` 为个人资料与发布页“批量发教材”的默认选项。

| 方法 | 后端路由 | 返回 | 说明 |
| --- | --- | --- | --- |
| `getUser()` | `GET /api/auth/me` | `Promise<User \| null>` | 未登录返回 `null` |
| `isLoggedIn()` | — | `Promise<boolean>` | 是否已登录 |
| `register(input)` | `POST /api/auth/register` | `Promise<User>` | 注册新普通账号（`isAdmin: false`）并签发 Token |
| `login(username, password)` | `POST /api/auth/login` | `Promise<User>` | 账号密码登录并保存 Token |
| `wxLogin()` | `POST /api/auth/wx-login` | `Promise<User>` | 调用 `wx.login()` 换取会话 Token |
| `logout()` | `POST /api/auth/logout` | `Promise<void>` | 服务端失效 Token 并清除本地登录态 |
| `switchDemoRole(role)` | `POST /api/auth/demo` | `Promise<User>` | 仅开发/演示模式有效，切换 `'user'` / `'admin'` |
| `updateUser(patch)` | `PATCH /api/users/me` | `Promise<User>` | 仅允许修改 `nickname / avatar / wechat / qq / major / grade`，严禁自提 `role / isAdmin / isVerified` |
| `sendVerifyCode(email)` | `POST /api/verify/send-code` | `Promise<{ ok, email, expiresIn, cooldown, devCode? }>` | 校验 `@hust.edu.cn`、60 秒同邮箱限流、后端生成 6 位验证码 |
| `confirmVerifyCode(email, code)` | `POST /api/verify/confirm` | `Promise<User>` | 后端校验验证码与邮箱并持久化 `isVerified` |
| `getAdminSampleIsbns()` | `GET /api/admin/sample-isbns` | `Promise<Array<{ label, code }>>` | 仅管理员可调用（普通用户返回 `403`），供发布页“模拟扫码填入”使用 |

## 3. 商品

### Goods 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 唯一 ID |
| `sellerId` | string | 卖家用户 ID（由服务端从登录态写入） |
| `sellerName` | string | 卖家昵称（发布时快照） |
| `sellerAvatar` | string | 卖家头像路径 |
| `sellerContact` | `{ wechat: string, qq: string }` | 发布时从当前用户设置快照 |
| `isVerified` | boolean | 卖家是否已通过校园认证（发布时快照） |
| `title` | string | 标题 |
| `description` | string | 描述 |
| `price` | number | 价格（元） |
| `condition` | string | 成色，取值见 `CONDITIONS` |
| `category` | string | 分类，取值见 `CATEGORIES`（不含“全部”） |
| `district` | string | 片区，取值限定为 `紫菘 / 韵苑 / 西区 / 东区 / 南区` |
| `pickupNotes` | string[] | 配送标签数组（可多选，取值见 `PICKUP_NOTES`） |
| `pickupNote` | string | 兼容字段，由 `pickupNotes` 以 `' · '` 拼接生成 |
| `images` | string[] | 图片路径 |
| `courseTags` | string[] | 课程标签 |
| `isbn13` | string | 教材 ISBN，非教材为空串 |
| `textbookId` | string | 来自教材字典时填教材 `id`，否则为空串 |
| `status` | `'on_sale' \| 'sold'` | 状态 |
| `createdAt` | number | 发布时间戳（毫秒） |

### 方法

| 方法 | 后端路由 | 返回 | 说明 |
| --- | --- | --- | --- |
| `listGoods(query)` | `GET /api/goods` | `Promise<{ items: Goods[], total: number, hasMore: boolean }>` | 支持 `keyword / district / category / status / sellerId / sort / page / pageSize` |
| `getGoods(id)` | `GET /api/goods/:id` | `Promise<Goods \| null>` | 不存在或已删除返回 `null` |
| `publishGoods(draft)` | `POST /api/goods` | `Promise<Goods>` | 需登录；后端校验标题、价格与合法片区 |
| `publishBatch(drafts)` | `POST /api/goods/batch` | `Promise<{ created: Goods[], skipped: Draft[] }>` | 需登录；按当前用户在售教材去重 |
| `updateGoods(id, patch)` | `PATCH /api/goods/:id` | `Promise<Goods \| null>` | 需登录；仅卖家本人或管理员可改状态 |
| `deleteGoods(id)` | `DELETE /api/goods/:id` | `Promise<boolean>` | 需登录；仅卖家本人或管理员可删除，同时清理收藏 |

## 4. 收藏与搜索历史（按账号隔离）

| 方法 | 后端路由 | 返回 | 说明 |
| --- | --- | --- | --- |
| `toggleFavorite(goodsId)` | `POST /api/favorites/toggle` | `Promise<boolean>` | 需登录，返回切换后的收藏状态 |
| `isFavorite(goodsId)` | `GET /api/favorites/:goodsId` | `Promise<boolean>` | 未登录返回 `false` |
| `listFavorites()` | `GET /api/favorites` | `Promise<Goods[]>` | 按收藏时间倒序，未登录返回 `[]` |
| `getSearchHistory()` | `GET /api/search-history` | `Promise<string[]>` | 最近在前，最多 `MAX_SEARCH_HISTORY` 条 |
| `addSearchHistory(keyword)` | `POST /api/search-history` | `Promise<string[]>` | 空串忽略，去重并移到最前 |
| `clearSearchHistory()` | `DELETE /api/search-history` | `Promise<void>` | 清空当前账号搜索历史 |

## 5. 教材与联想

| 方法 | 后端路由 | 返回 | 说明 |
| --- | --- | --- | --- |
| `findTextbookByIsbn(isbn)` | `GET /api/textbooks/isbn/:isbn` | `Promise<Textbook \| null>` | 清洗 ISBN（含 ISBN-10 转 13）后查询字典与自建词典 |
| `listTextbooks({ major, grade })` | `GET /api/textbooks` | `Promise<Textbook[]>` | 供发布页“批量发教材”按专业/年级筛选 |
| `addCustomTextbook(input)` | `POST /api/textbooks/custom` | `Promise<Textbook>` | 需登录；写入持久化自建教材词典 |
| `suggest(keyword)` | `GET /api/suggest` | `Promise<{ textbooks: Textbook[], goods: Goods[] }>` | 各最多 5 条，与正式搜索共用标准化与评分算法 |
