# 完整参考文档 · API / 配置 / 交互细节

> 本文是 [README](../README.md) 的深度附录，保留全部接口字段、配置约束与实现细节。
> 项目定位、快速部署与演示配置请先看 README。

---

# personal-startpage

自托管个人起始页与信息聚合看板。纯原生前端 + Node.js 内置模块后端，零框架、零构建、零 npm 依赖。

功能上覆盖：可视化增删改卡片与 24 列网格布局、11 类组件（搜索 / 日历 / 倒计时 / B 站直播 / RSS / 天气 / 世界时钟 / 快捷导航 / 待办便签 / 万能请求 / 自定义嵌入）、按卡片配置的静默轮询刷新、全局与单卡内容缩放、随机壁纸取色、Chrome 原生书签实时同步、配置历史快照与一键撤销。

配套的 Chrome 扩展还能直接**接管新标签页**（iframe 内嵌起始页，地址栏无二次跳转），并支持把书签一键「放到首页」快捷导航。

## 核心特性

| 特性 | 说明 |
| --- | --- |
| **零外部依赖** | 前端单文件原生 HTML/CSS/JS，后端只用 Node.js 内置模块，`package.json` 无 `dependencies`，无需 `npm install`、无构建步骤 |
| **24 列磁吸网格** | 卡片宽高以 24 列栅格为单位，拖动右下角手柄在预设档位 ±14px 内自动吸附对齐，缩放窗口后布局保持稳定 |
| **真双向自适应** | 卡片是 `container-type: size` 的双向容器查询单元，内部字号、内边距、可见条目数同时跟随宽与高变化，**永不出现内部滚动条**（放不下的条目收进「+N 项」角标） |
| **连续面积求解器** | B 站直播卡按容器可用宽高与开播人数连续求解最优列数/行高，单卡内部尺寸是行高的连续函数，没有离散断点硬切 |
| **Chrome 原生书签桥接** | MV3 扩展监听 Chrome 书签变动实时推送到底层，无需手动导入导出；还能接管新标签页 |
| **B 站开播监控** | 关注列表在播 UP 主一次看全：头像呼吸灯 + `LIVE` 角标，按真实 `live_time` 计算已播时长，按卡片配置静默轮询刷新 |
| **跨域穿墙代理** | `/api/proxy` 代发任意 `http(s)` 请求绕开 CORS，`/api/embed` 去掉 `X-Frame-Options` 并注入 `<base>` 让任意网页可内嵌 |
| **万能请求 / 推送网关** | `universal_http` 组件：数据模式按点分路径取 JSON 渲染列表或指标卡；动作模式把按钮点击转发到后端脚本或 Webhook，一卡搞定自建自动化入口 |
| **配置历史与回滚** | 每次覆盖写配置前自动快照（保留最近 5 份），`POST /api/config/undo` 一键撤销，坏配置自动隔离为 `config.json.broken-<时间戳>` |
| **全局 + 单卡缩放** | 全局内容缩放 85%~130%、单卡 80%~150%，两级相乘只作用于卡片内部，不影响外框布局 |

## 技术选型

- 前端：纯原生 HTML/CSS/JS 单文件（`static/index.html`），零框架、零构建。
- 浏览器：依赖 CSS 容器查询（`container-type: size` / `cqw` / `cqh`）与 `color-mix()`，需要 **Chrome / Edge 111+、Safari 16.4+** 一类较新的浏览器。旧内核没有容器查询，卡片内部的自适应字号与条目截断会失效，不保证可用。
- 后端：`server.js`，仅使用 Node.js 内置模块（`http` / `fs` / `path` / `zlib` 等），无 npm 依赖。
- 存储：`data/config.json`（首次启动自动生成，写入采用「临时文件 + fsync + 原子 rename」）。
- 部署：`Dockerfile` + `docker-compose.yml`，挂载 `./data:/app/data`。

## 目录结构

```
personal-startpage/
├── server.js                     # 静态托管 + 全部 /api 路由
├── package.json                  # 仅声明启动脚本，无依赖
├── static/
│   └── index.html                # 单文件前端：主题、24 列网格、组件引擎、静默刷新调度器
├── chrome-bookmark-bridge/       # Chrome MV3 扩展：书签同步 + 接管新标签页
│   ├── manifest.json
│   ├── background.js             # 监听书签变动并广播
│   ├── content.js                # postMessage 桥
│   ├── newtab.html               # 新标签页宿主：全屏 iframe + 加载遮罩
│   ├── newtab.js                 # 多地址串行探活、失败降级、地址记忆
│   ├── options.html              # 扩展设置页：自由改起始页地址
│   ├── options.js                # 设置页逻辑（保存 / 探测 / 回填）
│   └── README.md                 # 扩展安装、设置与原理说明
├── data/                         # 运行时数据（已 gitignore）
│   ├── config.json               # 持久化配置
│   ├── config.json.broken-<时间戳> # 损坏配置的自动备份（重建默认配置时留下）
│   ├── bookmarks.json            # 书签缓存（供其它设备读取）
│   ├── backups/                  # 配置历史快照（保留最近 5 份）
│   └── favicon-cache/            # 图标磁盘缓存（上限 300 个站点）
├── Dockerfile
├── docker-compose.yml
├── .dockerignore
└── .gitignore
```

## 本地启动

需要 Node.js 18 或更高版本（开发机实测 v24）。

```bash
cd personal-startpage
node server.js
```

默认监听 `0.0.0.0:8090`，浏览器打开 <http://127.0.0.1:8090>。

自定义监听地址与端口：

```bash
node server.js --host 127.0.0.1 --port 9000
node server.js --port=9000
HOST=127.0.0.1 PORT=9000 node server.js
```

也可以走 npm 脚本：

```bash
npm start            # 等价于 node server.js
npm run start:local  # 只监听回环地址 127.0.0.1:8090
```

查看命令行帮助（`--host` / `--port` / `--help`）：

```bash
node server.js --help
```

启动成功会打印访问地址、静态目录与配置文件绝对路径：

```
[2026-12-02 12:00:00] personal-startpage 已启动
[2026-12-02 12:00:00]   访问地址：http://0.0.0.0:8090
[2026-12-02 12:00:00]   静态目录：/path/to/static
[2026-12-02 12:00:00]   配置文件：/path/to/data/config.json
```

每个请求都会打一行 `方法 路径 状态码 耗时`，便于排查前端取数失败。

## Docker 部署

```bash
docker compose up -d --build
docker compose logs -f
```

容器内固定 `TZ=Asia/Shanghai`、`restart: unless-stopped`，配置目录映射到宿主 `./data`，并带一个每 30 秒探测 `/api/config` 的 `HEALTHCHECK`。

停止与清理：

```bash
docker compose down
```

更新部署（改了 `server.js` / `static/` 后）：

```bash
docker compose up -d --build
```

> `static/` 与 `server.js` 是 `COPY` 进镜像的，只改文件不重建容器不会生效；`data/` 是卷挂载，重建不影响数据。

## 运行环境与安全须知

这是**给自己用**的内网看板，没有账号体系，也没有任何鉴权。

- 进程默认监听 `0.0.0.0`，同网段任何设备都能读写你的配置（含 `/api/config` 的 `POST`）。
- **不要直接暴露到公网**。真要外网访问，请放在 Nginx / Caddy / Tailscale / WireGuard 之后，并在反代层加 Basic Auth 或 IP 白名单。
- 只想本机用就绑回环：`node server.js --host 127.0.0.1`，或 `npm run start:local`。
- 若放公网又不想加鉴权，至少把 `POST /api/config`、`POST /api/config/undo`、`POST /api/bookmarks` 在反代上挡掉。
- `/api/proxy` 可代发任意 `http(s)` 请求（含私网），`/api/embed` 会转发任意网页内容——这在单机场景是功能，暴露到公网就是 SSRF 入口。
- B 站 Cookie 明文存在 `data/config.json` 里，`GET /api/config` 只回掩码（`••••••` + 末 4 位）。别把 `data/` 提交到公开仓库（已在 `.gitignore` / `.dockerignore` 中排除）。
- `/api/wallpaper/random` 的自定义 `api` 参数与 `/api/wallpaper/image` 的 `url` 都会拒绝本机与私网地址（返回 `403`），避免图片代理被当成内网探测工具；`/api/bilibili/avatar` 只放行 `*.hdslb.com`。
- `/api/favicon` 反过来**允许**内网地址（这是刻意设计，用来抓自托管服务的图标），抓取超时 2.5 秒。

## API

所有接口都没有鉴权，`Content-Type` 为 JSON 的响应统一带 `charset=utf-8`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/config` | 读完整配置（Cookie 已掩码） |
| `POST` | `/api/config` | 整体覆盖写配置（带结构校验 + 快照 + 原子写） |
| `POST` | `/api/config/undo` | 回滚到最近一份快照 |
| `GET` / `POST` | `/api/bookmarks` | 读书签缓存 / 接收扩展推送的书签树 |
| `GET` | `/api/bilibili/live` | 关注 UP 主的在播列表 |
| `GET` | `/api/bilibili/avatar` | 转发 B 站头像（仅 `*.hdslb.com`） |
| `GET` | `/api/weather` | 按城市名查天气（Open-Meteo，缓存 30 分钟） |
| `GET` | `/api/rss` | 解析 RSS 2.0 / Atom（缓存 15 分钟） |
| `POST` | `/api/proxy` | 代发任意 http(s) 请求，绕开 CORS |
| `GET` | `/api/embed` | 网页嵌入穿墙代理（去掉拒嵌头 + 注入 `<base>`） |
| `GET` | `/api/wallpaper/random` | 取一张随机壁纸的外链 |
| `GET` | `/api/wallpaper/image` | 把远程图片代理成同源资源 |
| `GET` | `/api/favicon` | 抓取并缓存网站高清图标 |
| `GET` | `/favicon.ico` | 固定 `204`，避免浏览器 404 |

未定义的 `/api/` 路径返回 `404 {"error":"接口不存在：…"}`。

### GET /api/config

返回完整配置对象。配置文件损坏时，服务端会把坏文件重命名为 `config.json.broken-<时间戳>` 并重建默认配置。

```bash
curl http://127.0.0.1:8090/api/config
```

### POST /api/config

请求体为完整配置对象，`Content-Type: application/json`。服务端做结构校验，通过后原子写盘并回传落盘后的配置。每次写入前会把当前磁盘内容存一份快照到 `data/backups/`（轮转保留最近 5 份）。

```bash
curl -X POST http://127.0.0.1:8090/api/config \
  -H "Content-Type: application/json" \
  -d @data/config.json
```

校验失败返回 `400`，响应形如：

```json
{
  "error": "配置校验失败",
  "problems": ["settings.searchEngines[0].url 必须包含 {q} 占位符"]
}
```

请求体上限 4 MB，非 JSON 的 `Content-Type` 返回 `415`，其他方法返回 `405`。

### POST /api/config/undo

回滚到最近一次快照（即上一次保存前的配置），成功后该快照会被消费掉，可连续撤销。没有快照时返回 `404`。

```bash
curl -X POST http://127.0.0.1:8090/api/config/undo
```

前端编辑态工具栏的「↩ 撤销上一步」就是调它。

### GET|POST /api/bookmarks

Chrome 书签同步的落点。`POST` 由扩展经页面推送上来，清洗后写入 `data/bookmarks.json`；`GET` 供手机、其它内网设备读取这份缓存。

```bash
curl http://127.0.0.1:8090/api/bookmarks
```

- `GET` 无缓存时返回 `{ ok: true, empty: true, tree: [], stats: { folders: 0, links: 0 }, updatedAt: '' }`。
- 树做了 **8000 节点 / 16 层**双重上限保护，超限部分截断而非报错。
- 详见 `chrome-bookmark-bridge/README.md`。

### GET /api/bilibili/live

代理 B 站关注列表接口，返回「正在直播」的 UP 主。Cookie 只存在服务端，接口不回传明文。

```bash
curl http://127.0.0.1:8090/api/bilibili/live
curl "http://127.0.0.1:8090/api/bilibili/live?force=1"   # 跳过内存缓存强制刷新
```

响应 `status` 有三种：

- `no_cookie`：未配置 `global.bilibiliCookie`。
- `error`：Cookie 缺 `SESSDATA`、上游报错或 Cookie 失效，`message` 给出原因。
- `ok`：`list` 为在播数组，每项含 `uid`、`uname`、`face`、`title`、`roomid`、`area_v2_name`、`live_time`、`cover`、`link`。

服务端缓存最近一次成功结果，距上次请求不足 `global.bilibiliRefreshSec` 秒时直接回缓存并附带 `cached: true` 与 `ageSec`，避免前端频繁刷新触发风控。

### GET /api/bilibili/avatar

转发 B 站头像图片，供卡片绕过 `i0.hdslb.com` 等图片域的限制。**只允许 `*.hdslb.com`**，其它域名返回 `403`。

```bash
curl "http://127.0.0.1:8090/api/bilibili/avatar?url=https%3A%2F%2Fi0.hdslb.com%2F..."
```

### GET /api/weather

按城市名查天气，数据来自 Open-Meteo（geocoding + forecast），服务端缓存 30 分钟。

```bash
curl "http://127.0.0.1:8090/api/weather?city=北京"
curl "http://127.0.0.1:8090/api/weather?city=Shanghai&force=1"
```

- `city` 必填，最长 40 字符；查不到城市返回 `ok: false` 与提示。
- 返回实况（`temperature` / `apparent` / `humidity` / `wind` / `windDir` / `visibility` / `text` / `icon`）、今日高低温与降水概率（`todayMax` / `todayMin` / `todayPop`），以及最多 5 天的 `daily` 数组（`date` / `text` / `icon` / `max` / `min` / `pop`）。
- `visibility` 单位为米（前端按公里展示）；`force=1` 跳过缓存。

### POST /api/proxy

代发 HTTP 请求，绕开浏览器 CORS，供 `custom_embed` 的 JSON 模式与 `universal_http` 使用。

```bash
curl -X POST http://127.0.0.1:8090/api/proxy \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"http://192.0.2.10:7788/api/status"}'
```

- `targetUrl` 必须是 http(s)，否则返回 `400`。
- `method` 白名单为 `GET` / `POST` / `PUT` / `PATCH` / `DELETE`，越界值（含 `HEAD`）一律退回 `GET`。
- `headers` 的键名限 `A-Za-z0-9-`，值截断到 1024 字符；`Content-Type` 未显式给出时，带 body 的请求自动补 `application/json; charset=utf-8`。
- `body` 可以是字符串（原样发送）或对象（序列化成 JSON）；`GET` 忽略 body。
- 成功返回 `{ ok, status, contentType, method, data }`，`data` 为自动解析后的 JSON 或原文文本。
- 上游超时 12 秒、连接失败、响应超过 2 MB 时返回 `ok: false` 与 `error`（注意：这类失败仍是 HTTP `200`，靠 `ok` 字段判断）。
- 不限制目标地址，内网 / 回环地址也能代理（动作模式打内网脚本就是靠这个）。

动作模式示例（点按钮重启内网服务）：

```bash
curl -X POST http://127.0.0.1:8090/api/proxy \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"http://192.0.2.10:8080/api/reboot","method":"POST","headers":{"X-Token":"abc"},"body":"{\"force\":true}"}'
```

### GET /api/embed

网页嵌入穿墙代理，供 `custom_embed` 的 iframe 模式使用，解决目标站以 `X-Frame-Options` / CSP 拒绝被嵌入的问题。

```bash
curl "http://127.0.0.1:8090/api/embed?url=https%3A%2F%2Fexample.com"
```

- `url` 必须是 http(s)，否则返回 `400`（错误页直接渲染在 iframe 里，不是 JSON）。
- 响应头走白名单：强制丢弃 `x-frame-options`、`content-security-policy`、`content-security-policy-report-only` 等拒嵌头，也丢弃 `set-cookie` / `content-encoding` / `content-length` / `transfer-encoding` 等会干扰转发的头。
- 响应类型为 `text/html` 时，自动在 `<head>` 内注入 `<base href="目标URL所在目录">`（并移除原有的 `<base>` 与 meta 形式的 CSP），保证相对路径的 CSS / JS / 图片仍命中原始站点。
- 兼容 gzip / deflate / br 解压，并按 `content-type` 的 charset 解码（`gb2312` 归一到 `gbk`），输出统一转 `utf-8`。
- 上游超时 15 秒、页面超过 6 MB 时返回 `502` 错误页。

### GET /api/rss

原生解析 RSS 2.0 / Atom，供 `rss_feed` 组件使用。不引第三方库，正则 + 实体解码完成。

```bash
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=10"
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=10&force=1"   # 跳过缓存
```

- `url` 必须是 http(s)，否则 `400`；响应体上限 4 MB。
- `limit` 范围 1 ~ 50，默认 20。
- 返回 `{ ok, url, title, items: [{ title, link, date, source, summary }] }`，`cached: true` 表示命中 15 分钟服务端缓存（最多缓存 50 个源）。

### GET /api/wallpaper/random

返回一张随机壁纸的**原始外链**，前端再经 `/api/wallpaper/image` 代理加载（避免跨域污染 Canvas 导致取色失败）。

```bash
curl http://127.0.0.1:8090/api/wallpaper/random
curl "http://127.0.0.1:8090/api/wallpaper/random?api=<自定义壁纸API>"
```

- 不传 `api` 时取 Bing 每日壁纸池，10 分钟内复用同一批（随机取其一）。
- `api` 可返回 JSON（自动挑出图片地址字段）或直接 302 到图片。
- 上游不可用时兜底返回 picsum 随机图。
- 前端会给 http(s) 直链自动挂 `_t=<时间戳>`（已有 `?` 用 `&`，已有 `_t=` 就地替换），
  `uapis.cn` / `picsum.photos` 这类直接回图片流的地址因此不会被浏览器强缓存卡住。
  配置里持久化的始终是**不带时间戳的原始地址**。
- **壁纸本地缓存优先（v28）**：成功后把「原始地址 + 当次 `_t` + 生成它的 `wallpaperApi` 源」写进
  localStorage `startpage_wallpaper_cache`。之后新开标签页 / 刷新页面，只要壁纸源与地址都没变，
  就直接复用上次那个 `_t`——代理 URL 完全一致，浏览器强缓存命中，首屏不再重新拉一遍大图。
  只有点击「随机换一张」（`fresh: true`）或修改壁纸源时才会生成新戳并覆盖缓存。
  清掉 localStorage 只会让下一次多一次网络请求，不影响功能。

### GET /api/wallpaper/image

把远程图片代理成同源资源，供 `#bgLayer` 作为背景图使用，上限 8 MB。

- `url` 必须是 http(s)，否则 `400`。
- **拒绝本机与私网地址**（`localhost` / `127.*` / `10.*` / `172.16~31.*` / `192.168.*` / `::1` 等），返回 `403`，避免图片代理被当成内网探测工具。
- 上游超时 12 秒、返回的不是 `image/*`、或体积超过 8 MB 时返回 `502`。
- 会带上目标站自身的 `Referer`，绕开常见防盗链。

### GET /api/favicon

为快捷导航抓取网站高清图标，返回图片流，可直接用作 `<img src>`。

```bash
curl "http://127.0.0.1:8090/api/favicon?url=https://github.com"
curl "http://127.0.0.1:8090/api/favicon?url=bilibili.com"     # 可省协议，默认补 https
curl "http://127.0.0.1:8090/api/favicon?url=http://192.0.2.100:8090"   # 内网地址
```

- 取图顺序：首页 `<link rel="icon">`（`apple-touch-icon` 优先，按 `sizes` 取最大）→ `/apple-touch-icon.png`、`/favicon.ico` 等常见路径 → favicon.im / iowen / DuckDuckGo / Google 图标服务兜底。
- **内网与回环地址不走外部图标服务**（只会拿到灰色占位图），改用 2.5s 短超时直连探测；失败时返回 `404`，前端自动降级为带底色的纯文字首字图标。
- 缓存两层：内存 7 天 + `data/favicon-cache/` 磁盘缓存（按 origin 哈希命名，上限 300 项）；同一站点的并发请求会合并为一次抓取，抓取并发上限 4。
- 响应头带 `Cache-Control: public, max-age=604800`，浏览器侧同周复用。

### GET /favicon.ico

直接返回 `204 No Content`，消除浏览器每次访问产生的 404 日志。

## 配置结构

```json
{
  "version": 4,
  "settings": {
    "pageTitle": "我的起始页",
    "theme": "auto",
    "openInNewTab": true,
    "defaultEngineId": "google",
    "contentScale": 1,
    "background": { "mode": "auto", "value": "", "blur": 6, "dim": 20, "wallpaperApi": "", "tint": true },
    "searchEngines": [
      { "id": "baidu", "name": "百度", "shortcut": "bd", "url": "https://www.baidu.com/s?wd={q}" }
    ]
  },
  "global": {
    "bilibiliCookie": "",
    "bilibiliRefreshSec": 120
  },
  "widgets": [
    { "id": "w_search", "type": "search", "title": "搜索", "x": 1, "y": 1, "w": 24, "h": 3, "config": { "engineId": "google", "placeholder": "" } },
    { "id": "w_calendar", "type": "calendar", "title": "日历与时钟", "x": 1, "y": 5, "w": 12, "h": 16, "config": { "days": {} } },
    {
      "id": "w_countdown",
      "type": "countdown",
      "title": "倒计时",
      "x": 13, "y": 5, "w": 12, "h": 16,
      "config": { "displayMode": "compact", "events": [{ "id": "evt_new_year", "name": "元旦", "target": "2027-01-01T00:00" }] }
    }
  ]
}
```

字段约束：

- `version`：当前为 4。旧版本（1 / 2 / 3）在启动时自动迁移：12 列网格 → 24×24px 网格、搜索卡收拢到 3 行、`quick_links` 的 `links` 升级为 `items`、`calendar` 补 `days`。
- `settings.pageTitle`：非空字符串，最长 60。
- `settings.theme`：`auto` | `dark` | `light`。
- `settings.defaultEngineId`：必须是 `searchEngines` 里已存在的 `id`，否则退回第一个。搜索卡片自身的 `engineId` 优先；在全局设置里改默认引擎时，前端会同步改写已有搜索卡片。
- `settings.contentScale`：全局内容缩放，`0.85 ~ 1.3`，默认 1。
- `settings.background.mode`：`auto` | `gradient` | `solid` | `image` | `wallpaper` | `none`。
- `settings.background.blur` / `dim`：`0 ~ 30`（px）与 `0 ~ 85`（%），对应 `--wall-blur` / `--wall-dim`。
- `settings.background.wallpaperApi`：可选的自定义壁纸 API，最长 2048，留空走 Bing。
- `settings.background.tint`：布尔，是否允许壁纸取色覆盖主题色。
- `searchEngines[]`：至少 1 个、最多 30 个；`url` 必须是 http(s) 且包含 `{q}`；`shortcut` 最长 16；`id` 不可重复。
- `widgets[]`：最多 60 个；`x` / `y` 为网格坐标（`x` 1~24，且 `x + w - 1` 不超过 24），`w` 为 1~24 列，`h` 为 1~32 行（每行 24px）；`id` 不可重复。旧配置的 `colSpan`（1/2）会自动映射为 `w = 12 / 24`。
- `global.bilibiliCookie`：字符串，最长 4096，默认空。`GET /api/config` 只回传掩码（保留前若干位 + `hasCookie` / `hasSessData` 布尔），前端把掩码原样提交回来时服务端保留原值不覆盖。
- `global.bilibiliRefreshSec`：30 ~ 3600 的整数，默认 120，**仅控制服务端 B 站缓存时长**；前端轮询间隔由各卡片自己的 `refreshSec` 决定（见下节）。

### 各组件 config 字段

| 类型 | 字段 |
| --- | --- |
| `search` | `engineId`、`placeholder` |
| `countdown` | `displayMode`（`compact` / `grid` / `detailed`）、`events[]`（最多 50 个）：`id` / `name` / `target`（`YYYY-MM-DDTHH:mm`）/ `direction`（`down` 默认倒数 / `up` 正计时） |
| `calendar` | `days`：`{ "YYYY-MM-DD": [{ id, text, done }] }`，单日最多 50 条、总计最多 2000 条；`text` 最长 200 |
| `bilibili_live` | `refreshSec`（默认 60，0 = 关闭）、`layoutMode`（`auto` 智能连续自适应 / `pill` 强制单行胶囊 / `list` 强制详细列表，缺省 `auto`；旧值 `compact`→`pill`、`detail`→`list` 自动兼容） |
| `custom_embed` | `mode`（`iframe` / `json`）、`iframeUrl`、`height`（120~2000）、`useEmbedProxy`、`apiUrl`、`arrayPath`、`titleField`、`subtitleField`、`linkField`、`refreshSec`（15~3600） |
| `rss_feed` | `url`、`limit`（1~50）、`refreshSec`（默认 900，0 = 关闭） |
| `world_clock` | `cities[]`：`name` / `tz`（IANA 时区） |
| `universal_http` | **数据模式**：`mode`（`data` / `action`）、`url`、`method`、`headersText`、`bodyText`、`arrayPath`、`display`、`titleField`、`valueField`、`labelField`、`linkField`、`pollSec`（默认 0 = 仅手动）。**动作模式**：`actions[]`，每项含 `id` / `label`（最长 30）/ `color` / `method` / `url` / `headers` / `body` / `extractPath`（最长 200）。旧版单条 `url` / `method` / `headersText` / `bodyText` / `actionLabel` 会自动迁移成 `actions[0]`。**交互输入变量（v27，无需额外配置）**：`url` / `headers` / `body` 里可写 `{{input}}`、`{{input:输入小时数}}`、`{{input * 3600}}`、`{{input + 1}}`，点击按钮时先弹内联输入条，代入后按四则运算（仅 `+ - * /` 与括号，非 eval）再发请求 |
| `quick_links` | `items[]`（最多 60 个）：`id` / `kind`（`link` / `folder`）/ `name`（最长 40）/ `url` / `icon` / `bgColor` / `children[]`（每个文件夹最多 60 个） |
| `todo_memo` | `items[]`（最多 200 条）：`id` / `text`（最长 200）/ `done` / `createdAt`；`memo`（最长 4000） |
| `weather` | `city`（最长 40）、`refreshSec`（默认 1200，0 = 关闭）。**温度趋势折线（v26）**：`trendShow`（布尔，默认 `true`）、`trendPastDays`（0~7，默认 3）、`trendFutureDays`（0~7，默认 3），支持「前 3 后 7」任意非对称；旧字段 `trendRange`（0 关闭 / 3 / 7 / 15）仍兼容 —— 旧值 0 映射为关闭，3/7/15 映射为两侧各 1/3/7 天，一旦出现任一 v26 字段即失效 |

所有组件都支持可选的 `contentScale`（`0.8 ~ 1.5`），与全局缩放相乘生效，缺省按 1.0。

## 静默刷新

只有真正联网取数的组件参与轮询，纯本地组件（`search` / `countdown` / `calendar` / `world_clock` / `quick_links` / `todo_memo`）永不联网。

| 组件 | 默认间隔 | 关闭方式 |
| --- | --- | --- |
| `bilibili_live` | 60 秒 | `refreshSec = 0` |
| `weather` | 1200 秒（20 分钟） | `refreshSec = 0` |
| `rss_feed` | 900 秒（15 分钟） | `refreshSec = 0` |
| `universal_http`（数据模式） | 0（仅手动） | 默认即关闭，`pollSec > 0` 开启 |

间隔在每张卡片的「参数设置」里改，允许范围 10 ~ 86400 秒，0 表示关闭；动作模式下不轮询。

调度器（`silentRefresh`）的行为：

- **每卡一个独立定时器**，互不干扰；改间隔后自动重排。
- **后台暂停**：标签页不可见时全部停表，不产生无效请求；切回前台或从 bfcache 恢复时，对已超期的卡片并发补刷，没超期的重新计时。
- **失败退避**：连续失败按 2 的幂退避，最多放大到 4 倍周期；「无需刷新」的结局（如未配置 Cookie / 城市）不计入失败。
- **成功提示**：同步完成后卡片右上角按钮呼吸一次（0.8s），不弹全局 toast，不影响卡片高度与截断结果。
- **手动刷新**成功后会把下次触发时间重置，避免刚点完又立刻自动刷一次。
- 卡片删除或换类型时注销定时器；`pagehide` 清空全部定时器。

> `custom_embed` 的 JSON 模式用的是它自己的定时器（`refreshSec`，15 ~ 3600 秒），不走上面这个统一调度器。

## 前端交互

- **展示态 / 编辑态分离**：默认是纯净浏览态——没有拖拽手柄、没有卡片按钮、没有工具栏；顶部导航栏的「编辑模式」按钮是唯一入口。
- **顶栏按钮**：编辑模式、浏览器书签、随机切换壁纸、主题。
- **编辑态浮动工具栏**：「+ 添加组件」「↩ 撤销上一步」「全局设置」「完成编辑」；同时全部卡片进入可编辑态（柔和虚线边框 + 右下角缩放手柄 + 右上角「参数设置 / 删除」）。
- **框选多选与整体移动**：编辑模式下在空白网格里按下并拖出矩形框，命中的卡片一起高亮选中（`Shift` 按住为追加）；随后拖动任一张选中卡片即整组平移，相对位置与包围盒整体吸附保持不变，越界时整组一起停住。单击空白处先清空选中，再按一次才退出编辑。
- **可视化添加组件**：点「+ 添加组件」弹出居中模态框，左侧按「基础信息 / 内容订阅 / 效率工具」分类，右侧是该组件的**真实样式实时预览**与列 / 行数选择，确认后直接插入网格并持久化。
- **自动保存**：任何改动立即局部重绘并防抖 `POST /api/config`，右上角浮出「已保存」；校验不通过时提示「待完善」且不落盘。
- **撤销**：工具栏「↩ 撤销上一步」调 `POST /api/config/undo` 回滚到上次保存前。
- **快捷键**：搜索框内输入 `b` + 空格自动切到 B 站（依 `shortcut` 字段匹配）；`Ctrl/Cmd + K` 与 `/` 都能聚焦搜索框（在输入框里时不拦截）；`Esc` 关闭弹层。
- **随机壁纸**：顶部栏的随机按钮调 `/api/wallpaper/random`，换图后自动取色。
- **浏览器书签**：顶栏「书签」按钮打开浮层，支持标题 / 网址 / 文件夹搜索，`↑↓` 选择、`Enter` 打开。
- **快捷导航文件夹**：浏览态点文件夹弹出居中浮层直接跳转子网站；编辑态同一浮层变成编辑器——点条目就地改名称 / 网址 / 图标 / 底色，条目右上角 `×` 徽章可原地删除（列表内直接删，不必进单站表单），图标可直接拖拽调整顺序（指针落在目标左 / 右半边决定插到前面还是后面），底部「+ 添加网站」。改动即时保存。

### 24 列网格与尺寸吸附

- 网格为 **24 列 × 24px 行**，卡片用 `x` / `y` / `w` / `h` 定位。
- 顶部页眉是浮层，不占文档流高度，因此 `y` 最小为 **1**，卡片可以一直贴到页面最顶端，只有极小的上沿留白。
- 预设档位：微缩卡 `4×3`、紧凑卡 `6×4`、标准方卡 `8×6`、宽卡 `12×6`、通栏 `24×3`。
- 拖拽右下角手柄时，宽高落在某档位 **±14px** 内会自动吸附；越过阈值即解锁为自由微调。

### 二维自适应排版（无内部滚动条）

卡片容器是 `container-type: size` 的双向容器查询单元，组件内部全部用 `cqw` / `cqh` 决定字号、内边距与可见条目数：

- 列表类组件（`bilibili_live` / `rss_feed` / `world_clock` / `universal_http` / `quick_links` / `todo_memo` / `weather`）由 `attachListFitter()` 按卡片实际高度截断，放不下的部分收进「+N 项」角标，点开后才有 3px 极细半透明滚动条兜底。
- `bilibili_live` 用的是**「连续网格面积最大化求解器」**，同时吃「容器可用宽高」与「开播人数」，不再有离散断点：
  - 先按最小单列可读宽度 `155px` 求出当前宽度允许的列数上限 `maxCols = min(4, floor((W + gap) / (155 + gap)))`；
  - 遍历候选列数 `c = 1..maxCols`，算出行数 `rows = ceil(N / c)`、行高 `cellH = (H - gap * (rows - 1)) / rows`、单卡宽 `cellW = (W - gap * (c - 1)) / c`；
  - 只保留 `cellH >= 34` 的方案，按「单卡面积 `cellW * cellH` 最大 + 行高落进 `56~88px` 黄金区间加权」打分取最优。例：容器高 270px、开播 6 人 → 自动选中 `2 列 × 3 行`、`cellH ≈ 84px`，铺满容器无大片留白；
  - 只有「即使取 `maxCols` 列、`cellH` 仍小于 34px」（人多框矮）时，才按 `maxRows = floor((H + gap) / (36 + gap))` 截断并显示「还有 N 位开播」。
  - 求解结果写入容器 CSS 变量 `--cols` / `--cell-h` / `--grid-gap`，卡片内部尺寸全部是 `cellH` 的连续函数：头像 `clamp(24px, cellH * 0.62, 48px)`、主播名 `clamp(12px, cellH * 0.21, 16px)`；
  - 直播间标题在 `cellH >= 54px` 时显示（`clamp(11px, cellH * 0.16, 13px)`，单行省略），低于 54px 自动隐藏并让主播名垂直居中；分区/已播时长这一行同理在 `cellH >= 74px` 才出现。
  - 卡片缩放（`ResizeObserver`）与后台静默刷新导致人数变化时，都会实时重算列数与行高。
  - 「参数设置 → 布局偏好」默认「智能连续自适应」，另有「强制单行胶囊」「强制详细列表」两个手动覆盖项。
- **「还有 N 位开播 / 收起」是列表之外的独立底部栏**（`.live-footer`，`flex: none` 的流式子项，静态定位、不浮层），并同时阻断 `pointerdown` / `mousedown` / `touchstart` / `click` 的默认行为与冒泡，因此点击它只切换展示态，绝不会穿透到下方的 `<a href="live.bilibili.com/...">` 误跳直播间。
- 宽卡片（`min-width: 560px` / `900px`）下列表自动排成 2 / 3 列，避免长条留白。

### 内容缩放

两级相乘，只驱动卡片内部字号与间距，**不改卡片外框尺寸**（因此不影响布局与拖拽吸附）：

- 单卡：参数设置里的滑块，`80% ~ 150%`，写入 `widget.config.contentScale`，100% 时该字段不落盘。
- 全局：全局设置里的滑块，`85% ~ 130%`，写入 `settings.contentScale`。
- 快捷导航的图标尺寸由 JS 计算，会额外乘上生效倍率一起缩放。

### 组件一览

| 类型 | 分类 | 能力 |
| --- | --- | --- |
| `search` | 基础信息 | 引擎标签切换、`{q}` 占位符跳转、`快捷键 + 空格`切换、自定义提示文案；跟随全局「默认搜索引擎」 |
| `calendar` | 基础信息 | 实时数字时钟 + 星期、当月月历、今日高亮、前后翻月、回到今天；点日期可加日程（带完成勾选），单日最多 50 条 |
| `countdown` | 基础信息 | 多事件倒计时，天 / 时 / 分 / 秒实时跳动，过期高亮为红色；`compact` / `grid` / `detailed` 三种显示模式 |
| `weather` | 基础信息 | 单城市实况：温度、体感、湿度、风力风向、能见度、今日高低温与降水概率，附未来 3~4 天预报；矮卡片自动收起预报区。卡片够高时底部可选画「过去 – 今日 – 未来」最高温折线，过去 / 未来天数各自独立可调（0~7，可非对称如「前 3 后 7」），今日以高亮点和垂直参考线标出分界，点数多时自动降低标签密度 |
| `bilibili_live` | 内容订阅 | 关注 UP 主在播列表：头像粉色呼吸灯 + `LIVE` 角标、昵称、直播间标题、分区；连续网格求解器按容器宽高与开播人数实时求解最优列数与行高，内部元素尺寸随行高连续缩放；已播时长仅在拿到可信 `live_time` 时显示 |
| `rss_feed` | 内容订阅 | 填订阅地址与条数，服务端原生解析 RSS/Atom 并缓存 15 分钟；展示标题、来源、相对时间；高度不足折叠为「+N 篇」 |
| `quick_links` | 效率工具 | 网站图标网格，支持文件夹收纳、编辑态原位拖拽排序、图标留空时自动抓取高清 favicon（失败降级为首字色块）；编辑态点开文件夹可就地增删改子网站、拖拽调整子网站顺序 |
| `todo_memo` | 效率工具 | 卡片内直接输入待办、勾选完成，附随手便签（自动保存） |
| `world_clock` | 基础信息 | 任意多个 IANA 时区（内置北京/东京/首尔/新加坡/悉尼/迪拜/伦敦/巴黎/莫斯科/纽约/洛杉矶/圣保罗/UTC），秒级跳动，标注与本机时差 |
| `universal_http` | 效率工具 | **数据模式**：自定义方法 / URL / Headers / Body，按点分路径取数组，渲染列表或指标卡，可设轮询。**动作模式**：可配多个按钮，点击向后端脚本或 Webhook 发请求并浮出返回状态 |
| `custom_embed` | 效率工具 | **iframe 模式**：填任意 URL 与高度，经 `/api/embed` 穿墙代理渲染。**JSON 模式**：填接口 URL（经 `/api/proxy`）、数组路径、字段映射，渲染统一列表并按 `refreshSec` 定时刷新 |

## Chrome 书签同步

`chrome-bookmark-bridge/` 是一个 MV3 扩展，做两件事：把 Chrome 原生书签实时推到起始页，以及**接管新标签页**。

### 书签同步

1. `chrome://extensions` 打开开发者模式 → 「加载已解压的扩展程序」选中该目录。
2. 打开起始页，点顶栏「书签」按钮，显示「N 条 · M 夹」即同步成功。
3. 页面会把书签树 `POST /api/bookmarks` 缓存到后端，手机/其它设备打开同一台服务器也能看到。

书签浮层支持：左侧文件夹树、标题 / 网址 / 文件夹搜索、`↑↓` 选择、`Enter` 打开、搜索框为空时 `Backspace` 返回上级、网格 / 列表两种视图（选择记在 `localStorage`），以及每条的「+ 放到首页」——把该书签直接追加进第一张 `quick_links` 卡片。

### 接管新标签页

`manifest.json` 里声明了 `chrome_url_overrides.newtab`，装好扩展后新开标签页直接就是起始页：

- 用**全屏 iframe** 内嵌，而不是重定向，所以地址栏不会出现 `http://…:8090` 的二次跳动。
- 候选地址按 `startpage.local:8090` → `127.0.0.1:8090` → `localhost:8090` 顺序**串行**探活（单个 1.5s 超时）。串行而不是并行：本机回环约 2ms、局域网小主机约 20ms，并行竞速里局域网必输，候选顺序就形同虚设。
- **地址在扩展设置页里改**（工具栏扩展图标，或 `chrome://extensions` → 详情 → 扩展选项），不必改代码：主地址填了就固定用它，留空则按候选列表自动探测；「探测并打开起始页」会逐个探活并直接打开第一个可用的。
- iframe 6 秒没 `load` 时，回环地址自动降级到下一个候选；首选地址（非回环 / 手填）**不静默降级**，停在「起始页没有响应」并给出「重试 / 打开设置」。
- 自动探测的结果只记进 `startpageLastGood`，**永不写回主地址**——否则「留空 = 自动探测」第一次运行就失效了。

> 不想被接管的话，把 `manifest.json` 里的 `chrome_url_overrides` 整段删掉再重新加载扩展，书签同步功能不受影响。

安装细节、内网 IP 的 `matches` 配置、工作原理与常见问题见 `chrome-bookmark-bridge/README.md`。

## 扩展插槽

组件通过注册表挂载，新增类型不改底座：

```js
registerWidget('my_widget', {
  label: '我的卡片',
  description: '一句话说明',
  create: function (widget, ctx) {
    var root = el('div', 'w-mine');
    // 挂载时拉数据、绑定交互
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

可选钩子：

- `headAction`：挂到卡片头部（`bilibili_live` 的刷新按钮就是这么放的）。
- `tick(now)`：由全局 1 秒定时器驱动（`countdown` 与 `bilibili_live` 的已播时长靠它）。
- `resize(tier, box)`：卡片尺寸或档位变化后调用，适合重算截断。`tier` 为 `xs` / `sm` / `md` / `lg` 等档位，`box` 含实际 `width` / `height`。
- `update(widget, reason)`：配置变更后调用，实现里应自行判断哪些字段真正影响渲染，避免无谓重建（`custom_embed` 的 iframe 靠这个避免改标题时重新加载）。`reason` 为 `'global'` 时表示全局设置变了。
- `setEditing(editing)`：进入 / 退出编辑态的通知。
- `destroy()`：卡片销毁时调用，**务必在这里注销定时器**（联网组件要调 `silentRefresh.unregister(widget.id)`）。

联网组件还应调用 `silentRefresh.register(widget.id, { widget, button, run })` 接入统一轮询，`run()` 返回 `true`（成功）/ `false`（失败）/ `'skip'`（无需刷新）。`ctx.notifyChange(widget)` 会触发局部重绘与自动保存。

## 验证步骤

1. 启动服务，终端出现 `personal-startpage 已启动` 与访问地址。
2. 访问 <http://127.0.0.1:8090>，应看到默认卡片（搜索、日历、倒计时等）。
3. 搜索框输入 `b` + 空格，标签自动切到「B站」；再输入关键词回车，新标签打开 B 站搜索结果。
4. 点「编辑模式」→ 顶部浮现工具栏，卡片长出虚线边框与手柄；点「完成编辑」一切编辑元素消失。
5. 点「+ 添加组件」→ 选类型、调列/行数，右侧预览实时变化；确认后卡片插入网格。
6. 刷新页面，标题、卡片顺序与各项修改保持不变。
7. 打开 `data/config.json`，确认改动已写入且内容为缩进 2 空格的合法 JSON。
8. 校验失败路径：把某个引擎 URL 的 `{q}` 删掉，抽屉底部显示「待完善」，`data/config.json` 不变。
9. 改点东西后点工具栏「↩ 撤销上一步」，配置回到上一版。

### 自适应与缩放

10. 把「B站关注直播」卡片压矮 → 列数自动增加、行高按 `--cell-h` 连续收缩（头像与字号跟着变小），降到 `cellH < 54px` 时直播间标题自动收起、主播名垂直居中，全程**没有滚动条**。
11. 把任意列表卡片压到很矮 → 多余条目收进「+N 项」角标；点角标展开才出现 3px 极细滚动条。
12. 拖宽卡片到 560px / 900px 以上 → 列表自动从单列变 2 列 / 3 列。
13. 拖动右下角手柄，宽高在预设档位 ±14px 内会自动吸附。
14. 全局设置拖「内容缩放」→ 所有卡片内部字号一起缩放，卡片外框尺寸与位置不变；单卡参数里再调 `contentScale` 会在全局基础上再乘一层。

### 静默刷新

15. 加一张 B 站卡，打开 DevTools Network，约 60 秒后可见 `/api/bilibili/live` 自动请求，按钮呼吸一次。
16. 切到别的标签页等待 2 分钟再切回 → 立即补刷一次（超期），之后恢复正常节奏。
17. 把某卡 `refreshSec` 改成 0 → 不再自动请求，只剩手动刷新按钮。

### 接口自检

```bash
curl -i http://127.0.0.1:8090/api/config
curl -i -X POST http://127.0.0.1:8090/api/config -H "Content-Type: application/json" -d '{"settings":{}}'
curl -i http://127.0.0.1:8090/favicon.ico                                   # 204
curl http://127.0.0.1:8090/api/bilibili/live                                # 未配 Cookie 返回 no_cookie
curl "http://127.0.0.1:8090/api/weather?city=北京"
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=3"     # 首次 cached:false，再次 true
curl http://127.0.0.1:8090/api/bookmarks                                    # 无缓存时 empty:true
curl -X POST http://127.0.0.1:8090/api/proxy -H "Content-Type: application/json" \
  -d '{"targetUrl":"file:///etc/passwd"}'                                   # 400，非 http(s) 被拒
curl -X POST http://127.0.0.1:8090/api/proxy -H "Content-Type: application/json" \
  -d '{"targetUrl":"https://httpbin.org/put","method":"PUT","headers":{"X-Probe":"v4"},"body":"{\"a\":1}"}'
```

Docker 部署后确认容器健康：

```bash
docker compose ps          # STATUS 应为 Up ... (healthy)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8090/api/config   # 200
```

## 故障排查

**端口被占用**

启动日志会打 `启动失败：0.0.0.0:8090 已被占用，请换一个端口`。换端口或用 `--port` 指定。

**配置写坏了 / 页面变回默认卡片**

服务端读不到合法 JSON 时会把坏文件重命名为 `data/config.json.broken-<时间戳>` 并重建默认配置，日志里有对应提示。想找回内容就从 `data/backups/` 里挑一份快照，或直接改文件名恢复那个 `.broken-*`。

**改完配置但重启后没生效**

`static/` 与 `server.js` 在 Docker 里是 `COPY` 进镜像的，只改文件不重建容器不会生效：`docker compose up -d --build`。

**B 站直播卡一直提示未配置**

`global.bilibiliCookie` 必须含 `SESSDATA`。填的时候从浏览器 DevTools → Network → 任意 `bilibili.com` 请求里复制完整 `Cookie` 请求头。保存后接口只回掩码（`••••••` + 末 4 位），把掩码原样提交回来不会被覆盖成掩码本身。

**B 站接口返回 `error` 但 Cookie 看起来正常**

Cookie 会过期。重新复制一份即可。服务端有 `bilibiliRefreshSec`（默认 120 秒）缓存，别把前端轮询也调到很密，容易触发风控。

**天气查不到城市**

`city` 走 Open-Meteo 的 geocoding，中文名不一定命中。换成拼音或英文（`Beijing` / `Shanghai`）通常更稳。

**RSS 一直是空的**

先直接 curl 一次 `/api/rss?url=...` 看 `ok` 与 `error`。常见原因是订阅地址需要 UA、返回的不是 RSS/Atom，或响应超过 4 MB。缓存 15 分钟，调试时加 `force=1`。

**快捷导航图标是灰色块**

内网 / 回环地址故意不走外部图标服务（只会拿到占位图），改用 2.5 秒直连探测；探测失败才降级成首字色块。给该站点配好 `<link rel="icon">` 或手动填 `icon` 即可。

**iframe 嵌入的页面白屏**

目标站可能：
- 靠 JS 动态渲染，`/api/embed` 只能转发首屏 HTML；
- 依赖 Cookie / 登录态，代理不转发 `set-cookie`；
- 页面超过 6 MB 或 15 秒未响应，此时会渲染成 `502` 错误页。

**书签浮层显示「未同步」**

按顺序排查：扩展是否启用 → 设置页里的地址是否就是当前打开的地址（配置过地址后只认配置，未配置才回落到 `localhost` / `127.0.0.1` / 私有网段）→ 刷新一次页面让 content script 重新注入。桥接脚本匹配全部 http(s) 页面，换内网 IP 或域名都不用改扩展代码。

**新标签页打不开起始页**

到扩展设置页改地址（工具栏图标，或 `chrome://extensions` → 详情 → 扩展选项），保存后重开新标签页即可；不用改 `newtab.js`、不用重装扩展。点「填入当前正在使用的地址」可以取最近一次成功加载的地址。

**卡片内容被截断成「+N 项」**

这是设计行为：容器查询按卡片实际高度决定可见条目数，没有内部滚动条。拖高卡片，或点角标展开（展开后才有 3px 细滚动条）。

**B 站直播卡显示很小、或一直挂着「还有 N 位开播」**

先看卡片实际高度：求解器优先保证「完整容纳全部在播主播不截断」，在此前提下让单卡面积最大并把行高拉进 `56~88px`。因此人多框矮时列数会自动加到 4 列、行高降到 `34px` 下限；只有连这个下限都排不下，才会截断成「还有 N 位开播」。想手动锁死形态：卡片「参数设置 → 布局偏好」选「强制详细列表」或「强制单行胶囊」，默认「智能连续自适应」。把卡片拖高会立刻重算回更舒适的行高。

**已播时长这一行不见了**

这是刻意设计：只有后端返回的 `live_time` 有效（`> 0` 且在过去 48 小时内）并且当前行高 `>= 74px` 时，才渲染「已开播 X 分钟 / X 小时 Y 分」这一行。拿不到可信开播时间就整行不渲染，绝不显示编造的「刚刚开播」，此时直播间标题会自然落到垂直居中位置。

## 许可证

MIT