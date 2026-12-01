# personal-startpage

自托管个人起始页与信息聚合看板。V1 打通底座与交互骨架（可视化增删改卡片、布局排序、配置持久化）；V2 在此之上接入动态数据源与两种新卡片：B 站关注列表实时在播、任意网址 iframe 与内网 JSON API 卡片。浏览器书签扩展仍未接入。

## 技术选型

- 前端：纯原生 HTML/CSS/JS 单文件（`static/index.html`），零框架、零构建。
- 后端：`server.js`，仅使用 Node.js 内置模块（`http` / `fs` / `path`），无 npm 依赖。
- 存储：`data/config.json`（首次启动自动生成，写入采用「临时文件 + fsync + 原子 rename」）。
- 部署：`Dockerfile` + `docker-compose.yml`，挂载 `./data:/app/data`。

## 目录结构

```
personal-startpage/
├── server.js            # 静态托管 + /api/config REST API
├── package.json         # 仅声明启动脚本，无依赖
├── static/
│   └── index.html       # 单文件前端：主题、CSS Grid、设置抽屉、组件引擎
├── data/
│   └── config.json      # 持久化配置（首次启动缺失时自动生成）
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

## Docker 部署

```bash
docker compose up -d --build
docker compose logs -f
```

容器内固定 `TZ=Asia/Shanghai`、`restart: unless-stopped`，配置目录映射到宿主 `./data`。

停止与清理：

```bash
docker compose down
```

## API

### GET /api/config

返回完整配置对象。配置文件损坏时，服务端会把坏文件重命名为 `config.json.broken-<时间戳>` 并重建默认配置。

```bash
curl http://127.0.0.1:8090/api/config
```

### POST /api/config

请求体为完整配置对象，`Content-Type: application/json`。服务端做结构校验，通过后原子写盘并回传落盘后的配置。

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

### POST /api/proxy

代发 GET 请求，绕开浏览器 CORS，供 `custom_embed` 的 JSON 模式拉取内网其他端口（如 7788、8765）的数据。

```bash
curl -X POST http://127.0.0.1:8090/api/proxy \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"http://192.168.1.10:7788/api/status"}'
```

- `targetUrl` 必须是 http(s)，否则返回 `400`。
- 可选 `headers` 对象追加自定义请求头（键名限字母数字与 `-`）。
- 成功返回 `{ ok, status, contentType, data }`，`data` 为自动解析后的 JSON 或原文文本。
- 上游超时、连接失败、响应超过 2 MB 时返回 `ok: false` 与 `error`。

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

万能请求组件（`universal_http`）用的是同一接口的增强形态：

```bash
curl -X POST http://127.0.0.1:8090/api/proxy \
  -H "Content-Type: application/json" \
  -d '{"targetUrl":"http://192.168.1.10:8080/api/reboot","method":"POST","headers":{"X-Token":"abc"},"body":"{\"force\":true}"}'
```

- `method` 白名单为 `GET` / `POST` / `PUT` / `DELETE` / `PATCH` / `HEAD`，越界值退回 `GET`。
- `headers` 的键名限 `A-Za-z0-9-`，值截断到 1024 字符；`Content-Type` 未显式给出时，带 body 的请求自动补 `application/json; charset=utf-8`。
- `body` 可以是字符串（原样发送）或对象（序列化成 JSON）；`GET` / `HEAD` 忽略 body。
- 响应额外回传 `method`，便于前端在动作模式下确认实际动词。

### GET /api/rss

原生解析 RSS 2.0 / Atom，供 `rss_feed` 组件使用。不引第三方库，正则 + 实体解码完成。

```bash
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=10"
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=10&force=1"   # 跳过缓存
```

- `url` 必须是 http(s)，否则 `400`。
- `limit` 范围 1 ~ 50，默认 20。
- 返回 `{ ok, url, title, items: [{ title, link, date, source, summary }] }`，`cached: true` 表示命中 15 分钟服务端缓存（`RSS_TTL_MS`）。

### GET /api/wallpaper/random

返回一张随机壁纸的**原始外链**，前端再经 `/api/wallpaper/image` 代理加载（避免跨域污染 Canvas 导致取色失败）。

```bash
curl http://127.0.0.1:8090/api/wallpaper/random
curl "http://127.0.0.1:8090/api/wallpaper/random?api=<自定义壁纸API>"
```

- 不传 `api` 时取 Bing 每日壁纸池，10 分钟内复用同一批（随机取其一）。
- `api` 可返回 JSON（自动挑出图片地址字段）或直接 302 到图片。
- 上游不可用时兜底返回 picsum 随机图。

### GET /api/wallpaper/image

把远程图片代理成同源资源，供 `#bgLayer` 作为背景图使用。

### GET /api/favicon

为快捷导航抓取网站高清图标，返回图片流，可直接用作 `<img src>`。

```bash
curl "http://127.0.0.1:8090/api/favicon?url=https://github.com"
curl "http://127.0.0.1:8090/api/favicon?url=bilibili.com"     # 可省协议，默认补 https
curl "http://127.0.0.1:8090/api/favicon?url=http://192.168.1.100:8090"   # 内网地址
```

- 取图顺序：首页 `<link rel="icon">`（`apple-touch-icon` 优先，按 `sizes` 取最大）→ `/apple-touch-icon.png`、`/favicon.ico` 等常见路径 → favicon.im / iowen / DuckDuckGo / Google 图标服务兜底。
- **内网与回环地址不走外部图标服务**（只会拿到灰色占位图），改用 2.5s 短超时直连探测；失败时返回 `404`，前端自动降级为带底色的纯文字首字图标。
- 缓存两层：内存 7 天 + `data/favicon-cache/` 磁盘缓存（按 origin 哈希命名）；同一站点的并发请求会合并为一次抓取，抓取并发上限 4。
- 响应头带 `Cache-Control: public, max-age=604800`，浏览器侧同周复用。

### GET /favicon.ico

直接返回 `204 No Content`，消除浏览器每次访问产生的 404 日志。

## 配置结构

```json
{
  "version": 1,
  "settings": {
    "pageTitle": "我的起始页",
    "theme": "auto",
    "openInNewTab": true,
    "defaultEngineId": "google",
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
    { "id": "w_search", "type": "search", "title": "搜索", "w": 12, "h": 4, "config": { "engineId": "google", "placeholder": "" } },
    { "id": "w_calendar", "type": "calendar", "title": "日历与时钟", "w": 4, "h": 5, "config": {} },
    {
      "id": "w_countdown",
      "type": "countdown",
      "title": "倒计时",
      "w": 6,
      "h": 6,
      "config": { "events": [{ "id": "evt_new_year", "name": "元旦", "target": "2027-01-01T00:00" }] }
    }
  ]
}
```

字段约束：

- `settings.pageTitle`：非空字符串，最长 60。
- `settings.theme`：`auto` | `dark` | `light`。
- `settings.defaultEngineId`：必须是 `searchEngines` 里已存在的 `id`，否则退回第一个。搜索卡片自身的 `engineId` 优先；在全局设置里改默认引擎时，前端会同步改写已有搜索卡片，保证下次打开生效。
- `settings.background.mode`：`auto` | `gradient` | `solid` | `image` | `wallpaper` | `none`。
- `settings.background.blur` / `dim`：`0 ~ 30`（px）与 `0 ~ 85`（%），对应 `--wall-blur` / `--wall-dim`。
- `settings.background.wallpaperApi`：可选的自定义壁纸 API，最长 2048，留空走 Bing。
- `settings.background.tint`：布尔，是否允许壁纸取色覆盖主题色。
- `searchEngines[]`：至少 1 个、最多 30 个；`url` 必须是 http(s) 且包含 `{q}`；`id` 不可重复。
- `widgets[]`：最多 60 个；`w` 吸附到 12 列网格（3/4/6/8/9/12），`h` 为 48px 行数；`id` 不可重复。旧配置的 `colSpan`（1/2）会自动映射为 `w = 6 / 12`，无需手动迁移。
- `global.bilibiliCookie`：字符串，最长 4096，默认空。`GET /api/config` 只回传掩码（保留前若干位 + `hasCookie` / `hasSessData` 布尔），前端把掩码原样提交回来时服务端保留原值不覆盖。
- `global.bilibiliRefreshSec`：30 ~ 3600 的整数，默认 120。

## 前端交互

- **展示态 / 编辑态分离**：默认是纯净浏览态——没有拖拽手柄、没有卡片按钮、没有工具栏；顶部导航栏的「编辑模式」按钮是唯一入口。
- **编辑态浮动工具栏**：开启后顶部浮现半透明工具栏，含「+ 添加组件」「全局与壁纸设置」「完成编辑」；同时全部卡片进入可编辑态（柔和虚线边框 + 右下角缩放手柄 + 右上角「参数设置 / 删除」）。
- **可视化添加组件**：点「+ 添加组件」弹出居中模态框，左侧按「基础信息 / 内容订阅 / 效率工具」分类，右侧是该组件的**真实样式实时预览**与列/行数选择，确认后直接插入网格并持久化。
- **自动保存**：任何改动立即局部重绘并防抖 `POST /api/config`，右上角浮出「已保存」；校验不通过时提示「待完善」且不落盘。
- **快捷键**：搜索框内输入 `b` + 空格自动切到 B 站（依 `shortcut` 字段匹配），`Ctrl/Cmd + K` 聚焦搜索框，`Esc` 关闭弹层。
- **随机壁纸**：顶部栏的随机按钮调 `/api/wallpaper/random`，换图后自动取色。
- **护眼滑块**：全局设置里的「背景模糊度 0~30px」与「暗色遮罩浓度 0~85%」拖动即时生效并入配置。

### 二维自适应排版（无内部滚动条）

卡片容器是 `container-type: size` 的双向容器查询单元，组件内部全部用 `cqw` / `cqh` 决定字号、内边距与可见条目数：

- 列表类组件（`bilibili_live` / `rss_feed` / `world_clock` / `universal_http` / `quick_links` / `todo_memo` / `weather`）由 `attachListFitter()` 按卡片实际高度截断，放不下的部分收进「+N 项」角标，点开后才有 3px 极细半透明滚动条兜底。
- `bilibili_live` 在 `@container card (max-height: 230px)` 下切换为**紧凑胶囊模式**：隐藏直播间标题与已播时长，只留呼吸灯头像 + `LIVE` 角标 + 主播名，横向流式排列。
- 宽卡片（`min-width: 560px` / `900px`）下列表自动排成 2 / 3 列，避免长条留白。

### V1 组件

| 类型 | 能力 |
| --- | --- |
| `search` | 引擎标签切换、`{q}` 占位符跳转、快捷键前缀切换、自定义提示文案；跟随全局「默认搜索引擎」 |
| `countdown` | 多事件、实时刷新天/时/分/秒、过期高亮为红色 |
| `calendar` | 实时数字时钟 + 星期、当月月历、今日高亮、前后翻月、回到今天 |

### V2 组件

| 类型 | 能力 |
| --- | --- |
| `bilibili_live` | 关注 UP 主在播列表：头像粉色呼吸灯外圈 + `LIVE` 角标、昵称、直播间标题、分区标签、按 `live_time` 实时累加的已播时长（`HH:mm:ss`）、卡片头部手动刷新按钮；点击条目新标签页打开直播间。未配置 Cookie 时提示去设置填写，无人开播显示空状态；矮卡片自动转胶囊模式 |
| `custom_embed` | 双模式。模式 A（`iframe`）：填任意内网/外网 URL 与卡片高度，渲染圆角自适应 iframe。模式 B（`json`）：填接口 URL（经 `/api/proxy` 拉取）、数组路径（如 `data.list`，留空为根数组）、标题/副标题/跳转链接字段名，渲染统一风格的列表卡片并支持定时刷新 |

### V4 组件

| 类型 | 能力 |
| --- | --- |
| `rss_feed` | 填订阅地址与显示条数，服务端原生解析 RSS/Atom 并缓存 15 分钟；展示标题、来源、相对时间，点击新标签页阅读；高度不足自动折叠为「+N 篇」 |
| `world_clock` | 任意多个 IANA 时区（内置北京/东京/首尔/新加坡/悉尼/迪拜/伦敦/巴黎/莫斯科/纽约/洛杉矶/圣保罗/UTC 预设），秒级跳动，标注与本机的时差；随卡片宽高自动换行或单列 |
| `universal_http` | **数据读取模式**：自定义方法 / URL / Headers JSON / Body JSON，按点分路径取数组，渲染为列表或关键指标卡，可设轮询间隔（0 = 仅手动）。**动作触发模式**：渲染一个自定义名称的按钮，点击即向后端脚本或 Webhook 发请求并浮出返回状态 |

三类组件都通过 `registerWidget` 注册，添加组件弹窗自动归类出现。

## 扩展插槽

组件通过注册表挂载，新增类型不改底座：

```js
registerWidget('my_widget', {
  label: '我的卡片',
  description: '一句话说明',
  create: function (widget, ctx) {
    var root = el('div', 'w-mine');
    // 挂载时拉数据、绑定交互
    return { el: root, headAction: null, update: function (next) {}, tick: function (now) {} };
  },
  editor: function (widget, ctx) {
    return el('p', 'form-hint', '卡片参数表单');
  }
});
```

可选钩子：`headAction` 会挂到卡片头部（`bilibili_live` 的刷新按钮就是这么放的）；`tick(now)` 由全局定时器驱动，`countdown` 与 `bilibili_live` 的已播时长靠它每秒更新；`update(widget)` 在配置变更后调用，实现里应自行判断哪些字段真正影响渲染，避免无谓重建（`custom_embed` 的 iframe 靠这个避免改标题时重新加载）。

`ctx.notifyChange(widget)` 会触发局部重绘与自动保存；抽屉的「添加卡片」下拉会自动出现新类型。

## 验证步骤

1. 启动服务，终端出现 `personal-startpage 已启动` 与访问地址。
2. 访问 <http://127.0.0.1:8090>，应看到通栏搜索卡片、日历卡片、倒计时卡片。
3. 搜索框输入 `b` + 空格，标签自动切到「B站」；再输入关键词回车，新标签打开 B 站搜索结果。
4. 点右上角齿轮，改页面标题为任意文本，右上角浮出「已保存」；浏览器标签标题同步变化。
5. 抽屉内「添加卡片」选择「倒计时」→ 立即出现新卡片；点「↑」「↓」或拖拽标题行调整顺序，网格顺序同步变化。
6. 刷新页面，标题、卡片顺序与各项修改保持不变。
7. 打开 `data/config.json`，确认改动已写入且内容为缩进 2 空格的合法 JSON。
8. 校验失败路径：把某个引擎 URL 的 `{q}` 删掉，抽屉底部显示「待完善」，`data/config.json` 不变。
9. 接口自检：

```bash
curl -i http://127.0.0.1:8090/api/config
curl -i -X POST http://127.0.0.1:8090/api/config -H "Content-Type: application/json" -d '{"settings":{}}'
```

### V2 验证

1. `curl -i http://127.0.0.1:8090/favicon.ico` 返回 `204`，浏览器 Network 面板不再出现 favicon 404。
2. `curl http://127.0.0.1:8090/api/bilibili/live` 未配 Cookie 时返回 `{"status":"no_cookie",…}`。
3. 抽屉「全局配置」粘贴含 `SESSDATA` 的 Cookie → 保存后刷新页面，输入框显示掩码且状态变为「已保存（掩码显示，保持不动即不修改）」；重启服务后 `data/config.json` 里的 Cookie 仍是完整明文。
4. 添加「B站关注直播」卡片：已开播时显示头像呼吸灯 + `LIVE` 角标 + 已播时长（等 2 秒确认秒数在走）；点条目在新标签打开对应直播间；无人开播显示空状态。
5. 添加「自定义网址 / API」卡片，选模式 A 填 `http://127.0.0.1:8090/api/config`，确认 iframe 正常加载；再改卡片标题，确认 iframe 不重新加载（Network 面板无新请求）。
6. 同一组件选模式 B，接口地址填 `http://127.0.0.1:8090/api/config`、数组路径 `settings.searchEngines`、标题字段 `name`、副标题 `shortcut`，确认渲染出 5 条可点击的列表。
7. `curl -X POST http://127.0.0.1:8090/api/proxy -H "Content-Type: application/json" -d '{"targetUrl":"file:///etc/passwd"}'` 返回 `400`（非 http(s) 被拒）。

### V4 验证

编辑模式与展示态隔离：

1. 打开页面，确认**没有**任何拖拽手柄、卡片按钮或工具栏；顶部只有「编辑模式」「随机壁纸」「主题」三个按钮。
2. 点「编辑模式」→ 顶部浮现半透明工具栏（添加组件 / 全局与壁纸设置 / 完成编辑），卡片变虚线边框并长出右下角手柄与右上角按钮。
3. 点「完成编辑」→ 一切编辑态元素消失，回到纯净浏览态。

二维自适应（无内部滚动条）：

4. 把「B站关注直播」卡片拖到 3 行高 → 直播间条目变成横向胶囊（只剩呼吸灯头像 + `LIVE` + 主播名，标题与已播时长隐藏），且**没有滚动条**。
5. 把任意列表卡片压到很矮 → 多余条目收进「+N 项」角标；点角标展开才出现 3px 极细滚动条。
6. 拖宽卡片到 560px / 900px 以上 → 列表自动从单列变 2 列 / 3 列。

默认搜索引擎：

7. 全局设置里把「默认搜索引擎」改为 Google → 搜索栏标签立刻切到 Google，`data/config.json` 的 `settings.defaultEngineId` 为 `google` 且搜索卡片 `config.engineId` 同步为 `google`；刷新页面仍选中 Google。

壁纸与取色：

8. 点顶部「随机壁纸」→ 背景换成另一张图，几秒内 `--accent` 随图片主色变化（可在 DevTools 里看 `document.documentElement.style`）。
9. 全局设置里拖「背景模糊度」→ `#bgLayer` 的 `filter: blur(Npx)` 实时变化；拖「暗色遮罩浓度」→ `#bgLayer` 上方遮罩的 rgba alpha 实时变化；两者都写入 `background.blur` / `background.dim`。

新组件：

10. 添加「RSS 订阅」，填 `https://sspai.com/feed` → 出现标题、来源、「N 小时前」；点条目新标签打开原文。
11. 添加「世界时钟」，加北京/东京/纽约 → 秒级跳动，标注「同时区 / 快 N 小时 / 慢 N 小时」。
12. 添加「万能请求」，数据模式填 `https://httpbin.org/json`、数组路径 `slideshow.slides`、标题字段 `title` → 渲染列表；切到动作模式并把按钮名改成「重启小主机」→ 卡片变成一个按钮，点击后浮出 `HTTP 200 · …` 状态。
13. 接口自检：

```bash
curl "http://127.0.0.1:8090/api/rss?url=https://sspai.com/feed&limit=3"   # 首次 cached:false，再次 cached:true
curl  "http://127.0.0.1:8090/api/wallpaper/random"
curl -X POST http://127.0.0.1:8090/api/proxy -H "Content-Type: application/json" \
  -d '{"targetUrl":"https://httpbin.org/put","method":"PUT","headers":{"X-Probe":"v4"},"body":"{\"a\":1}"}'
```