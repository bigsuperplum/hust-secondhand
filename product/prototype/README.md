# 原型图（Wireframe Prototype）

本目录包含 **4 张低/中保真交互线框原型展板**（均提供高清 `.png` 与矢量 `.svg` 源图），聚焦产品信息架构（IA）、页面骨架布局、多状态切换（正常态 / 空态 / 错误态 / 弹层）以及编号红线交互标注。

> 高保真视觉配色与真实小程序渲染界面请见 [`../ui/`](../ui/)。

## 原型清单

| 编号 | 原型展板 | 覆盖范围 | 关键设计说明 |
| --- | --- | --- | --- |
| PROTOTYPE 01 | [产品信息架构（IA）与页面导航跳转](./01-ia-and-navigation.png) | 全站 3 Tab + 3 二级页 + 4 底部弹层 | 明确 `switchTab`、`navigateTo` 与页内弹层唤起路径，严守“无在线支付、无购物车、无 IM”MVP 边界 |
| PROTOTYPE 02 | [广场首页与搜索页三态交互线框](./02-wireframe-browse-search.png) | `pages/index`、`pages/search` (`idle` / `suggest` / `result`) | 标注五大片区联动、双列瀑布流分页、250ms 防抖拼音联想（`dw`/`gs`）及空态/错误态骨架 |
| PROTOTYPE 03 | [发布页三模式与弹层线框](./03-wireframe-publish.png) | `pages/publish`（扫码 / 批量 / 手动 + 未登录守卫 + 结果弹层） | 标注管理员模拟扫码隔离、扫码三态反馈、按专业/年级批量去重、配送标签多选与 6 图压缩降级 |
| PROTOTYPE 04 | [商品详情、个人中心与校园认证线框](./04-wireframe-detail-profile-verify.png) | `pages/detail`、`pages/profile`、`pages/verify` | 标注买家/卖家双视角底栏、联系卖家复制弹层、登录/注册/微信三通道、联系方式校验预警与防刷认证 |

---

## 全图预览

### PROTOTYPE 01 · 产品信息架构（IA）与页面导航跳转原型图
![产品信息架构与页面导航跳转原型图](./01-ia-and-navigation.png)

### PROTOTYPE 02 · 广场首页与搜索页（默认 / 实时联想 / 搜索结果）交互线框原型
![广场首页与搜索页交互线框原型](./02-wireframe-browse-search.png)

### PROTOTYPE 03 · 发布页三模式（扫码快发 / 批量发教材 / 手动发布）与弹层线框原型
![发布页三模式与弹层线框原型](./03-wireframe-publish.png)

### PROTOTYPE 04 · 商品详情、个人中心与校园认证交互线框原型
![商品详情、个人中心与校园认证交互线框原型](./04-wireframe-detail-profile-verify.png)
