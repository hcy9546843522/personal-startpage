# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 19667 行）。

---

## 1. 项目定位与技术栈红线

- **形态**：私有化自托管起始页 / 信息聚合看板。生产跑在一台 Debian 小主机的 Docker 容器内（`<prod-host>`），端口 **8090**。
- **架构**：纯原生 Node.js 后端（`server.js` 只 require `node:http|fs|fs/promises|path|zlib|crypto|os`；v23 起 `os` 用于主机探针）+ 单个原生 HTML 单页（`static/index.html`，CSS/JS 全内联）。
- **红线（违反即不予合入）**：
  1. **禁止 npm 依赖**（`package.json` 无 `dependencies`，`node_modules/` 已被 `.gitignore` + `.dockerignore` 排除）；**禁止前端构建工具**（无 webpack/vite/tsc/postcss，改完即生效）；**禁止外部 CDN**（无外链字体/JS，图标只用 emoji、站点 favicon 或 `/api/favicon` 代理）。
  2. 无数据库、无框架、无状态库，`data/*.json` 是唯一持久层。Node `>=18`（engines），镜像 `node:24-alpine`。

---

## 2. 核心文件与代码行号地图

### 2.1 文件职责

| 文件 | 职责 |
| --- | --- |
| `server.js`（5070 行） | 全部后端：静态托管 + 配置读写 + 7 类外部数据代理 + 书签落盘 + 消息收件箱 + 主机/服务探针 |
| `static/index.html`（19667 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表（13 个）/ 24 列网格 / 设置抽屉（v27：全局设置 4 个场景标签页 + 单卡三段式表单；v28：壁纸本地缓存优先 + 动态小数步进；v29：卡片隐藏/恢复 + 收件箱跑马灯；v30：倒计时临近优先排序） |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`）；compose 默认拉 `ghcr.io/<owner>/personal-startpage:latest`，本地改代码才启用注释掉的 `build: .` |
| `LICENSE` | MIT（2026），公开仓库门面必备 |
| `docs/` | `REFERENCE.md`（README 的深度附录：全量 API / 配置字段 / 交互细节）+ `preview.png`（README 顶部预览图，2560×1439 深色玻璃拟态截图；`.gitkeep` 已删除，勿再增删占位） |
| `.github/FUNDING.yml` | 赞助按钮配置：`custom: ["https://ifdian.net/a/balabalaxiaomoxian"]`（已定稿，README 赞赏区同步用 Shields 徽章按钮指向同一地址，不再引用 `docs/donate.png`） |
| `.github/workflows/docker-publish.yml` | push tag `v*` / 主分支自动构建 `linux/amd64,linux/arm64` 并推送 ghcr.io；主分支产物打 `edge` 标签，不覆盖 `latest` |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、按 `CANDIDATES` **串行**探测地址，见第 6 节第 6 条） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–58      头部注释、require（`http|fs|fs/promises|path|zlib|crypto|os`）、路径常量（DATA_DIR 30 / CONFIG_FILE 31 /
          BACKUP_DIR 33 / MAX_BACKUPS 34 / BOOKMARKS_FILE 37 / MESSAGES_FILE 41 / MESSAGES_MAX 42 /
          MESSAGE_BODY_MAX 43 / MESSAGE_TITLE_MAX 44 / MESSAGE_TOPIC_MAX 45）
46–49     v23 探针常量：SYSTEM_MONITOR_TTL_MS 47（5 s 缓存）、SYSTEM_PROBE_TIMEOUT_MS 48、SYSTEM_PROBE_MAX 49
58–243    CONFIG_VERSION=4（58）与 DEFAULT_CONFIG（61；global 段含 bilibiliCookie 64 / bilibiliRefreshSec 65 /
          notifyToken 67 / notifyForwardBarkUrl 69 / trustedLocalHosts 71 / secrets 73 /
          messageTtlHours 75 默认 0 = 永不过期）。
          首次启动的演示卡片（务必保持开箱可用、零 Key、不含私人信息）：
          搜索 104 / 日历 116 / 快捷导航 127（GitHub、维基、HN、B 站、少数派、知乎）/
          天气 147（城市「北京」，Open-Meteo 免 Key）/ 待办 159 / 倒计时 170 /
          世界时钟 187（北京·东京·纽约·伦敦）/ 万能请求 205（JSONPlaceholder 公开只读）/
          RSS 232（sspai.com/feed）。改默认布局要同步前端 RECOMMENDED_LAYOUT。
245–264   MIME_TYPES 静态文件后缀表
266–336   日志与工具：pad2 270、log 279、isPlainObject 283、isHttpUrl 287、maskCookie 304、hasSessData 333
337–403   命令行 parseArgs 358（默认 0.0.0.0:8090）
404–1396  配置校验与规范化（改 schema 必看）：validateGlobal 408（只保留白名单键 428–436）、
          validateNotifyGlobal 442（notifyToken 443 / notifyForwardBarkUrl 449 / messageTtlHours 466，
          上限 24×365 = 8760 h）、validateProxyGlobal 480（trustedLocalHosts 482 / secrets 501）、
          validateSettings 516、validateCountdown 654、snapWidth 724、clampCols 739、clampRows 745、
          migrateLegacyConfig 757、shrinkSearchCards 825、validateQuickLinkItem 844、validateQuickLinks 892、
          validateCalendar 974、validateTodos 1030、validateSystemMonitorConfig 1077、
          validateWidgets 1128（weather 卡片 config.city 兜底）、normalizeConfig 1281、
          publicConfig 1335（下发前掩码 Cookie 与 secrets）、restoreMaskedCookie 1362、restoreMaskedSecrets 1377
1397–1576 v10 配置历史快照：stableStringify 1405、listConfigBackups 1415、pruneConfigBackups 1429（保留 5 份）、
          snapshotConfig 1449、archiveConfigIfChanged 1484、handleConfigUndo 1510
1577–1687 配置文件读写（原子写入 + 串行队列）：writeChain 1581、queueWrite 1583、
          writeConfigAtomic 1589（临时文件+fsync+rename）、recoverBrokenConfig 1624、loadConfigFile 1638
1688–1747 HTTP 工具：sendJson 1692、sendText 1702、readBody 1712（上限 4 MB）
1748–2048 外部请求：B 站直播代理：BILI_FEED_URL 1752、BILI_UA 1754、UPSTREAM_TIMEOUT_MS 1756、
          PROXY_MAX_BYTES 1757、PROXY_METHODS 1759、normalizeBiliLiveTime 1805（真实开播时间解析）、
          normalizeBiliLiveItem 1819、extractBiliLiveList 1849、fetchBiliLive 1863、handleBiliLive 1918、
          AVATAR_MAX_BYTES 1972 / AVATAR_HOST_RE 1973、handleBiliAvatar 1975
          **能力边界（写文档/加功能前必读）**：`bilibili_live` 只走「关注列表」单入口 ——
          一次 `FeedList` 请求返回全部在播主播，**没有手填多个房间号的配置项，也没有逐房间轮询**；
          每个主播条目自带 `https://live.bilibili.com/<roomid>` 直达链接。要支持手填房间号必须新增
          接口与 config 字段（另起组件或新 handler），不得在文档里先写「填房间号」。
2049–2487 网站图标：内存+磁盘双层缓存（TTL 7 天）、FAVICON_CACHE_DIR 2055、FAVICON_TTL_MS 2056、
          FAVICON_CACHE_MAX 2062 / FAVICON_CONCURRENCY 2063、isPrivateHost 2251、faviconResolve 2347、
          faviconFor 2391、handleFavicon 2446
2488–3087 天气与通用穿墙代理：WEATHER_TTL_MS 2492、WEATHER_PAST_DAYS 2497（v25，7）、
          WEATHER_FORECAST_DAYS 2498（v25，8）、WEATHER_STALE_MAX_MS 2503、weatherCache 2504、
          WEATHER_CACHE_MAX 2505、weatherInflight 2507、GEO_CACHE_TTL_MS 2513 / GEO_CACHE_FILE 2515、
          GEO_TIMEOUT_MS 2520（5 s × 3 次重试）、GEO_MISS_TTL_MS 2523、
          describeWeather 2565、weatherCacheGet 2570 / weatherCacheSet 2580、
          weatherCacheGetStale 2592（24 h 兜底旧数据）、geoCacheGet 2601 / geoCacheSet 2612、
          fetchJsonWithTimeout 2667、resolvePlace 2682、weatherGeoError 2706、
          buildWeather 2711（Open-Meteo 免 Key，缓存 30 min，预报 8 s × 2 次重试；v25 用
          past_days=7&forecast_days=8 一次取全历史+预报，输出 trend{past[≤7],forecast[≤8]} 供折线图，
          今天 = 数组下标 WEATHER_PAST_DAYS，取不到时下标 0 兜底退化成旧版）、
          handleWeather 2839（同城并发合并，上游失败回退旧数据并打 stale:true）、
          isPrivateTargetHost 2897、isTrustedLocalHost 2912（v22：命中 global.trustedLocalHosts 才放行内网）、
          expandSecretPlaceholders 2933（v22：{{SECRET_KEY}} → global.secrets）、
          handleProxy 2945（POST 任意 URL → {ok,status,contentType,data}）
3088–3314 网页嵌入代理：EMBED_STRIP_HEADERS 3100、decompressBody 3129、decodeBodyText 3153、
          injectEmbedBase 3187、handleEmbed 3240（供 custom_embed 卡片用）
3315–3544 RSS/Atom 聚合：RSS_CACHE_MAX 3320、rssCache 3322（15 min，≤50 条）、parseFeedXml 3417（原生正则，
          频道级 link 兜底：item/entry 自身无 http(s) link 时继承 channel<->feed 级 link）、
          rssCacheGet 3454 / rssCacheSet 3464、handleRss 3472
3545–3815 随机壁纸：isPrivateHost 3553（**与 2251 同名不同实现，勿合并**）、fetchBingWallpapers 3570、
          handleWallpaperRandom 3619（v29：上游直接回 `image/*` 时按 content-type 提前返回跟随重定向后的最终地址；
          JSON 里的相对路径 / 协议相对路径按上游 origin 补全后再过 `isHttpUrl`）、handleWallpaperImage 3747
3816–4002 书签桥接：sanitizeBookmarkUrl 3821、sanitizeBookmarkTree 3836（≤8000 节点、深度 ≤16）、
          normalizeBookmarksPayload 3881、loadBookmarksCache 3906 / saveBookmarksCache 3920、
          handleBookmarks 3945
4003–4445 v21 统一消息收件箱：MESSAGE_LEVELS 4009、messagesWriteChain 4011、normalizeMessageLevel 4014
          （Bark level / ntfy priority 收敛四档）、clipText 4025、sanitizeStoredMessage 4030、
          writeJsonAtomic 4050、loadMessages 4074、
          messageTtlMs 4099（v25：global.messageTtlHours → 毫秒，0 = 永不过期）、
          isExpiredMessage 4106、purgeExpiredMessages 4117、
          queueMessagesTask 4132（读-改-写串行）、appendMessage 4139（最新在前，超 200 条滚动丢弃）、
          markMessagesRead 4150、clearMessages 4172、pickFirstString 4185、
          parseNotifyRequest 4199（全协议自适应：Bark 路径传参 / ntfy 纯文本 Body + 请求头 / 通用 JSON 与表单）、
          notifyAuthorized 4278（可选 global.notifyToken：**只拦写入**，?token= / Authorization: Bearer / X-Notify-Token；读列表、标已读、清空不校验）、
          forwardNotifyToBark 4292（可选 global.notifyForwardBarkUrl 异步转发，失败只记日志）、
          messagesSummary 4316、handleNotify 4332（GET/POST/DELETE + /api/notify/:topic）
4446–4676 v23 宿主机与服务探针（只读）：sampleCpuTimes 4459、readCpuUsage 4477（差分算实时占用）、
          readDiskUsage 4495（数据盘 statfs，失败退回根分区）、normalizeProbeServices 4522、
          collectProbeServices 4542（汇总各 system_monitor 卡片登记的服务，去重 ≤24）、
          probeService 4559（只取连通性/状态码/耗时，正文立刻丢弃）、collectSystemMonitor 4598、
          buildSystemMonitor 4644（5 s TTL + 并发合并）、handleSystemMonitor 4662
4677–5003 路由层：handleGetConfig 4681、handlePostConfig 4691（校验→快照→原子写）、sendFile 4768、
          serveStatic 4798、handleRequest 4838（路径→处理函数分发表：/favicon.ico 4856、
          /api/config/undo 4861、/api/bookmarks 4866、/api/notify* 4828、/api/system-monitor 4881、
          /api/config 4886、/api/bilibili/live 4900、/api/bilibili/avatar 4910、/api/favicon 4920、
          /api/weather 4930、/api/rss 4940、/api/wallpaper/random 4950、/api/wallpaper/image 4960、
          /api/proxy 4970、/api/embed 4980、未定义 /api/* 404 4946）
5004–5070 启动：main 5008、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
```

**本项目只有一个外部推送接收端**：`POST /api/notify`（v21 起，写入 `data/messages.json`，滚动保留最近 200 条）与 `POST /api/bookmarks`（扩展推送书签树）。

### 2.3 `static/index.html` 区块地图

```
1–7         head 元信息（8 起为 <style>）
8–3913      <style>：设计令牌 9（:root 9 / 暗色 42 / 毛玻璃 backdrop-filter 215）、展示态-编辑态隔离 410、
            v19 框选 354、@container card 宽度查询 764 / 高度查询 1281、.card-body 228、.modal-scrim 532、
            组件样式（custom_embed 列表 1168、rss 1246、world_clock 1286、
            universal_http 1344（v23 KPI 与徽章 1457、动作行编辑器 1551、
            **v27 响应式执行区 1587–1740（.card.is-uh-slim 1591 / 27px 细按钮 1616 / KPI 收缩 1624）、
            零占位反馈 1628–1685（.uh-toast 1630 成功胶囊 / .uh-errbar 1653 底部错误浮层）、
            .uh-inputbar 1688–1740（{{input}} 贴底输入条）、动作按钮 5 列 1744–1752、动作摘要胶囊 1753–1815、
            AI 快捷配置抽屉 1816–1822**）、快捷链接原位拖拽 1853）、双栏书签浮层 2169、
            截断角标 .fit-more 3046、双向容器查询 206（container-type: size 207）、
            四档密度 xs 3232 / sm 3377 / md 3446 / lg 3457、v17 直播弹性模板 3539、
            **v27 天气历史温度标签 .wx-trend-temp.is-past 2677**、v25 天气趋势图 .wx-trend 2665 / v26 非对称天数 2680、
            **v27 单卡三段式弹窗 2758、高级设置抽屉 .adv-details 2767、全局设置标签页 .settings-tabs 2870**、
            notification_inbox 3680（未读行 .ni-item.is-unread 3703、快捷已读 .ni-ack 3711、新消息浮窗 .ni-alert 3853）、
            v23 宿主机与服务探针 3843
3940–4149   内联脚本①：首屏快照零闪烁（readCache 3951、**v28 壁纸缓存 readWallCache 3993**、proxyUrl 4037、
            **v28 缓存优先取戳 4073–4092（命中则复用 stamp，否则现生成一次）**、
            **v27/v28 首屏防缓存戳 window.__bootWallStamp 4083 / __bootWallReused 4084**）
4151–4342   body DOM：<main class="grid" id="grid"> 4192、添加组件模态框 #addModalScrim 4196、
            全局与壁纸设置模态框 #settingsScrim 4233（#settingsBody 4243）、
            单卡参数设置模态框 #widgetModalScrim 4252（#widgetModalBody 4262）、
            书签浮层 #bmScrim 4271、设置抽屉 #drawer 4304、#toast 4342
4344–19666  主脚本
  4347–5403   常量与通用工具：el 4440、首屏快照 4420–4548（readBootEntry 4506、patchBootCache 4514）、
              attachListFitter 4592（真双向高度自适应截断器）、v15 局部静默轮询调度器 4825–5091
              （SILENT_REFRESH_DEFAULTS 4855、silentRefreshClamp 4874、门面 silentRefresh 4909）、
              fmtDateTime 5121、clampNumber 5139、**v28 HTTP_STEP_NUMBER 5151 / roundFloat 5159（浮点精度清洗）**、
              前端 normalizeConfig 5239（与服务端同口径）
  5404–5509   全局状态 state 5408、dom 5432
  5510–5715   组件注册表 WIDGET_RENDERERS 5523、registerWidget 5526、widgetLabel 5535、defaultWidget 5540
  5716–5928   search 5718（editor 5865）
  5929–6391   countdown 5940（tick 6138、editor 6260；v19 正计时 direction:'up' 同段；
              v24 渐进式披露：xs 只留单段核心数字、sm 给「天+小时」，md/lg 才是完整天/时/分/秒；
              v30 临近优先排序：countdownSortMode 5935（默认读法都走它）、orderedIndexes 5971（四段桶 + 距离升序）、
              rebuild 6079 内按 orderedIndexes 重排 DOM、tick 6138 顺序签名变化才重建、排序下拉 6284）
  6392–6936   calendar 6394：closeCalendarPop 6517、renderMonthGrid 6764、editor 6879
  6937–7688   bilibili_live 7165：parseBiliTime 6962、v17 连续网格求解器 6917（solveLiveGrid 7097）、
              applyLiveGrid 7258、refreshLayout 7295、showState 7340、renderList 7368、editor 7622
  7689–8333   custom_embed 7785：copyTextToClipboard 7696（非安全上下文退化 legacyCopyText 7710，生产 http
              内网地址必须保留兜底）、pickByPath 7733、**v28 displayValue 7754 / displayNumber 7773**、
              renderIframe 7840、renderApiList 7982（v20 布局自适应 auto/grid/single + 紧凑拆分 + 点击复制）、
              editor 8120
  8334–8614   rss_feed 8352（showState 8410、load 8462、editor 8564）
  8615–8896   world_clock 8707：zoneOffsetMinutes 8635、fmtZoneTime 8665、tick 8770、editor 8811
              （v24 xs 改等列紧凑瓷砖，日期/时差在 xs 与窄卡收起）
  8897–10969  universal_http：**v28 动态步进 expandHttpStateVars 9097（parseStepNumber 9091，
              HTTP_STEP_NUMBER 支持整数/小数/正负/科学计数法；结果走 roundFloat）**、
              **v27 通用交互变量 {{input}}：解析 parseHttpInputPlaceholder 9149、firstHttpInputSpec 9180、
              hasHttpInputVar 9193、递归下降求值 evalHttpInputMath 9201（禁止 eval；v28 支持 `.5` 写法）、
              代入 applyHttpInputVars 9267**、v23 KPI 主指标头 / 语义化徽章 8867 起（resolveHttpBadges、
              normalizeHttpKpis、matchHttpBadge、pickStatePath）、
              **v26 单卡配置整份复制 / 粘贴覆写 9180–9511（业务键白名单 HTTP_CFG_BUSINESS_KEYS 9298、
              实例键 HTTP_CFG_INSTANCE_KEYS 9306、httpBusinessConfigOf 9370、buildHttpConfigPrompt 9386、
              parseHttpBusinessConfig 9451、applyHttpBusinessConfig 9491、面板 buildHttpConfigTransfer 9542）**、
              registerWidget 9622（**v27：成功胶囊 toastEl 9636 / 错误浮层 errBar 9641、
              单行条切换 applySlim 9674 + measureSlim 9683、{{input}} 输入条 closeInputBar 9712 /
              openInputBar 9718 / submitInputBar 9728**、showState 9833、buildRequest 9850、
              actionSummary 10013、runAction 10024、**v23/v28 KPI 主指标头 buildHttpHeader 10139**、
              paintActionHeader 10172、fetchState 10183、renderDataResult 10201、render 10264、
              resize 10308（尺寸变化同步单行条）、editor 10330（AI 快捷配置抽屉、动作摘要胶囊、动作明细编辑，
              末尾挂载转移面板））
  10970–12171 quick_links：quickLinkIcon 10973、quickLinkIconNode 11047、buildQuickLinkFields 11133、
              文件夹浮层 11110（openQuickFolderPop 11243）、registerWidget 11515（render 11844、editor 11985）
  12172–12436 todo_memo 12174（renderList 12211、addTodo 12262、relayout 12335、editor 12375）
  12437–13366 weather：buildWeatherDetailUrl 12446、**v26 趋势窗口（TREND_PAST_MAX 12484、
              trendWindowOf 12489 —— 兼容旧 trendRange、trendRangeOf 12523 仅作旧调用适配）**、
              registerWidget 12529（weatherSig 12603、applyHeightTier 12642、layoutTrend 12703、
              drawTrend 12753 原生 SVG 折线图**（v27：过去段温度标签，样式 .wx-trend-temp.is-past）**、
              render 12992、load 13110、editor 13225 含开关 + 过去/未来天数输入）
  13367–14121 notification_inbox：NOTIFY_LEVEL_TEXT 13370、notifyLevelText 13372、fetchNotifyList 13377、
              registerWidget 13675（showState 13721、ackMessage 13836、render 13863
              卡片主面板只列未读 + 行尾 .ni-ack 快捷已读、load 13979、editor 14039）
  14122–14520 system_monitor：sysFmtBytes 14125、sysPct 14145、registerWidget 14151
              （showState 14171、makeTile 14200、buildTiles 14219、buildServices 14236、buildDetail 14274、
              buildMini 14300、render 14329、load 14359、editor 14424、addRow 14443、syncServices 14468）
  14521–14996 外观：resolvedTheme 14525、applyTheme 14531、applyPageTitle 14541、wallpaperProxyUrl 14557、
              **v28 壁纸本地缓存：WALLPAPER_CACHE_KEY 14582、readWallpaperCache 14587、writeWallpaperCache 14606、
              currentWallpaperApi 14621、reusableWallpaperStamp 14627、applyWallpaperStamp 14636、
              readWallpaperStamp 14642**、**v27/v28 wallpaperCacheBust 14651（(url,{fresh}) 签名）**、
              rememberWallpaper 14685、applyWallpaperVars 14713、applyPalette 14767、extractPalette 14855、
              applyWallpaper 14908（opts.fresh）、randomWallpaper 14943、applyBackground 14965
  14997–16282 网格与卡片：cardTitleText 15001、GRID_COLUMNS=24 14821 与 GRID_ROW_PX=24 14822、
              内容缩放 effectiveContentScale 15051 / applyContentScale、applyCardSize 15142、
              密度四档 SIZE_TIERS 15166 + ensureCardSizeObserver 15247、createCardElement 15283、
              拖拽缩放吸附 measureGridMetrics 15403、编辑态自由拖拽与碰撞避让（nearestFreeSlot 15992、
              findFreeSlot 16049、ensureWidgetCoords 16072）、renderAll 16182、updateEmptyHint 16201、
              patchWidgetCard 16208、appendCard 16236、startTicker 16268
  16283–16406 保存：validateClientConfig 16287、showToast 16329、scheduleSave 16338、flushSave 16344（防抖 POST）
  16407–18631 设置抽屉与模态框：formField 16452、renderGlobalForm 16468、renderGlobalExtra 16546、
              renderEngineList 16835、renderWidgetList 16842、buildWidgetEditor 16966
              **（v27 三段式：标题+缩放同行，组件可返回 {main, advanced}）**、
              **buildAdvancedDetails 17119（默认折叠的「高级设置 ▸」抽屉）**、buildContentScaleField 17135、
              renderAddTypeOptions 17278、**bindScrimClose 17404（v25 遮罩拖拽划选误关闭守卫，全部浮层统一走它）**、
              renderDrawer 17437、openDrawer 17445、closeDrawer 17453、setEditing 17463、
              单卡参数设置模态框 openWidgetModal 17607 / closeWidgetModal 17618、openSettingsModal 17627、
              **v27 全局设置 4 个场景标签页：SETTINGS_TABS 17837、switchSettingsTab 17846、
              renderSettingsModal 17861**（含 v25 受信任内网主机、secrets 键值对、导出/导入配置）、
              isMaskedSecretValue 18226、importConfigText 18301、添加组件模态框 openAddModal 18418 /
              closeAddModal 18431
  18632–19666 事件绑定与启动：bindGlobalEvents 19397（含 bindScrimClose 接线）、
              focusSearchWidget 18640、renderBookmarksPanel 19203、applyBookmarkTree 19302、
              openBookmarks 19358、loadConfig 19583、configFingerprint 19599、init 19619
              （两阶段启动：先 localStorage 快照零等待出画面，再后台静默校准）
```

行号会随迭代漂移：**改动跨越上述边界时请同步更新本节**。

---

## 3. 数据持久化与 Schema 契约

| 路径 | 作用 | 关键字段 |
| --- | --- | --- |
| `config.json` | 唯一配置真源 | `version`(4) / `global.bilibiliCookie`、`bilibiliRefreshSec`；**v21 可选** `global.notifyToken`（收件箱鉴权，空=不鉴权）、`global.notifyForwardBarkUrl`（收到消息后异步转发到 Bark）；**v22 可选** `global.trustedLocalHosts`（字符串数组，如 `["<lan-host>:8123"]`，放行内网代理目标）、`global.secrets`（键值映射，下发前掩码、保存时回填）；**v25 可选** `global.messageTtlHours`（0 = 永不过期，上限 8760 = 365 天；到期消息在读取时自动隐藏）、`widgets[type=weather].config.trendRange`（v25 旧字段：0 关闭 / 3 / 7 / 15 对称范围，仍兼容）、**v26 可选** `trendShow`（布尔，默认 true；false 隐藏折线图）、`trendPastDays`（0–7，默认 3）、`trendFutureDays`（0–7，默认 3）——**只要出现任一 v26 字段，旧 `trendRange` 立即失效**（迁移规则：旧值为 0 → `trendShow:false`；旧值 3/7/15 → 过去与未来各取同值；字段全缺 → 3/3）/ `settings.pageTitle,theme,openInNewTab,defaultEngineId,contentScale(0.85–1.3),background{mode,value,blur,dim,wallpaperApi,tint},searchEngines[{id,name,shortcut,url 含 {q}}]` / `widgets[{id,type,title,w,h,colSpan,x,y,hidden?,config}]`；**v29 可选** `hidden`（布尔，默认 false，缺省不写入、`false` 会被 `validateWidgets` 删掉；只表示主界面不渲染/不轮询/不占网格，卡片配置完整保留，可从「已隐藏的卡片」恢复；`collectProbeServices` 跳过隐藏的 `system_monitor`）；**v30 可选** `widgets[type=countdown].config.sortMode`（缺省 = `nearest` 临近优先；只持久化显式 `manual`，其它值都会被删掉） |
| `bookmarks.json` | 扩展推送的书签树 | `{tree, stats{folders,links}, updatedAt, source}`，≤8000 节点 / 深度 16 |
| `messages.json` | **v21** 统一消息收件箱（Bark / ntfy / Webhook 共用） | `{items:[{id,topic,title,body,url,level,read,createdAt}]}`，最新在前，滚动保留最近 `MESSAGES_MAX=200` 条；单条正文 ≤4000 字符、标题 ≤200、topic ≤60 |
| `backups/config-<ISO>.json` | 每次写入前自动快照 | 轮转保留 `MAX_BACKUPS=5` 份，供 `/api/config/undo`；`favicon-cache/` 为图标磁盘缓存（TTL 7 天） |
| `config.json.broken-<ts>` | `recoverBrokenConfig` 隔离出的坏文件 | 仅在配置损坏时出现 |

**v27 前端结构约定（不新增任何配置字段，纯 UI 重组）**
- **全局设置**：`renderSettingsModal`（17861）用 `SETTINGS_TABS`（17837）把既有字段切成 4 个标签页 ——
  「外观与壁纸」/「布局与交互」/「凭据与安全」/「备份与数据」；`switchSettingsTab`（17846）**只做显隐不重建表单**，
  已输入的草稿不会丢。新增全局设置项时挂到语义最贴切的 panel，不要新开标签页。
- **单卡参数**：`buildWidgetEditor`（16966）统一三段式 —— ① 标题 + 内容缩放同行双列；
  ② 中部只留 2~4 个高频参数；③ 低频极客项由组件 `editor` 返回 `{ main, advanced }`，
  经 `buildAdvancedDetails`（17119）收进默认折叠的原生 `<details>`「高级设置 ▸」。
  旧签名（直接返回节点）仍被兼容，整体留在中部。
- **`universal_http` 设置面板**：AI 配置搬运收进顶部 `details`（`buildHttpConfigTransfer` 9542）；动作按钮列表渲染成单行摘要胶囊
  （`summary` + 颜色圆点 + 标签 + 方法 + 短路径），点开才展开 headers / body。
- **`{{input}}` 交互变量**（前端专用语法，**不写入 config 之外的结构、不影响 schema**）：
  `{{input}}` 原样代入 / `{{input:输入小时数}}` 自定义提示词 / `{{input * 3600}}`、`{{input + 1}}`
  四则运算（仅 `+ - * /`、括号、负数、小数，**递归下降求值，禁止 eval / Function**）。
  解析入口 `parseHttpInputPlaceholder`（9149）、`firstHttpInputSpec`（9180）、`applyHttpInputVars`（9267）；
  点击含变量的按钮会先弹卡片内贴底输入条（`openInputBar` 9718），回车提交 / Esc 取消。
  模板提示词（`buildHttpConfigPrompt` 9386）必须同步列出该语法。

**v28 前端约定（同样不新增配置字段，纯前端行为与本地缓存）**
- **壁纸本地缓存优先**：`startpage_wallpaper_cache`（`WALLPAPER_CACHE_KEY` 14582）是**独立于
  `startpage_boot_cache` 的第二个 localStorage 键**，结构 `{api, url, stamp, savedAt}`。
  `api` 存生成这张图的 `wallpaperApi` 源，源一变缓存即失效；`stamp` 就是那次实际请求用的 `_t` 值。
  首屏脚本（3988–4092）与主脚本共用同一键名与同一套取戳规则，**改一处必须同步改另一处**。
- **动态步进支持小数**：`{{data.xxx + 0.5}}` / `- 0.25` / `+ .5` 都合法，
  操作数正则统一走 `HTTP_STEP_NUMBER`（5151），结果统一走 `roundFloat`（5159）。
- **KPI 数值展示**：`buildHttpHeader`（10139）与数据指纹都走 `displayNumber`（7773），
  接口返回 22.5 就显示 22.5，不再被取整抹掉；`22.0` 显示成 `22`，不做无意义补零。

**v29 前端约定（隐藏/恢复 + 收件箱跑马灯）**
- **卡片隐藏 / 恢复**：`hidden: true` 只表示主界面不渲染、不占网格、不注册静默轮询，卡片全部配置（API / headers / URL / 布局参数）原样保留。
  入口：卡片编辑态工具条「隐藏」、设置抽屉组件列表「隐藏」、单卡参数弹窗底部「隐藏此卡片」；
  恢复入口：设置抽屉与「添加组件」模态框底部的「已隐藏的卡片（N）」区（`renderHiddenWidgetsInto` 17569 / `syncAddHiddenWidgets` 17596），
  每项有「恢复显示」与「彻底删除」。恢复时若原坐标被占用，由 `nearestFreeSlot` 自动找最近空位。
  `hideWidget`（17517）/ `restoreWidget`（17536）只改 `hidden` 并 `scheduleSave(0)`；坐标补算、推荐布局复位、拖拽避让、框选、同类刷新、上/下移排序均跳过 `hidden === true` 的卡片。
- **收件箱跑马灯**：只在「多于 1 条未读」且「单份内容总宽 > 容器可见宽度」时才克隆一份副本循环滚动（`ni-ticker.is-scrolling`），
  单条未读或内容放得下时保持静态（`is-static`）、禁止克隆、停止动画；悬停暂停滚动（`animation-play-state: paused`）。
  点击条目（含克隆副本，事件委托）→ 自动标为已读 `ackMessage(item.id)`，有合法 `http(s)` 的 `url` 则新标签打开，否则打开对应频道的消息中心。

**v30 前端约定（倒计时临近优先排序）**
- **两种模式**：`nearest`（默认，缺省即此）按「离现在多远」由近到远；`manual` 保持添加顺序。
  读法唯一入口是 `countdownSortMode(config)`（5935）：只有显式 `manual` 才返回 `manual`，非法值/缺省一律按 `nearest`，**旧配置零迁移即生效**。
- **排序算法** `orderedIndexes(events, now)`（5971）只返回原数组下标的重排序列，**不改 `config.events` 源顺序**；
  分四个桶（桶升序 → 同桶按 `|target − now|` 升序 → 相同用原下标兜底保证稳定）：
  0 进行中（倒数未到期 / 正计时已起算）；1 已过期（最近过期的在前）；2 未开始（正计时还没到起点，最快开始的在前）；3 目标时间无效（沉底）。
- **跨桶重排时机**：`rebuild()`（6079）用 `orderSig = order.join(',')` 记录当前顺序签名；
  `tick()`（6138）只在 `nearest` 模式下比对 `orderedIndexes(events, now).join(',') !== orderSig` 时才 `rebuild()`，
  平时每秒只刷读数不重建 DOM；`manual` 模式完全跳过这段。
- **编辑面板**（6284）：排序方式下拉，`nearest` 时 `delete widget.config.sortMode`（不落盘），`manual` 才写 `sortMode:'manual'`。
- **双端同口径**：服务端 `validateWidgets`（server.js 1231）与前端 `normalizeConfig`（5239，v30 判定在 5324）都只保留 `manual`，其它值一律 `delete`。

**契约要求**
1. 新增字段必须**可选且有默认值**，走 `normalizeConfig` / `migrateLegacyConfig` 兜底；旧配置文件必须仍能启动。
2. `CONFIG_VERSION` 升级必须先在 `migrateLegacyConfig`（server.js 757）补迁移分支，**不得直接改字段含义**。
3. `global.bilibiliCookie` 是 2 年有效真实凭据：服务端掩码下发、`restoreMaskedCookie` 回填；**禁止在日志、错误、响应中输出未掩码 Cookie**。
4. `widgets[].w/h` 是 24 列 × 24px 网格单位（不是 cols/rows），另有 `x/y/colSpan`；尺寸换算只走 `snapWidth`/`clampCols`/`clampRows`。
5. 小主机上的 `data/` 是**线上真实数据**（用户布局 + Cookie）；本机 `data/` 只是调试副本，同步时不得覆盖远端 `data/`。
6. 前端 localStorage 只存**可重建的缓存**（配置快照、壁纸缓存 URL、列表数据），绝不存明文凭据；
   清掉 localStorage 页面必须仍能正常工作（最多多一次网络请求）。

---

## 4. 隐私与安全铁律

1. `data/`、`*.tar.gz`、`*.tgz`、`*.zip`、`.env*`、`*.log`、`*.broken-*` 已在 `.gitignore`；**禁止 `git add -f` 绕过**，提交前必须目视 `git status`。
2. 严禁把真实 Cookie / SESSDATA / 内网地址 / 书签内容写进代码、注释、测试或提交说明；示例用 `<masked>` 占位。
3. 既有安全校验**不得删除或放宽**：
   - `isHttpUrl` / `sanitizeBookmarkUrl` / `bmIsSafeUrl`：只放行 `http(s)`，拒 `javascript:`、`data:`；
   - 两处 `isPrivateHost`（2251、3553）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；**v22 起 `handleProxy` 唯一放行通道是 `isTrustedLocalHost`（2912，配合 `isPrivateTargetHost` 2897）——只认用户显式配置在 `global.trustedLocalHosts` 里的主机:端口，默认仍是全量拦截，禁止放宽为通配或前缀匹配**；
   - `EMBED_STRIP_HEADERS`：转发前必须剥掉 `x-frame-options` / `content-security-policy*` / `set-cookie` 等；
   - `readBody` 的 `MAX_BODY_BYTES`（4 MB）与各代理 `*_MAX_BYTES` 上限。
   - 外部资源一律经后端代理，前端不直连，保持单一可审计出口。
4. 服务默认监听 `0.0.0.0:8090`（局域网可用）；**本项目无鉴权**（`global.notifyToken` 只保护收件箱写入，不是登录态），不得直接暴露公网。
5. `global.secrets` 与 `global.bilibiliCookie` 同等对待：`publicConfig`（1335）下发前掩码、`restoreMaskedCookie`（1362）/`restoreMaskedSecrets`（1377）保存时回填；`{{SECRET_KEY}}` 占位符只在服务端 `expandSecretPlaceholders`（2933）展开，**明文永不进入前端与日志**。

---

## 5. 部署与双端同步

**本机（Windows 开发机，端口 8090）**
```bash
cd "<repo>" && node --check server.js                      # 语法校验
netstat -ano | grep -E ":8090\s+0\.0\.0\.0:0\s+LISTENING"   # 查占用 PID
taskkill //PID <PID> //F                                    # 停旧进程
nohup node server.js > /tmp/server-8090.log 2>&1 &          # 重启
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8090/
```

**同步到生产小主机（下文统一用 shell 变量 `PROD_HOST` 表示 SSH 别名或 `user@host`，`DEPLOY_DIR` 表示部署目录，均按实际填写）**
```bash
PROD_HOST="<prod-ssh-alias>"       # SSH 别名，或写成 <user>@<prod-host>
DEPLOY_DIR="<deploy-dir>"          # 例：/opt/<app>/<repo>，按实际填写
cd "<repo>"
# 1) 打包：严格排除 data/、.git/、node_modules/、日志与坏文件
tar czf "$TMPDIR/ps.tar.gz" --exclude=./data --exclude=./.git --exclude=./node_modules \
  --exclude='*.log' --exclude='*.broken-*' .
scp -o BatchMode=yes "$TMPDIR/ps.tar.gz" "$PROD_HOST":/tmp/ps.tar.gz
# 2) 解压覆盖并核对 data/ 指纹未变（前后两次必须一致，否则立即停止回滚）
ssh -o BatchMode=yes "$PROD_HOST" "cd $DEPLOY_DIR && \
  md5sum data/config.json data/bookmarks.json && tar -xzf /tmp/ps.tar.gz -C . && \
  md5sum data/config.json data/bookmarks.json"
# 3) 重建容器（static/ 与 server.js 在镜像内，改前端也必须 --build）
ssh -o BatchMode=yes "$PROD_HOST" "cd $DEPLOY_DIR && docker compose up -d --build"
# 4) 验收
curl -s -o /dev/null -w "%{http_code}\n" "$PROD_URL"   # 例：PROD_URL="http://<prod-host>:8090/"
ssh -o BatchMode=yes "$PROD_HOST" "docker ps --filter name=personal-startpage --format '{{.Status}}'"
```
小主机**没有 rsync**，只能 `tar | ssh` 或 `scp`；容器只挂载 `data/`。

---

## 6. 后续开发与验收约定

1. **局部精准修改**：只在目标函数/区块内动刀，禁止顺手重构、格式化或删除无关代码；新能力优先走"新组件 / 新函数 / 新文件"，不改旧路径行为。
2. **先定位行号再改**：用第 2 节跳读 + `grep -n` 确认，绝不整文件重写（18k 行，整写必丢代码）。
3. **默认验收只做这些**：`node --check server.js`；内联 `<script>` 段语法校验；`curl` 探测 `/` 与 `/api/config` 返回 `200`；重启 8090 后确认正常。
4. **不要默认启动无头浏览器跑端到端测试**（慢且易误判）；仅当改动涉及网格求解器、拖拽碰撞、书签键盘流等强交互时按需启用，用完清理脚本。
5. 提交信息沿用风格 `feat(vNN): …` / `fix(scope): …` / `docs: …`，一次提交只做一件事；收尾自查 `git status` 只有预期文件、`data/` 零改动、远端容器 healthy。
6. **`newtab.js` 的地址探测必须串行，禁止改回 `Promise.all`**：并行是「谁先响应谁赢」，本机回环 ~2ms、局域网小主机 ~22ms，并行竞速中局域网必输，`CANDIDATES` 顺序形同虚设；一旦选中本机就会 `rememberAddr` 记死，此后每次开新标签页都连本机那份未同步的配置（RSS 源、布局全错位）。配套不变式：① 回环地址（`127.0.0.1`/`localhost`/`::1`）永不写入 `chrome.storage`；② `boot()` 读到回环地址不直接采用，改为重新探测；③ 首选地址（非回环 / 用户手动指定）加载超时**不自动降级**，停在错误态由用户决定。
7. **`universal_http` 的复制 / 粘贴覆写走键白名单**：复制只导出 `HTTP_CFG_BUSINESS_KEYS`（static/index.html 9298），
   粘贴只认这组键、并静默丢弃 `HTTP_CFG_INSTANCE_KEYS`（9306）。新增任何业务字段时必须同步加进白名单，
   否则「复制空白模板」与 AI 提示词都学不到它；`id / x / y / w / h / colSpan / title / contentScale` 永远不进业务配置。
8. **天气趋势窗口只有一个真源**：`trendWindowOf`（12489）同时服务卡片绘制与参数设置；`trendRangeOf`（12523）
   只是旧配置适配层 —— 新代码禁止直接读 `cfg.trendRange`，否则「前 3 后 7」会被旧字段覆盖回对称范围。
9. **`universal_http` 卡片反馈只许绝对定位**：成功 = `.uh-toast`（1630）贴右上角胶囊、3 s 淡出且
   `pointer-events:none`；失败 = `.uh-errbar`（1653）贴底浮层带关闭按钮；`{{input}}` 输入条 =
   `.uh-inputbar`（1688）同样贴底。三者都 `position:absolute`，**任何情况下不得改回文档流内块级反馈**，
   否则会撑爆卡片触发内部滚动条。成功反馈默认只显示「✓ 已执行」，**仅当动作显式配了 `extractPath` 才回显提取文本**，
   禁止再把原始 JSON 响应打印进卡片。
10. **单行横条模式靠 JS 打 class，不靠容器查询**：`.card.is-uh-slim`（1591）由组件 `resize`（10308）按
   真实边框盒高度切换（阈值 130px）；CSS 容器查询选不中容器自身，`.w-universal.is-slim > .uh-holder`
    必须用 `>` 精确命中内容槽，写成 `> div` 会把绝对定位浮层卷进 flex 排布并让错误条常驻显示。
11. **壁纸直链必须带防缓存戳，但戳要能被复用（v28 缓存优先）**：
    `wallpaperCacheBust(url, { fresh })`（14465）对 http(s) 直链统一挂 `_t=<时间戳>`
    （已有 `?` 用 `&`，已有 `_t=` 就地替换），`applyWallpaper`（14908）持久化与快照仍写**原始地址**。
    取戳顺序固定为三条，**不得回退成「每次现生成」**：
    ① `fresh:true`（只有「随机换一张」传）→ 无条件新戳；
    ② localStorage `startpage_wallpaper_cache`（`WALLPAPER_CACHE_KEY` 14582）命中且
       `url` 与当前 `wallpaperApi` 源都未变 → **原样复用上次那个戳**，让代理 URL 完全一致、浏览器强缓存直接命中。
       这正是「新标签页首屏不再重新拉大图」的全部机制，曾经首屏最大的耗时就在这一次重复下载；
    ③ 首次使用 / 源或地址刚改过 → 复用首屏脚本 15 s 内的 `window.__bootWallStamp`，否则现生成一次。
    缓存**只在图片真实加载成功后**才写（`rememberWallpaper` 14685 走 `new Image()` 的 onload），
    写失败（隐私模式/配额）静默降级，不要让壁纸功能因此报错。
    首屏脚本的对应逻辑在 3988–4092：`readWallCache` 3993 与主脚本同键同结构，
    `__bootWallReused` 4084 标记本次是否命中缓存 —— **两处取戳规则必须同步改，否则首帧会换成另一个 URL 再下载一遍**。
12. **数值一律走 roundFloat / displayNumber，禁止裸 `Math.round(x*10000)/10000`**：
    `HTTP_STEP_NUMBER`（5151）是「一个合法数值操作数」的唯一真源，字段步进、`{{input}}` 求值、
    KPI 展示共用它；`roundFloat`（5159）清浮点尾差、`displayNumber`（7773）负责展示侧
    （22.5 保留小数、22.0 → 22、22.500000000000004 → 22.5）。所有算术结果都必须过 `roundFloat`。
    `expandHttpStateVars`（9097）的步进正则已放开到完整浮点，**不要再写只认整数 `\d+` 的新正则**；
    `evalHttpInputMath`（9201）是递归下降解析，**永久禁止 eval / Function**。
13. **天气历史温度标签必须留次级样式**：`drawTrend`（12753）的过去段标签走 `.wx-trend-temp.is-past`（2677，
    muted + opacity .78），未来段 `.wx-trend-temp`、今日 `.is-today`（accent + 700）；
    密度与未来段共用 `labelStep`，并从 `todayIndex` 往回取模，保证紧邻今日的历史点必有数字。
