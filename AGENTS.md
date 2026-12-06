# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 18276 行）。

---

## 1. 项目定位与技术栈红线

- **形态**：私有化自托管起始页 / 信息聚合看板。生产跑在一台 Debian 小主机的 Docker 容器内（`<prod-host>`），端口 **8090**。
- **架构**：纯原生 Node.js 后端（`server.js` 只 require `node:http|fs|fs/promises|path|zlib|crypto`）+ 单个原生 HTML 单页（`static/index.html`，CSS/JS 全内联）。
- **红线（违反即不予合入）**：
  1. **禁止 npm 依赖**（`package.json` 无 `dependencies`，`node_modules/` 已被 `.gitignore` + `.dockerignore` 排除）；**禁止前端构建工具**（无 webpack/vite/tsc/postcss，改完即生效）；**禁止外部 CDN**（无外链字体/JS，图标只用 emoji、站点 favicon 或 `/api/favicon` 代理）。
  2. 无数据库、无框架、无状态库，`data/*.json` 是唯一持久层。Node `>=18`（engines），镜像 `node:24-alpine`。

---

## 2. 核心文件与代码行号地图

### 2.1 文件职责

| 文件 | 职责 |
| --- | --- |
| `server.js`（4926 行） | 全部后端：静态托管 + 配置读写 + 7 类外部数据代理 + 书签落盘 + 消息收件箱 + 主机/服务探针 |
| `static/index.html`（19116 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表（13 个）/ 24 列网格 / 设置抽屉（v27：全局设置 4 个场景标签页 + 单卡三段式表单） |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`） |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、按 `CANDIDATES` **串行**探测地址，见第 6 节第 6 条） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–57      头部注释、require、路径常量（DATA_DIR 30 / CONFIG_FILE 31 / BACKUP_DIR 33 / MAX_BACKUPS 34 /
          BOOKMARKS_FILE 37 / MESSAGES_FILE 41 / MESSAGES_MAX 42 / MESSAGE_BODY_MAX 43 /
          MESSAGE_TITLE_MAX 44 / MESSAGE_TOPIC_MAX 45）
46–49     v23 探针常量：SYSTEM_MONITOR_TTL_MS 47（5 s 缓存）、SYSTEM_PROBE_TIMEOUT_MS 48、SYSTEM_PROBE_MAX 49
58–165    CONFIG_VERSION=4（58）与 DEFAULT_CONFIG（61；含 global.messageTtlHours 75 默认 0 = 永不过期）
166–236   日志与工具：pad2 170、log 179、isPlainObject 183、isHttpUrl 187、maskCookie 204、hasSessData 233
237–303   命令行 parseArgs 258（默认 0.0.0.0:8090）
304–1284  配置校验与规范化（改 schema 必看）：validateGlobal 308（含 notifyToken 341 / notifyForwardBarkUrl 349 /
          trustedLocalHosts、secrets 校验 / messageTtlHours 366 上限 8760 h）、validateSettings 416、
          validateCountdown 554、snapWidth 624、clampCols 639、clampRows 645、migrateLegacyConfig 657、
          validateQuickLinkItem 744、validateQuickLinks 792、validateCalendar 874、validateTodos 930、
          validateWidgets 1028（weather 卡片 config.city 兜底 1141）、normalizeConfig 1169、
          publicConfig 1223（下发前掩码 Cookie 与 secrets）、restoreMaskedCookie 1250
1285–1464 v10 配置历史快照：stableStringify 1293、listConfigBackups 1303、pruneConfigBackups 1317（保留 5 份）、
          snapshotConfig 1337、archiveConfigIfChanged 1372、handleConfigUndo 1398
1465–1575 配置文件读写（原子写入 + 串行队列）：writeChain 1469、writeConfigAtomic 1477（临时文件+fsync+rename）、
          recoverBrokenConfig 1512、loadConfigFile 1526
1576–1635 HTTP 工具：sendJson 1580、readBody 1600（上限 4 MB）
1636–1936 外部请求：B 站直播代理：BILI_FEED_URL 1640、BILI_UA 1642、UPSTREAM_TIMEOUT_MS 1644、
          PROXY_MAX_BYTES 1645、normalizeBiliLiveTime 1693（真实开播时间解析）、normalizeBiliLiveItem 1707、
          extractBiliLiveList 1737、fetchBiliLive 1751、handleBiliLive 1806、handleBiliAvatar 1863
1937–2375 网站图标：内存+磁盘双层缓存（TTL 7 天）、isPrivateHost 2139、faviconResolve 2235、
          faviconFor 2279、handleFavicon 2334
2376–2975 天气与通用穿墙代理：WEATHER_TTL_MS 2380、WEATHER_PAST_DAYS 2385（v25，7）、
          WEATHER_FORECAST_DAYS 2386（v25，8）、WEATHER_STALE_MAX_MS 2391、weatherCache 2392、
          WEATHER_CACHE_MAX 2393、weatherInflight 2395、GEO_CACHE_TTL_MS 2401 / GEO_CACHE_FILE 2403、
          GEO_TIMEOUT_MS 2408（5 s × 3 次重试）、GEO_MISS_TTL_MS 2411、
          weatherCacheGet 2458 / weatherCacheSet 2468、weatherCacheGetStale 2480（24 h 兜底旧数据）、
          describeWeather 2453、geoCacheGet 2489 / geoCacheSet 2500、fetchJsonWithTimeout 2555、
          resolvePlace 2570、weatherGeoError 2594、
          buildWeather 2599（Open-Meteo 免 Key，缓存 30 min，预报 8 s × 2 次重试；v25 用
          past_days=7&forecast_days=8 一次取全历史+预报，输出 trend{past[≤7],forecast[≤8]} 供折线图，
          今天 = 数组下标 WEATHER_PAST_DAYS，取不到时下标 0 兜底退化成旧版）、
          handleWeather 2727（同城并发合并，上游失败回退旧数据并打 stale:true）、
          isTrustedLocalHost 2800（v22：命中 global.trustedLocalHosts 才放行内网）、
          expandSecretPlaceholders 2821（v22：{{SECRET_KEY}} → global.secrets）、
          handleProxy 2833（POST 任意 URL → {ok,status,contentType,data}）
2976–3202 网页嵌入代理：EMBED_STRIP_HEADERS 2988、decompressBody 3017、decodeBodyText 3041、
          injectEmbedBase 3075、handleEmbed 3128（供 custom_embed 卡片用）
3203–3432 RSS/Atom 聚合：RSS_CACHE_MAX 3208、rssCache 3210（15 min，≤50 条）、parseFeedXml 3305（原生正则，
          频道级 link 兜底：item/entry 自身无 http(s) link 时继承 channel<->feed 级 link）、
          rssCacheGet 3342 / rssCacheSet 3352、handleRss 3360
3433–3671 随机壁纸：isPrivateHost 3441（**与 2139 同名不同实现，勿合并**）、fetchBingWallpapers 3458、
          handleWallpaperRandom 3499、handleWallpaperImage 3603
3672–3858 书签桥接：sanitizeBookmarkUrl 3677、sanitizeBookmarkTree 3692（≤8000 节点、深度 ≤16）、
          normalizeBookmarksPayload 3737、loadBookmarksCache 3762 / saveBookmarksCache 3776、
          handleBookmarks 3801
3859–4301 v21 统一消息收件箱：MESSAGE_LEVELS 3865、normalizeMessageLevel 3870（Bark level / ntfy priority
          收敛四档）、clipText 3881、sanitizeStoredMessage 3886、writeJsonAtomic 3906、loadMessages 3930、
          messageTtlMs 3955（v25：global.messageTtlHours → 毫秒，0 = 永不过期）、
          queueMessagesTask 3988（读-改-写串行）、appendMessage 3995（最新在前，超 200 条滚动丢弃）、
          markMessagesRead 4006、clearMessages 4028、pickFirstString 4041、
          parseNotifyRequest 4055（全协议自适应：Bark 路径传参 / ntfy 纯文本 Body + 请求头 / 通用 JSON 与表单）、
          notifyAuthorized 4134（可选 global.notifyToken：?token= 与 Authorization: Bearer）、
          forwardNotifyToBark 4148（可选 global.notifyForwardBarkUrl 异步转发，失败只记日志）、
          messagesSummary 4172、handleNotify 4188（GET/POST/DELETE + /api/notify/:topic）
4302–4532 v23 宿主机与服务探针（只读）：sampleCpuTimes 4315、readCpuUsage 4333（差分算实时占用）、
          readDiskUsage 4351（数据盘 statfs，失败退回根分区）、normalizeProbeServices 4378、
          collectProbeServices 4398（汇总各 system_monitor 卡片登记的服务，去重 ≤24）、
          probeService 4415（只取连通性/状态码/耗时，正文立刻丢弃）、collectSystemMonitor 4454、
          buildSystemMonitor 4500（5 s TTL + 并发合并）、handleSystemMonitor 4518
4533–4859 路由层：handleGetConfig 4537、handlePostConfig 4547（校验→快照→原子写）、serveStatic 4654、
          handleRequest 4694（路径→处理函数分发表：/api/config/undo 4717、/api/bookmarks 4722、
          /api/notify* 4728、/api/system-monitor 4737、/api/config 4742、/api/bilibili/live 4756、
          /api/favicon 4776、/api/weather 4786、/api/rss 4796、/api/wallpaper/random 4806、
          /api/wallpaper/image 4816、/api/proxy 4826、/api/embed 4836）
4860–4926 启动：main 4864、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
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
            截断角标 .fit-more 3028、双向容器查询 206（container-type: size 207）、
            四档密度 xs 3217 / sm 3362 / md 3431 / lg 3442、v17 直播弹性模板 3539、
            **v27 天气历史温度标签 .wx-trend-temp.is-past 2676**、v25 天气趋势图 .wx-trend 2665 / v26 非对称天数 2678、
            **v27 单卡三段式弹窗 2758、高级设置抽屉 .adv-details 2767、全局设置标签页 .settings-tabs 2870**、
            notification_inbox 3665（未读行 .ni-item.is-unread 3688、快捷已读 .ni-ack 3696、新消息浮窗 .ni-alert 3827）、
            v23 宿主机与服务探针 3843
3914–4091   内联脚本①：首屏快照零闪烁（readCache 3925、proxyUrl 3987、
            **v27 首屏防缓存戳 window.__bootWallStamp 4019–4034**）
4093–4283   body DOM：<main class="grid" id="grid"> 4134、添加组件模态框 #addModalScrim 4138、
            全局与壁纸设置模态框 #settingsScrim 4174（#settingsBody 4184）、
            单卡参数设置模态框 #widgetModalScrim 4193（#widgetModalBody 4203）、
            书签浮层 #bmScrim 4212、设置抽屉 #drawer 4245、#toast 4283
4285–19115  主脚本
  4288–5312   常量与通用工具：el 4381、首屏快照 4447–4470（readBootEntry 4447、patchBootCache 4455）、
              attachListFitter 4533（真双向高度自适应截断器）、v15 局部静默轮询调度器 4793–5060
              （SILENT_REFRESH_DEFAULTS 4796、silentRefreshClamp 4815、门面 silentRefresh 4848）、fmtDateTime 5060、
              前端 normalizeConfig 5153（与服务端同口径）
  5314–5418   全局状态 state 5318、dom 5342
  5419–5624   组件注册表 WIDGET_RENDERERS 5432、registerWidget 5435、widgetLabel 5444、defaultWidget 5449
  5625–5836   search 5627（editor 5774）
  5838–6223   countdown 5840（tick 5997、editor 6113；v19 正计时 direction:'up' 同段；
              v24 渐进式披露：xs 只留单段核心数字、sm 给「天+小时」，md/lg 才是完整天/时/分/秒）
  6225–6769   calendar 6227：closeCalendarPop 6350、renderMonthGrid 6597、renderMonth 6618、editor 6712
  6770–7521   bilibili_live 6998：parseBiliTime 6795、v17 连续网格求解器 6860（solveLiveGrid 6930）、
              applyLiveGrid 7091、refreshLayout 7128、showState 7173、renderList 7201、editor 7455、paintInfo 7459
  7522–8146   custom_embed 7598：copyTextToClipboard 7529（非安全上下文退化 legacyCopyText 7543，生产 http
              内网地址必须保留兜底）、pickByPath 7566、renderIframe 7653、renderApiList 7795
              （v20 布局自适应 auto/grid/single + 紧凑拆分 + 点击复制）、editor 7933
  8147–8427   rss_feed 8165（showState 8223、load 8275、editor 8377）
  8428–8679   world_clock 8520：zoneOffsetMinutes 8448、fmtZoneTime 8478、tick 8583、editor 8624
              （v24 xs 改等列紧凑瓷砖，日期/时差在 xs 与窄卡收起）
  8710–11303  universal_http：**v27 通用交互变量 {{input}} 8921–9082（解析 parseHttpInputPlaceholder 8944、
              firstHttpInputSpec 8975、hasHttpInputVar 8988、递归下降求值 evalHttpInputMath 8996——禁止 eval、
              代入 applyHttpInputVars 9060）**、v23 KPI 主指标头 / 语义化徽章 8790–8900、
              **v26 单卡配置整份复制 / 粘贴覆写 9083–9410（业务键白名单 HTTP_CFG_BUSINESS_KEYS 9091、
              实例键 HTTP_CFG_INSTANCE_KEYS 9099、httpBusinessConfigOf 9163、buildHttpConfigPrompt 9179、
              parseHttpBusinessConfig 9243、applyHttpBusinessConfig 9283、面板 buildHttpConfigTransfer 9334）**、
              registerWidget 9414（**v27：成功胶囊 toastEl 9428 / 错误浮层 errBar 9433、
              单行条切换 applySlim 9466 + measureSlim 9475、{{input}} 输入条 closeInputBar 9504 /
              openInputBar 9510 / submitInputBar 9520**、showState 9625、buildRequest 9642、
              actionSummary 9804、runAction 9815、renderDataResult 9991、render 10054、
              resize 10096（尺寸变化同步单行条）、editor 10120（AI 快捷配置抽屉 10127、
              动作摘要胶囊 10278、动作明细编辑 10490，末尾挂载转移面板））
  11304–11962 quick_links：quickLinkIcon 10762、quickLinkIconNode 10836、buildQuickLinkFields 10922、
              文件夹浮层 openQuickFolderPop 11032、registerWidget 11304（editor 11774）
  11963–12317 todo_memo 11963（renderList 12000、addTodo 12051、relayout 12124、editor 12164）
  12318–13158 weather：buildWeatherDetailUrl 12235、**v26 趋势窗口 12273–12316（TREND_PAST_MAX 12273 /
              TREND_DEFAULT_PAST 12275、trendWindowOf 12278 —— 兼容旧 trendRange、trendRangeOf 12312
              仅作旧调用适配）**、registerWidget 12318（weatherSig 12392、bodyInnerHeight 12415、
              applyHeightTier 12431、layoutTrend 12492、drawTrend 12542 原生 SVG 折线图
              **（v27：过去段温度标签 12698–12715，样式 .wx-trend-temp.is-past）**、render 12781、
              load 12899、editor 13014 含开关 + 过去/未来天数输入）
  13159–13863 notification_inbox：NOTIFY_LEVEL_TEXT 13159、notifyLevelText 13161、fetchNotifyList 13166、
              notifyInboxChanged 13180、registerWidget 13464（showState 13508、ackMessage 13552、render 13576
              卡片主面板只列未读 + 行尾 .ni-ack 快捷已读、load 13692、editor 13752）
  13864–14233 system_monitor：sysFmtBytes 13838、sysPct 13858、registerWidget 13864
              （showState 13884、makeTile 13913、buildTiles 13932、buildServices 13949、buildDetail 13987、
              buildMini 14013、render 14042、load 14072、editor 14137、addRow 14156、syncServices 14181）
  14234–14594 外观：resolvedTheme 14238、applyTheme 14244、applyPageTitle 14254、wallpaperProxyUrl 14270、
              **v27 wallpaperCacheBust 14292（直链壁纸 _t= 防缓存）**、applyWallpaperVars 14318、
              applyPalette 14372、extractPalette 14460、applyWallpaper 14512、applyBackground 14563
  14595–15852 网格与卡片：cardTitleText 14599、GRID_COLUMNS=24 14605 与 GRID_ROW_PX=24 14606、
              内容缩放 effectiveContentScale 14649 / applyContentScale 14658、applyCardSize 14740、
              密度四档 SIZE_TIERS 14764 + ensureCardSizeObserver 14845、createCardElement 14881、
              拖拽缩放吸附 measureGridMetrics 14984、编辑态自由拖拽与碰撞避让（selectedWidgets 15077 附近、
              nearestFreeSlot 15573、findFreeSlot 15630、ensureWidgetCoords 15653）、
              renderAll 15759、updateEmptyHint 15776、patchWidgetCard 15780、appendCard 15806、startTicker 15838
  15853–15976 保存：validateClientConfig 15857、showToast 15899、scheduleSave 15908、flushSave 15914（防抖 POST）
  15977–18080 设置抽屉与模态框：formField 16022、renderGlobalForm 16038、renderGlobalExtra 16116、
              renderEngineList 16405、renderWidgetList 16412、buildWidgetEditor 16522
              **（v27 三段式：标题+缩放同行 16537，组件可返回 {main, advanced} 16642）**、
              **buildAdvancedDetails 16664（默认折叠的「高级设置 ▸」抽屉）**、buildContentScaleField 16680、
              renderAddTypeOptions 16823、**bindScrimClose 16949（v25 遮罩拖拽划选误关闭守卫，全部浮层统一走它）**、
              renderDrawer 16982、openDrawer 16990、closeDrawer 16998、setEditing 17008、
              单卡参数设置模态框 openWidgetModal 17059 / closeWidgetModal 17070、openSettingsModal 17079、
              **v27 全局设置 4 个场景标签页：SETTINGS_TABS 17289、switchSettingsTab 17298、
              renderSettingsModal 17313**（含 v25 受信任内网主机、secrets 键值对、导出/导入配置）、
              isMaskedSecretValue 17678、importConfigText 17753、添加组件模态框 openAddModal 17870 /
              closeAddModal 17883
  18081–19115 事件绑定与启动：bindGlobalEvents 18846（含 bindScrimClose 接线）、
              focusSearchWidget 18089、renderBookmarksPanel 18652、applyBookmarkTree 18751、
              openBookmarks 18807、loadConfig 19032、configFingerprint 19048、init 19068
              （两阶段启动：先 localStorage 快照零等待出画面，再后台静默校准）
```

行号会随迭代漂移：**改动跨越上述边界时请同步更新本节**。

---

## 3. 数据持久化与 Schema 契约

| 路径 | 作用 | 关键字段 |
| --- | --- | --- |
| `config.json` | 唯一配置真源 | `version`(4) / `global.bilibiliCookie`、`bilibiliRefreshSec`；**v21 可选** `global.notifyToken`（收件箱鉴权，空=不鉴权）、`global.notifyForwardBarkUrl`（收到消息后异步转发到 Bark）；**v22 可选** `global.trustedLocalHosts`（字符串数组，如 `["<lan-host>:8123"]`，放行内网代理目标）、`global.secrets`（键值映射，下发前掩码、保存时回填）；**v25 可选** `global.messageTtlHours`（0 = 永不过期，上限 8760 = 365 天；到期消息在读取时自动隐藏）、`widgets[type=weather].config.trendRange`（v25 旧字段：0 关闭 / 3 / 7 / 15 对称范围，仍兼容）、**v26 可选** `trendShow`（布尔，默认 true；false 隐藏折线图）、`trendPastDays`（0–7，默认 3）、`trendFutureDays`（0–7，默认 3）——**只要出现任一 v26 字段，旧 `trendRange` 立即失效**（迁移规则：旧值为 0 → `trendShow:false`；旧值 3/7/15 → 过去与未来各取同值；字段全缺 → 3/3）/ `settings.pageTitle,theme,openInNewTab,defaultEngineId,contentScale(0.85–1.3),background{mode,value,blur,dim,wallpaperApi,tint},searchEngines[{id,name,shortcut,url 含 {q}}]` / `widgets[{id,type,title,w,h,colSpan,x,y,config}]` |
| `bookmarks.json` | 扩展推送的书签树 | `{tree, stats{folders,links}, updatedAt, source}`，≤8000 节点 / 深度 16 |
| `messages.json` | **v21** 统一消息收件箱（Bark / ntfy / Webhook 共用） | `{items:[{id,topic,title,body,url,level,read,createdAt}]}`，最新在前，滚动保留最近 `MESSAGES_MAX=200` 条；单条正文 ≤4000 字符、标题 ≤200、topic ≤60 |
| `backups/config-<ISO>.json` | 每次写入前自动快照 | 轮转保留 `MAX_BACKUPS=5` 份，供 `/api/config/undo`；`favicon-cache/` 为图标磁盘缓存（TTL 7 天） |
| `config.json.broken-<ts>` | `recoverBrokenConfig` 隔离出的坏文件 | 仅在配置损坏时出现 |

**v27 前端结构约定（不新增任何配置字段，纯 UI 重组）**
- **全局设置**：`renderSettingsModal`（17313）用 `SETTINGS_TABS`（17289）把既有字段切成 4 个标签页 ——
  「外观与壁纸」/「布局与交互」/「凭据与安全」/「备份与数据」；`switchSettingsTab`（17298）**只做显隐不重建表单**，
  已输入的草稿不会丢。新增全局设置项时挂到语义最贴切的 panel，不要新开标签页。
- **单卡参数**：`buildWidgetEditor`（16522）统一三段式 —— ① 标题 + 内容缩放同行双列（16537）；
  ② 中部只留 2~4 个高频参数；③ 低频极客项由组件 `editor` 返回 `{ main, advanced }`（16642），
  经 `buildAdvancedDetails`（16664）收进默认折叠的原生 `<details>`「高级设置 ▸」。
  旧签名（直接返回节点）仍被兼容，整体留在中部。
- **`universal_http` 设置面板**：AI 配置搬运收进顶部 `details`（10127）；动作按钮列表渲染成单行摘要胶囊
  （`summary` + 颜色圆点 + 标签 + 方法 + 短路径，10278），点开才展开 headers / body。
- **`{{input}}` 交互变量**（前端专用语法，**不写入 config 之外的结构、不影响 schema**）：
  `{{input}}` 原样代入 / `{{input:输入小时数}}` 自定义提示词 / `{{input * 3600}}`、`{{input + 1}}`
  四则运算（仅 `+ - * /`、括号、负数，**递归下降求值，禁止 eval / Function**）。
  解析入口 `parseHttpInputPlaceholder`（8944）、`firstHttpInputSpec`（8975）、`applyHttpInputVars`（9060）；
  点击含变量的按钮会先弹卡片内贴底输入条（`openInputBar` 9510），回车提交 / Esc 取消。
  模板提示词（`buildHttpConfigPrompt` 9179）必须同步列出该语法。

**契约要求**
1. 新增字段必须**可选且有默认值**，走 `normalizeConfig` / `migrateLegacyConfig` 兜底；旧配置文件必须仍能启动。
2. `CONFIG_VERSION` 升级必须先在 `migrateLegacyConfig`（server.js 657）补迁移分支，**不得直接改字段含义**。
3. `global.bilibiliCookie` 是 2 年有效真实凭据：服务端掩码下发、`restoreMaskedCookie` 回填；**禁止在日志、错误、响应中输出未掩码 Cookie**。
4. `widgets[].w/h` 是 24 列 × 24px 网格单位（不是 cols/rows），另有 `x/y/colSpan`；尺寸换算只走 `snapWidth`/`clampCols`/`clampRows`。
5. 小主机上的 `data/` 是**线上真实数据**（用户布局 + Cookie）；本机 `data/` 只是调试副本，同步时不得覆盖远端 `data/`。

---

## 4. 隐私与安全铁律

1. `data/`、`*.tar.gz`、`*.tgz`、`*.zip`、`.env*`、`*.log`、`*.broken-*` 已在 `.gitignore`；**禁止 `git add -f` 绕过**，提交前必须目视 `git status`。
2. 严禁把真实 Cookie / SESSDATA / 内网地址 / 书签内容写进代码、注释、测试或提交说明；示例用 `<masked>` 占位。
3. 既有安全校验**不得删除或放宽**：
   - `isHttpUrl` / `sanitizeBookmarkUrl` / `bmIsSafeUrl`：只放行 `http(s)`，拒 `javascript:`、`data:`；
   - 两处 `isPrivateHost`（2139、3441）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；**v22 起 `handleProxy` 唯一放行通道是 `isTrustedLocalHost`（2800）——只认用户显式配置在 `global.trustedLocalHosts` 里的主机:端口，默认仍是全量拦截，禁止放宽为通配或前缀匹配**；
   - `EMBED_STRIP_HEADERS`：转发前必须剥掉 `x-frame-options` / `content-security-policy*` / `set-cookie` 等；
   - `readBody` 的 `MAX_BODY_BYTES`（4 MB）与各代理 `*_MAX_BYTES` 上限。
   - 外部资源一律经后端代理，前端不直连，保持单一可审计出口。
4. 服务默认监听 `0.0.0.0:8090`（局域网可用）；**本项目无鉴权**（`global.notifyToken` 只保护收件箱写入，不是登录态），不得直接暴露公网。
5. `global.secrets` 与 `global.bilibiliCookie` 同等对待：`publicConfig`（1223）下发前掩码、`restoreMaskedCookie`（1250）保存时回填；`{{SECRET_KEY}}` 占位符只在服务端 `expandSecretPlaceholders`（2821）展开，**明文永不进入前端与日志**。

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

**同步到生产小主机（下文统一用 shell 变量 `PROD_HOST` 表示主机，`DEPLOY_DIR` 表示部署目录，均按实际填写）**
```bash
PROD_HOST="<user>@<prod-host>"     # 例：deploy@203.0.113.10，按实际填写
DEPLOY_DIR="<deploy-dir>"          # 例：/opt/<app>/<repo>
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
7. **`universal_http` 的复制 / 粘贴覆写走键白名单**：复制只导出 `HTTP_CFG_BUSINESS_KEYS`（static/index.html 8610），
   粘贴只认这组键、并静默丢弃 `HTTP_CFG_INSTANCE_KEYS`（8618）。新增任何业务字段时必须同步加进白名单，
   否则「复制空白模板」与 AI 提示词都学不到它；`id / x / y / w / h / colSpan / title / contentScale` 永远不进业务配置。
8. **天气趋势窗口只有一个真源**：`trendWindowOf`（12278）同时服务卡片绘制与参数设置；`trendRangeOf`（12312）
   只是旧配置适配层 —— 新代码禁止直接读 `cfg.trendRange`，否则「前 3 后 7」会被旧字段覆盖回对称范围。
9. **`universal_http` 卡片反馈只许绝对定位**：成功 = `.uh-toast`（1630）贴右上角胶囊、3 s 淡出且
   `pointer-events:none`；失败 = `.uh-errbar`（1653）贴底浮层带关闭按钮；`{{input}}` 输入条 =
   `.uh-inputbar`（1688）同样贴底。三者都 `position:absolute`，**任何情况下不得改回文档流内块级反馈**，
   否则会撑爆卡片触发内部滚动条。成功反馈默认只显示「✓ 已执行」，**仅当动作显式配了 `extractPath` 才回显提取文本**，
   禁止再把原始 JSON 响应打印进卡片。
10. **单行横条模式靠 JS 打 class，不靠容器查询**：`.card.is-uh-slim`（1591）由组件 `resize`（10096）按
   真实边框盒高度切换（阈值 130px）；CSS 容器查询选不中容器自身，`.w-universal.is-slim > .uh-holder`
    必须用 `>` 精确命中内容槽，写成 `> div` 会把绝对定位浮层卷进 flex 排布并让错误条常驻显示。
11. **壁纸直链必须带防缓存戳**：`wallpaperCacheBust`（14292）对 http(s) 直链统一挂 `_t=<时间戳>`
    （已有 `?` 用 `&`，已有 `_t=` 就地替换），`applyWallpaper`（14512）持久化与快照仍写**原始地址**。
    首屏脚本（4019–4034）写 `window.__bootWallStamp`，主脚本只在 15 s 内复用该戳 —— 既避免首帧重复下载，
    又不让旧戳污染后续「随机换一张」。
12. **天气历史温度标签必须留次级样式**：`drawTrend`（12542）的过去段标签走 `.wx-trend-temp.is-past`（2676，
    muted + opacity .78），未来段 `.wx-trend-temp`、今日 `.is-today`（accent + 700）；
    密度与未来段共用 `labelStep`，并从 `todayIndex` 往回取模，保证紧邻今日的历史点必有数字。
