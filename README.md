<div align="center">

# Personal Startpage

**自托管个人起始页 · 信息聚合看板**

一个跑在自己机器上的新标签页：卡片式布局，天气 / RSS / 直播 / 服务状态一屏看全。
纯原生前端 + 零 npm 依赖的 Node.js 后端，复制目录就能跑。

[![License][badge-license]][license]
[![Node][badge-node]][node]
[![Docker][badge-docker]][ghcr]
[![Dependencies][badge-deps]](#核心特性)
[![GitHub stars][badge-stars]][repo]
[![Last commit][badge-commit]][repo]

[快速开始](#-30-秒-docker-部署) · [核心特性](#核心特性) · [万能请求](#-万能请求--home-assistant-联动) · [安全说明](#-安全说明) · [API 速查](#-api-速查)

</div>

---

## 界面预览

<div align="center">
  <img src="docs/preview.png" alt="personal-startpage 界面预览" width="880">
  <br>
  <sub>深色玻璃拟态主题 · 卡片式 24 列网格 · 壁纸自动取色</sub>
</div>

> 深色 / 浅色主题跟随系统，也支持随机壁纸自动取色。首次启动会生成一套可直接使用的演示卡片：搜索、快捷导航、天气、日历、倒计时、世界时钟、待办、万能请求、RSS —— 开箱即用，不需要先配置任何东西。

## 核心特性

| | 特性 | 说明 |
| --- | --- | --- |
| 🧩 | **13 类开箱组件** | 搜索 / 日历 / 倒计时 / 天气 / B 站直播 / RSS / 世界时钟 / 快捷导航 / 待办便签 / 万能请求 / 网页嵌入 / 消息收件箱 / 主机状态 |
| 🪄 | **零依赖、零构建** | 前端是单文件原生 HTML/CSS/JS，后端只用 Node.js 内置模块；`package.json` 无 `dependencies`，不需要 `npm install` |
| 📐 | **24 列磁吸网格** | 可视化拖拽、框选多选、整体平移；宽高在预设档位 ±14px 内自动吸附，窗口缩放后布局稳定 |
| 📱 | **真双向自适应** | 卡片是 `container-type: size` 容器查询单元，字号、内边距、可见条目数同时跟随宽与高变化，**永不出现内部滚动条**（多余条目收进「+N 项」角标） |
| 🔁 | **按卡静默刷新** | 每张联网卡片独立定时器，后台标签页自动停表，失败按 2 的幂退避；成功只让角标轻呼吸一次，不打扰 |
| 📺 | **B 站开播监控** | 服务端**直连 B 站官方接口**拉取关注列表，不经过任何第三方云端中转，Cookie 只留在你自己的 `data/`；一张卡同时轮询多位主播，**开播即刻亮灯高亮**（头像呼吸灯 + `LIVE` 角标 + 真实已播时长），开场尺寸不够时自动收进「+N 位开播」角标，点条目**一键直达直播间** |
| 🌉 | **跨域穿墙代理** | `/api/proxy` 代发任意 `http(s)` 请求绕开 CORS，`/api/embed` 去掉拒嵌头让任意网页可内嵌 |
| 🤖 | **万能请求网关** | 一卡同时支持「读取 JSON 数据」与「点按钮触发动作」，可对接 Home Assistant、自建脚本、Webhook |
| 🔒 | **密钥不出服务端** | 请求头里写 `{{SECRET_KEY}}` 占位符，真实值只存服务端、只在上游请求时展开，前端与日志永远看不到明文 |
| 🕘 | **配置历史回滚** | 每次写入前自动快照（保留最近 5 份），一键撤销；坏配置自动隔离为 `config.json.broken-<时间戳>` |
| 🧷 | **Chrome 书签桥接** | 配套 MV3 扩展实时同步原生书签，还能直接接管新标签页（iframe 内嵌，地址栏无二次跳转） |

## 🚀 30 秒 Docker 部署

只需要 Docker，不需要 clone 仓库。

**1. 新建一个目录，放入 `docker-compose.yml`：**

```yaml
services:
  personal-startpage:
    image: ghcr.io/hcy9546843522/personal-startpage:latest
    container_name: personal-startpage
    ports:
      - "8090:8090"
    environment:
      TZ: Asia/Shanghai
    volumes:
      - ./data:/app/data
    restart: unless-stopped
```

**2. 启动：**

```bash
docker compose up -d
```

**3. 打开 <http://localhost:8090>** —— 首次启动自动生成演示配置，直接可用。

> - **想从源码构建**：在仓库根目录执行 `docker compose up -d --build`（仓库里的 `docker-compose.yml` 已备好 `build: .`，取消注释即可）。
> - 镜像由 GitHub Actions 自动构建并推送 `linux/amd64` + `linux/arm64` 双架构，树莓派 / ARM 小主机同样可直接拉取。
> - 若 ghcr.io 上的镜像包尚未设为 public 导致拉取失败，改用源码构建即可，功能完全一致。

**不用 Docker 也可以：**

```bash
# Node.js >= 18
node server.js                 # 监听 0.0.0.0:8090
node server.js --host 127.0.0.1 --port 9000
npm start                      # 等价于 node server.js
```

数据全部落在 `./data/`（`config.json`、`bookmarks.json`、`messages.json`、`backups/`、`favicon-cache/`），备份这个目录就等于备份全部状态。

## 📦 内置组件一览

| 类型 | 分类 | 能力 |
| --- | --- | --- |
| `search` | 基础 | 多引擎标签切换、`{q}` 占位、`快捷键 + 空格`切换引擎、`Ctrl/Cmd + K` 聚焦 |
| `calendar` | 基础 | 实时数字时钟 + 当月月历 + 日程备注（单日最多 50 条） |
| `countdown` | 基础 | 多事件倒数 / 正计时，天时分秒实时跳动，`compact` / `grid` / `detailed` 三种形态 |
| `weather` | 基础 | Open-Meteo 免 Key；实况 + 未来预报 + 「过去–今日–未来」温度折线（前后天数可非对称，如 3/7） |
| `world_clock` | 基础 | 任意 IANA 时区，秒级跳动，标注与本机时差 |
| `bilibili_live` | 订阅 | 服务端直连 B 站官方接口拉取**关注列表**在播 UP 主（无第三方中转）：头像呼吸灯、`LIVE` 角标、真实开播时长、点条目直达直播间；连续面积求解器自动排布 |
| `rss_feed` | 订阅 | 原生解析 RSS 2.0 / Atom，服务端缓存 15 分钟；高度不足折叠为「+N 篇」 |
| `quick_links` | 工具 | 图标网格 + 文件夹收纳 + 拖拽排序；图标留空自动抓取 favicon，失败降级为文字色块 |
| `todo_memo` | 工具 | 卡片内直接记待办与便签，自动保存 |
| `universal_http` | 工具 | 见下一节：数据读取 + 动作触发，一卡搞定自建自动化入口 |
| `custom_embed` | 工具 | iframe 嵌入任意网页（经穿墙代理），或按 JSON 接口渲染列表 |
| `notification_inbox` | 工具 | 统一收件箱：Bark / ntfy / 通用 Webhook 都能 POST 进来，支持已读与自动过期 |
| `system_monitor` | 工具 | 宿主机 CPU / 内存 / 磁盘 / 运行时长 + 自建服务在线探针 |

### 📺 B 站开播监控怎么用

1. **拿一次 Cookie**：浏览器登录 B 站 → DevTools → Network → 任意 `bilibili.com` 请求 → 复制完整 `Cookie` 请求头（**必须含 `SESSDATA`**）。
2. **贴进卡片**：添加 `bilibili_live` 卡片 → 设置面板 →「B 站数据源」粘贴 Cookie，保存后自动拉取你**关注列表**里正在直播的主播。
3. **看开播状态**：在播主播头像带呼吸灯 + `LIVE` 角标，并显示真实已播时长；未开播的不占位。卡片尺寸不够时自动收进底部「还有 N 位开播」角标，点角标展开。
4. **进直播间**：点任意条目直接跳 `https://live.bilibili.com/<roomid>`。

> 全链路只跑在你自己的服务端与 B 站官方接口之间，没有第三方云端中转；Cookie 落盘在 `data/config.json`，`GET /api/config` 只返回掩码（`••••••` + 末 4 位）。
> 刷新间隔可在卡片设置里单独调（默认 60 秒，`0` = 关闭自动刷新）；服务端另有 `global.bilibiliRefreshSec` 控制缓存时长（30~3600 秒）。

## 🔌 万能请求 & Home Assistant 联动

`universal_http` 是本项目最灵活的组件，核心是三种能力：

- **数据模式**：GET 一个 JSON 接口，按点分路径（如 `data.items`）取数组渲染列表或关键指标卡，可按 `pollSec` 轮询。
- **动作模式**：配置多个按钮，点击向后端脚本 / Webhook / 智能家居发请求，支持 `{{input}}` 在点击时临时输入参数。
- **密钥占位符**：URL / Headers / Body 里写 `{{SECRET_KEY}}`，真实值存 `global.secrets`，只在服务端展开。

### 示例：读取 Home Assistant 实体状态

Home Assistant 的 REST API 需要 `Authorization: Bearer <长期访问令牌>`，且属于内网地址 —— 两步都要先配好。

**① 在「全局设置 → 凭据与安全」里登记（`data/config.json` 对应字段）：**

```json
{
  "global": {
    "trustedLocalHosts": ["homeassistant.local:8123"],
    "secrets": { "HA_TOKEN": "<替换成你的 HA 长期访问令牌>" }
  }
}
```

**② 添加一张 `universal_http` 卡片，配置如下（已脱敏，可直接改）：**

```json
{
  "type": "universal_http",
  "title": "客厅温度",
  "x": 18, "y": 4, "w": 7, "h": 10,
  "config": {
    "mode": "data",
    "method": "GET",
    "url": "http://homeassistant.local:8123/api/states/sensor.living_room_temperature",
    "headersText": "{\"Authorization\": \"Bearer {{HA_TOKEN}}\"}",
    "arrayPath": "",
    "display": "metrics",
    "pollSec": 60,
    "kpis": [
      { "label": "当前", "path": "state", "unit": "°C" },
      { "label": "设备", "path": "attributes.friendly_name", "unit": "" }
    ],
    "badges": [
      { "path": "state", "op": ">", "value": "28", "label": "偏热", "tone": "warn" }
    ]
  }
}
```

### 示例：一键开灯（动作模式）

```json
{
  "config": {
    "mode": "action",
    "method": "POST",
    "url": "http://homeassistant.local:8123/api/services/light/turn_on",
    "headersText": "{\"Authorization\": \"Bearer {{HA_TOKEN}}\", \"Content-Type\": \"application/json\"}",
    "actions": [
      {
        "id": "act_light",
        "label": "开灯",
        "color": "amber",
        "method": "POST",
        "url": "http://homeassistant.local:8123/api/services/light/turn_on",
        "headers": "{\"Authorization\": \"Bearer {{HA_TOKEN}}\", \"Content-Type\": \"application/json\"}",
        "body": "{\"entity_id\": \"light.living_room\"}",
        "extractPath": ""
      },
      {
        "id": "act_bright",
        "label": "亮度 +10%",
        "color": "blue",
        "method": "POST",
        "url": "http://homeassistant.local:8123/api/services/light/turn_on",
        "headers": "{\"Authorization\": \"Bearer {{HA_TOKEN}}\", \"Content-Type\": \"application/json\"}",
        "body": "{\"entity_id\": \"light.living_room\", \"brightness_pct\": {{input + 10}}}"
      }
    ]
  }
}
```

> ⚠️ 实体 ID（`sensor.living_room_temperature` / `light.living_room`）、主机名与令牌全部是示例占位，请替换成你自己的。
> 内网 / `.local` / 回环地址默认被 `/api/proxy` 拦截，必须先写进 `trustedLocalHosts` 才会放行 —— 这是刻意的 SSRF 防护设计。

**其它常见接法**：自建状态接口 `http://192.0.2.10:8080/api/status`（RFC 5737 文档示例地址）、`https://api.example.com/data`、Node-RED / n8n Webhook，配置方式完全相同。

## ⚙️ 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址。只想本机访问改成 `127.0.0.1` |
| `PORT` | `8090` | 监听端口 |
| `TZ` | `Asia/Shanghai`（镜像内） | 容器时区，影响日志与日历的「今天」 |

命令行参数优先于环境变量：`node server.js --host 127.0.0.1 --port 9000`；`--help` 查看完整用法。

## 🔐 安全说明

**这是给自己 / 内网用的看板，没有账号体系。请勿直接暴露到公网。**

- 默认监听 `0.0.0.0`，同网段任何设备都能读写配置（包括 `POST /api/config`）。只想本机用：`HOST=127.0.0.1` 或 `npm run start:local`。
- 需要外网访问时，放在 Nginx / Caddy / Tailscale / WireGuard 后面，并在反代层加 Basic Auth 或 IP 白名单。
- `/api/proxy` 可代发任意请求、`/api/embed` 可转发任意网页 —— 单机场景下这是功能，暴露公网就是 SSRF 入口。至少把 `POST /api/config`、`POST /api/config/undo`、`POST /api/bookmarks` 在反代上挡掉。
- 私网 / 回环地址默认被 `/api/proxy` 拦截；确需访问自建服务，在 `global.trustedLocalHosts` 里按 `host:port` 精确登记（只写主机名则放行该主机任意端口），**不要**放宽成通配。
- 敏感信息只进 `data/`：B 站 Cookie、`notifyToken`、`global.secrets` 在 `GET /api/config` 中都返回掩码（`••••••` + 末 4 位），前端原样回传掩码表示「不修改」。
- `data/` 已在 `.gitignore` / `.dockerignore` 中排除，**切勿提交到仓库**。
- `/api/wallpaper/image` 与自定义壁纸 API 拒绝本机 / 私网地址；`/api/bilibili/avatar` 只放行 `*.hdslb.com`；`/api/favicon` 则刻意允许内网（用于抓自托管服务图标），并限制 2.5s 超时。
- 消息收件箱设置 `global.notifyToken` 后，写入 / 标记已读必须携带 `?token=` 或 `Authorization: Bearer`。

## 📂 目录结构

```
personal-startpage/
├── server.js                  # 静态托管 + 全部 /api 路由（单文件）
├── static/index.html          # 单文件前端：主题、网格、组件引擎、刷新调度
├── chrome-bookmark-bridge/    # Chrome MV3 扩展：书签同步 + 接管新标签页
├── docs/                      # 截图（preview.png）+ 完整参考文档（REFERENCE.md）
├── data/                      # 运行时数据（gitignore，备份这个目录即可）
├── Dockerfile
├── docker-compose.yml
├── LICENSE
└── .github/
    ├── FUNDING.yml            # 赞助按钮配置
    └── workflows/
        └── docker-publish.yml # 打 tag / 推主分支自动构建多架构镜像
```

## 🗂 配置与数据

- 唯一持久层是 `data/config.json`（无数据库、无框架）。首次启动自动生成；写入采用「临时文件 + fsync + 原子 rename」，断电不写坏。
- 每次写入前自动快照到 `data/backups/`（保留最近 5 份），`POST /api/config/undo` 一键回滚。
- 配置损坏时自动重命名为 `config.json.broken-<时间戳>` 并重建默认配置，可从备份或 `.broken-*` 找回。
- 当前 `version: 4`，旧版本（1/2/3）启动时自动迁移到 24 列网格与新版数据模型。

## 🔎 API 速查

所有接口均无鉴权（消息写入可另配 `notifyToken`），JSON 响应统一带 `charset=utf-8`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` / `POST` | `/api/config` | 读配置（秘密已掩码）/ 整体覆盖写（校验 + 快照 + 原子写） |
| `POST` | `/api/config/undo` | 回滚到上一份快照 |
| `GET` / `POST` | `/api/bookmarks` | 读书签缓存 / 接收扩展推送 |
| `GET` | `/api/weather?city=北京` | 城市天气（Open-Meteo，缓存 30 分钟） |
| `GET` | `/api/rss?url=...` | 解析 RSS / Atom（缓存 15 分钟） |
| `POST` | `/api/proxy` | 代发任意 http(s) 请求（默认拦内网） |
| `GET` | `/api/embed?url=...` | 网页嵌入穿墙代理 |
| `GET` | `/api/bilibili/live` | 关注 UP 主在播列表 |
| `GET` | `/api/wallpaper/random` · `/api/wallpaper/image` | 随机壁纸 / 图片同源代理 |
| `GET` | `/api/favicon?url=...` | 抓取并缓存站点高清图标 |
| `GET` / `POST` / `DELETE` | `/api/notify` | 消息收件箱（读 / 写 / 清空） |
| `GET` | `/api/system-monitor` | 宿主机指标与配置内服务探针 |

> 每个接口的完整参数、返回结构、缓存策略与错误码，见 [docs/REFERENCE.md](docs/REFERENCE.md)。

```bash
# 自检
curl -i http://127.0.0.1:8090/api/config
curl "http://127.0.0.1:8090/api/weather?city=北京"
curl -X POST http://127.0.0.1:8090/api/proxy \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"https://jsonplaceholder.typicode.com/posts?_limit=2"}'
```

## 🧩 Chrome 书签扩展

`chrome-bookmark-bridge/` 是一个 MV3 扩展，做两件事：

1. **书签实时同步**：监听 Chrome 原生书签变动，推送到底层，手机 / 其它设备打开起始页也能看到。
2. **接管新标签页**：`chrome_url_overrides.newtab` 声明后用 iframe 承载起始页，地址栏不会二次跳转。

安装：`chrome://extensions` → 开启开发者模式 → 「加载已解压的扩展程序」选中该目录。
地址在扩展设置页里改（支持多候选串行探活：`startpage.local` → `127.0.0.1` → `localhost`），不用改代码。
详见 [`chrome-bookmark-bridge/README.md`](chrome-bookmark-bridge/README.md)。

## 🛠 开发与扩展

新增组件不改底座，通过注册表挂载：

```js
registerWidget('my_widget', {
  label: '我的卡片',
  description: '一句话说明',
  create: function (widget, ctx) {
    var root = el('div', 'w-mine');
    return {
      el: root,
      headAction: null,
      tick: function (now) {},
      resize: function (tier, box) {},
      update: function (next, reason) {},
      setEditing: function (editing) {},
      destroy: function () {}
    };
  },
  editor: function (widget, ctx) {
    return el('p', 'form-hint', '卡片参数表单');
  }
});
```

联网组件调用 `silentRefresh.register(widget.id, { widget, button, run })` 接入统一轮询，`run()` 返回 `true` / `false` / `'skip'`；`destroy()` 里务必 `silentRefresh.unregister(widget.id)`。

**工程红线（保持这份代码足够轻）**：不引 npm 依赖、不引前端构建工具、不引外部 CDN；图标只用 emoji、站点 favicon 或 `/api/favicon` 代理。

组件钩子细节、配置字段约束、网格与自适应实现原理，见 [docs/REFERENCE.md](docs/REFERENCE.md)。

## ❓ 常见问题

<details>
<summary><b>配置写坏了 / 页面变回默认卡片</b></summary>

服务端读不到合法 JSON 时会把坏文件重命名为 `data/config.json.broken-<时间戳>` 并重建默认配置。想找回内容，从 `data/backups/` 挑一份，或把 `.broken-*` 改回 `config.json`。
</details>

<details>
<summary><b>改完代码但容器没生效</b></summary>

`static/` 与 `server.js` 是 `COPY` 进镜像的，需要重建：`docker compose up -d --build`。`data/` 是卷挂载，重建不影响数据。
</details>

<details>
<summary><b>天气查不到城市</b></summary>

`city` 走 Open-Meteo geocoding，中文名不一定命中，换拼音或英文（`Beijing` / `Shanghai`）通常更稳。
</details>

<details>
<summary><b>万能请求提示「不允许访问本机或私网地址」</b></summary>

这是默认防护。到「全局设置 → 凭据与安全 → 信任主机」按 `host:port` 登记目标（例如 `homeassistant.local:8123`），保存后重试。
</details>

<details>
<summary><b>卡片内容被截断成「+N 项」</b></summary>

设计如此：容器查询按卡片实际高度决定可见条目数，没有内部滚动条。拖高卡片，或点角标展开（展开后才有 3px 细滚动条）。
</details>

<details>
<summary><b>B 站直播卡一直提示未配置</b></summary>

`global.bilibiliCookie` 必须含 `SESSDATA`。从浏览器 DevTools → Network → 任意 `bilibili.com` 请求里复制完整 `Cookie` 请求头。保存后接口只回掩码，把掩码原样提交回来不会被覆盖。
</details>

## 📄 许可证

[MIT](LICENSE) © 2026 personal-startpage contributors

<div align="center">

---

**如果这个小项目帮你省下了每天几分钟，欢迎请作者喝杯咖啡 ☕**

<details>
<summary>❤️ 赞赏与支持</summary>

<br>

<a href="https://ifdian.net/a/balabalaxiaomoxian">
  <img src="https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-%E8%AF%B7%E4%BD%9C%E8%80%85%E5%96%9D%E6%9D%AF%E5%92%96%E5%95%A1-946CE6?style=for-the-badge&logo=buymeacoffee&logoColor=white" alt="爱发电赞助" height="36">
</a>

<br><br>

<sub>点击上方按钮或直接访问 <a href="https://ifdian.net/a/balabalaxiaomoxian">ifdian.net/a/balabalaxiaomoxian</a></sub>

<br><br>

你的 Star ⭐ 和 Issue 同样是最实在的支持，谢谢每一位使用者。

</details>

</div>

<!-- 徽章与链接定义 -->
[badge-license]: https://img.shields.io/badge/license-MIT-blue.svg
[badge-node]: https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white
[badge-docker]: https://img.shields.io/badge/docker-ghcr.io-2496ED?logo=docker&logoColor=white
[badge-deps]: https://img.shields.io/badge/dependencies-0-brightgreen
[badge-stars]: https://img.shields.io/github/stars/hcy9546843522/personal-startpage?style=flat
[badge-commit]: https://img.shields.io/github/last-commit/hcy9546843522/personal-startpage
[license]: LICENSE
[node]: https://nodejs.org/
[ghcr]: https://github.com/hcy9546843522/personal-startpage/pkgs/container/personal-startpage
[repo]: https://github.com/hcy9546843522/personal-startpage