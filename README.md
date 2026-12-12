# 喻园闲置 · 华中科技大学校园二手交易微信小程序（MVP）

「喻园闲置」是一款面向华中科技大学同学的校园闲置物品与二手教材信息流转小程序。聚焦校园高频场景——**扫码极速发教材、批量发书自动去重、拼音首字母精准检索、按校园片区筛选、线下复制微信号或 QQ 号面交**。不含在线支付、购物车与 IM 聊天，整套前后端与开发预览工具均采用**零第三方依赖**工程实现，开箱即可运行与部署。

![买家核心链路高保真 UI 展板](./product/ui/02-ui-browse-search-detail.png)

---

## 仓库结构

```text
hust-secondhand/
├── README.md              # 项目总览与部署说明（本文件）
├── src/                   # 小程序前端、零依赖 Node.js 后端、测试与预览器源码
│   ├── README.md          # 技术架构与核心实现说明
│   ├── pages/             # 6 个原生小程序页面（广场 / 发布 / 我的 / 搜索 / 详情 / 校园认证）
│   ├── services/          # 统一数据访问层（后端 HTTP API + 本地缓存降级）
│   ├── server/            # 零依赖 Node.js HTTP REST API 后端（鉴权、持久化、校园认证）
│   ├── data/              # 教材词典、同义词表、3755 汉字拼音表、常量与种子数据
│   ├── utils/             # 多字段加权检索、ISBN-10/13 校验、格式化与视图转换
│   ├── images/ & styles/  # 本地 PNG 图标/封面资源与全局设计系统样式
│   ├── docs/              # 数据层与后端接口契约
│   └── tools/             # 自研浏览器预览器、后端/数据层/端到端自动化验证脚本
└── product/               # 产品设计文档与视觉资产
    ├── README.md          # PRD 产品需求文档
    ├── user-flow/         # 6 张核心业务用户流程图（PNG + SVG）
    ├── prototype/         # 4 张信息架构与交互线框原型图（PNG + SVG）
    └── ui/                # 设计系统规范、高保真展板与 15 张 2x 真实页面原图
```

- 查看完整产品需求文档（PRD）：[`product/README.md`](./product/README.md)
- 查看技术架构与代码实现说明：[`src/README.md`](./src/README.md)
- 查看接口契约文档：[`src/docs/data-service-contract.md`](./src/docs/data-service-contract.md)

---

## 如何部署与运行

### 环境要求

- **Node.js 22 或更高版本**（项目全栈零 `npm` 外部依赖，无需执行 `npm install`）
- 可选：**微信开发者工具**（用于小程序编译、真机预览或体验版上传）
- 可选：**Chrome / Edge**（用于运行无头浏览器端到端冒烟测试）

### 方式一：浏览器一键联调预览（推荐，最快体验）

在仓库根目录执行：

```bash
node src/tools/preview/server.js
```

启动后访问 <http://127.0.0.1:5173/>。

- 预览服务会自动在同源 `/api/*` 挂载真实的 Node.js 后端，数据持久化到 `src/server/data/db.json`。
- 修改 `src/pages/`、`src/data/`、`src/services/`、`src/utils/`、`src/app.*` 会自动触发热更新（样式改动无刷更新，脚本/模板改动自动重载）。
- 可用启动参数：`--port 5173`、`--host 127.0.0.1`、`--no-watch`。

### 方式二：微信开发者工具 + 独立后端部署

1. **启动独立后端服务**（默认监听 `http://127.0.0.1:3000`）：

```bash
node src/server/index.js
```

支持参数与环境变量：

| 参数 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `--port` / `API_PORT` | `3000` | 后端监听端口 |
| `--host` / `API_HOST` | `127.0.0.1` | 后端监听地址 |
| `--db` / `DB_PATH` | `src/server/data/db.json` | JSON 数据持久化路径 |

2. **导入微信开发者工具**：
   - 打开微信开发者工具，选择「导入项目」，项目目录选择本仓库下的 **`src/`** 文件夹。
   - `src/project.config.json` 中默认 AppID 为游客占位值 `touristappid`（已开启 `urlCheck: false`，可直接直连本机 `http://127.0.0.1:3000`）；如需真机预览或上传体验版，替换为你自己的 AppID 即可。
   - 打包体积约为 **1.2 MB**（已通过 `packOptions.ignore` 自动排除 `server/`、`tools/`、`tests/`、`docs/` 与 `.md` 文件，远低于微信 2 MB 主包上限）。
   - 若未启动独立后端（例如真机直接打开本地体验版），前端会自动探测并在 2.5 秒内无缝降级为本地缓存（`wx.setStorageSync`）演示模式。

### 方式三：生产服务器部署说明

如需将 `src/server/` 部署至公网服务器供正式小程序调用：

1. 在服务器上配置 Node.js >= 22 并设置生产环境变量启动：

```bash
NODE_ENV=production API_HOST=0.0.0.0 API_PORT=3000 WX_APPID=<你的AppID> WX_SECRET=<你的AppSecret> node src/server/index.js
```

> 设置 `NODE_ENV=production` 后，服务端会自动关闭 `/api/auth/demo` 演示快捷登录、关闭 `/api/dev/reset` 重置接口，并不再在校园认证接口中明文回显调试验证码。

2. 使用 Nginx / Caddy 为后端配置已备案的 **HTTPS 域名** 反向代理至 `127.0.0.1:3000`。
3. 在微信公众平台后台（开发管理 → 开发设置 → 服务器域名）将该 HTTPS 域名加入 `request 合法域名`。
4. 将 `src/data/constants.js` 中的 `API_BASE_URL` 修改为你的 HTTPS 域名，在微信开发者工具重新编译上传即可。

---

## 演示账号

后端首次启动或重置演示库后，内置两个测试账号：

| 角色 | 用户名 | 密码 | 权限与界面差异 |
| --- | --- | --- | --- |
| 普通用户（默认） | `xiaolin` | `123456` | 普通买卖家权限，发布页隐藏“模拟扫码填入”按钮 |
| 管理员 | `admin` | `admin123` | 展示“管理员”徽章，发布页开放“模拟扫码填入”且有权调用 `/api/admin/*` |

---

## 自动化验证

克隆仓库后无需安装任何依赖，在仓库根目录直接运行以下四条命令即可完成全栈验证：

```bash
node src/tools/check-backend.js       # 后端 API：鉴权、防越权、限流、片区/标签校验、重启持久化
node src/tools/check-data-layer.js    # 数据层本地降级模式与零成本检索算法验收
node src/tools/preview/selftest.js    # 小程序模板解析、WXSS 编译、模块打包、HTTP 安全与热重载
node src/tools/preview/smoke.js       # 无头 Chrome 端到端联调 6 个页面全部交互流程
```
