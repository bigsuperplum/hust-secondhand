# UI 图（High-Fidelity UI Design）

本目录包含 **1 张视觉设计系统规范图**、**3 张分业务链路高保真 UI 展板**，以及 [`screens/`](./screens/) 下的 **15 张 2x 高清真实页面原图**（与小程序源码 `app.wxss`、`styles/shared.wxss` 及六个页面像素级一致）。

## 视觉规范摘要

- **设计风格**：极简现代校园风（零第三方 UI 组件库，原生 WXML + WXSS 直出微信开发者工具）
- **核心色彩**：浅灰底色 `#F6F7F9` · 纯白卡片 `#FFFFFF` · 科技蓝主色 `#2563EB` · 价格高亮橙 `#F97316` · 校园认证绿 `#059669`
- **基础几何**：卡片圆角 `16rpx` · 控件圆角 `12rpx` · 胶囊/按钮圆角 `999rpx` · `8rpx` 基准间距网格 · 全面屏 `env(safe-area-inset-bottom)` 安全区适配

---

## 高保真 UI 展板预览

### UI SPEC 01 · 视觉设计系统与组件规范（Design System）
![视觉设计系统与组件规范](./01-design-system.png)

### UI SCREEN 02 · 买家核心链路（广场 → 筛选 → 拼音联想 → 详情 → 联系卖家弹层）
![买家核心链路高保真 UI 展板](./02-ui-browse-search-detail.png)

### UI SCREEN 03 · 卖家极速发布三模式（扫码命中 / 未命中兜底 / 批量发教材 / 手动发布）
![卖家极速发布三模式高保真 UI 展板](./03-ui-publish-modes.png)

### UI SCREEN 04 · 账号鉴权、个人中心与校园邮箱认证
![账号鉴权、个人中心与校园邮箱认证高保真 UI 展板](./04-ui-profile-and-verify.png)

---

## 单屏 2x 原图清单（`screens/`）

方便 PRD 文档与答辩 PPT 直接单张引用：

| 文件 | 对应页面与状态 |
| --- | --- |
| [`screens/01-index-home.png`](./screens/01-index-home.png) | 广场首页（全部在售双列瀑布流） |
| [`screens/02-index-filtered.png`](./screens/02-index-filtered.png) | 广场筛选态（韵苑 + 教材资料 + 价格升序） |
| [`screens/03-search-idle.png`](./screens/03-search-idle.png) | 搜索页默认态（搜索历史 + 热门标签） |
| [`screens/04-search-suggest-dw.png`](./screens/04-search-suggest-dw.png) | 搜索页实时联想态（输入 `dw` 展开大学物理） |
| [`screens/05-search-result.png`](./screens/05-search-result.png) | 搜索页结果态（搜索「高数」多字段加权排序） |
| [`screens/06-detail-buyer.png`](./screens/06-detail-buyer.png) | 商品详情页（买家视角，含顺路标签与认证卖家） |
| [`screens/07-detail-contact-sheet.png`](./screens/07-detail-contact-sheet.png) | 商品详情页（联系卖家底部弹层，一键复制微信/QQ） |
| [`screens/08-publish-scan-matched.png`](./screens/08-publish-scan-matched.png) | 发布页 · 扫码快发（管理员视图 + 命中自动回填） |
| [`screens/09-publish-scan-unmatched.png`](./screens/09-publish-scan-unmatched.png) | 发布页 · 扫码快发（有效 ISBN 未命中 + 勾选存入自建词典） |
| [`screens/10-publish-batch.png`](./screens/10-publish-batch.png) | 发布页 · 批量发教材（多选调价 + 已在售绿签 + 底部提交栏） |
| [`screens/11-publish-manual.png`](./screens/11-publish-manual.png) | 发布页 · 手动发布（填写信息 + 配送顺路标签多选） |
| [`screens/12-profile-auth.png`](./screens/12-profile-auth.png) | 我的页 · 未登录鉴权态（账号登录 / 注册 / 微信一键登录） |
| [`screens/13-profile-home.png`](./screens/13-profile-home.png) | 我的页 · 已登录主页（统计、个人设置、我发布的/收藏的） |
| [`screens/14-verify-form.png`](./screens/14-verify-form.png) | 校园认证页 · 邮箱验证中（60s 冷却 + 本地调试验证码回显） |
| [`screens/15-verify-verified.png`](./screens/15-verify-verified.png) | 校园认证页 · 已通过校园认证徽章态 |
