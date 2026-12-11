# dataService 接口契约（页面 ↔ 数据层）

页面只通过 `services/dataService.js` 读写数据，不直接修改 `data/mockData.js`，也不直接调用 `wx.setStorageSync`。
所有接口返回 Promise（将来换成微信云开发时页面不用改）。失败时 reject，页面负责提示。

- 实现方：`services/dataService.js`（数据层维护）
- 调用方：`pages/**`、`app.wxss`（页面维护）

接口名或返回结构如需调整，改这份文件并通知对方，页面会跟着改。

## 1. 初始化

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `init()` | `Promise<void>` | 幂等。首次启动把 mock 数据写入本地缓存。页面 `onLoad` 里先 `await` 它 |

## 2. 商品

### Goods 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 唯一 ID，由 dataService 生成 |
| `sellerId` | string | 卖家 ID |
| `sellerName` | string | 卖家昵称 |
| `sellerAvatar` | string | 卖家头像路径 |
| `sellerContact` | `{ wechat: string, qq: string }` | 发布时从当前用户设置快照 |
| `isVerified` | boolean | 卖家是否已通过校园认证（发布时快照） |
| `title` | string | 标题 |
| `description` | string | 描述 |
| `price` | number | 价格（元） |
| `condition` | string | 成色，取值见 `data/constants.js` 的 `CONDITIONS` |
| `category` | string | 分类，取值见 `CATEGORIES`（不含“全部”） |
| `district` | string | 片区，取值见 `DISTRICTS`（不含“全部”） |
| `pickupNote` | string | 顺路标签，可为空串 |
| `images` | string[] | 图片路径，Mock 模式用 `/images/goods/...` 本地图 |
| `courseTags` | string[] | 课程标签 |
| `isbn13` | string | 教材 ISBN，非教材为空串 |
| `textbookId` | string | 来自教材字典时填教材 `id`，否则为空串（见下方说明） |
| `status` | `'on_sale' \| 'sold'` | 状态 |
| `createdAt` | number | 发布时间戳（毫秒） |

`textbookId` 是在提示词字段表之外加的一个字段。配书要按“专业 + 年级”找出教材，再找出这些教材的在售商品；
用教材 `id` 关联不依赖 ISBN（本地自建词典里的条目 ISBN 可能为空），所以教材类商品请都带上 `textbookId`。

### 方法

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `listGoods(query)` | `Promise<{ items: Goods[], total: number, hasMore: boolean }>` | 见下方 query |
| `getGoods(id)` | `Promise<Goods \| null>` | 不存在或已删除返回 `null` |
| `publishGoods(draft)` | `Promise<Goods>` | `draft` 只需给 `title / description / price / condition / category / district / pickupNote / images / courseTags / isbn13 / textbookId`；卖家字段由 dataService 从当前用户快照填充；生成唯一 `id`、`createdAt`、`status: 'on_sale'` |
| `publishBatch(drafts)` | `Promise<{ created: Goods[], skipped: Draft[] }>` | 与“当前用户 + 在售 + 同一本教材（`textbookId` 或非空 `isbn13` 相同）”已有商品重复的草稿进入 `skipped`（附带 `duplicateOf` 指向已有商品），其余创建；同一批里重复的草稿也只发一件 |
| `updateGoods(id, patch)` | `Promise<Goods \| null>` | 标记已出即 `updateGoods(id, { status: 'sold' })` |
| `deleteGoods(id)` | `Promise<boolean>` | 同时从收藏里移除 |

`listGoods` 的 query（全部可选）：

| 字段 | 说明 |
| --- | --- |
| `keyword` | 非空时走 `utils/searchUtil.js` 的加权检索 |
| `district` | 片区；不传或 `'全部'` = 不限 |
| `category` | 分类；不传或 `'全部'` = 不限 |
| `major` / `grade` | 配书过滤：只返回归属这两个条件下的教材的商品；任一为空 = 不限 |
| `status` | `'on_sale'`（默认）\| `'sold'` \| `'all'` |
| `sellerId` | 只看某个卖家的 |
| `sort` | `'relevance'`（默认；有 `keyword` 时按得分，没有时等同 `newest`）\| `'newest'` \| `'price_asc'` \| `'price_desc'` |
| `page` | 从 1 开始，默认 1 |
| `pageSize` | 默认 10 |

## 3. 收藏

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `toggleFavorite(goodsId)` | `Promise<boolean>` | 返回切换后的状态：`true` = 已收藏 |
| `isFavorite(goodsId)` | `Promise<boolean>` | |
| `listFavorites()` | `Promise<Goods[]>` | 按收藏时间倒序；已删除的商品不返回 |

## 4. 搜索历史

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `getSearchHistory()` | `Promise<string[]>` | 最近在前，最多 `MAX_SEARCH_HISTORY` 条 |
| `addSearchHistory(keyword)` | `Promise<string[]>` | 空串忽略；重复的移到最前；返回新列表 |
| `clearSearchHistory()` | `Promise<void>` | |

## 5. 用户与认证

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `getUser()` | `Promise<User>` | |
| `updateUser(patch)` | `Promise<User>` | 浅合并并持久化。认证通过后页面调用 `updateUser({ isVerified: true, campusEmail, verifiedAt })` |

User 字段：`id / nickname / avatar / wechat / qq / major / grade / isVerified / campusEmail / verifiedAt`。
`major`、`grade` 是配书页的默认选项。

## 6. 教材

教材字典字段按提示词：`id / isbn13 / title / edition / publisher / category / courses / majors / grades / referencePrice / priceSource / aliases / pinyinInitials`，另加 `cover`（封面图路径，如 `/images/goods/book-gaoshu-shang.png`）。

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `findTextbookByIsbn(isbn)` | `Promise<Textbook \| null>` | 先清洗（去横杠和空格、ISBN-10 转 13），字典和本地自建词典一起查 |
| `listTextbooks({ major, grade })` | `Promise<Textbook[]>` | 字典 + 自建；`major` / `grade` 任一为空 = 不限 |
| `addCustomTextbook({ isbn13, title, publisher, edition, referencePrice })` | `Promise<Textbook>` | 写入本地缓存词典。`category` 默认 `'教材资料'`，`priceSource` 为 `'mock'`，`majors` / `grades` 默认 `[]`，`aliases` / `pinyinInitials` 由 searchUtil 生成，`cover` 用默认教材图 |

## 7. 联想

| 方法 | 返回 | 说明 |
| --- | --- | --- |
| `suggest(keyword)` | `Promise<{ textbooks: Textbook[], goods: Goods[] }>` | 各最多 5 条。与正式搜索共用同一套标准化和扩展函数 |

## 页面侧约定

- 页面不缓存数据，每次 `onShow` 重新拉取，保证发布、标记已出、收藏后回到列表能立刻看到。
- 页面拿到的是原始 schema 对象，展示用的价格文本、相对时间由 `utils/format.js` 格式化。
- 列表的空状态、搜索无结果、加载中、加载失败都要有界面。
