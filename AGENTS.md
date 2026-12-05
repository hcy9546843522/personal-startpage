# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 17824 行）。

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
| `static/index.html`（17824 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表（13 个）/ 24 列网格 / 设置抽屉 |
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
8–3607      <style>：设计令牌 9（:root 9 / 暗色 37 / 毛玻璃 backdrop-filter 215）、展示态-编辑态隔离 283、
            v19 框选 354、@container card 宽度查询 764 / 高度查询 1281、组件样式（custom_embed 列表 1171、
            rss 1247、world_clock 1287、universal_http 1345、快捷链接原位拖拽 1621）、双栏书签浮层 1937、
            .card-body 228、.modal-scrim 532、截断角标 .fit-more 2725、cqh 高度密度 2734、
            四档密度 xs 2911 / sm 3056 / md 3125 / lg 3136、v17 直播弹性模板 3175、notification_inbox 3359
            （未读行 .ni-item.is-unread 3382、快捷已读 .ni-ack 3390、新消息浮窗 .ni-alert 3521）、
            v25 天气趋势图 .wx-trend 2433、v23 宿主机与服务探针 3537
3608–3775   内联脚本①：首屏快照零闪烁（readCache 3662、proxyUrl 3724）
3776–3968   body DOM：<main class="grid" id="grid"> 3818、添加组件模态框 #addModalScrim 3822、
            全局与壁纸设置模态框 #settingsScrim 3858、单卡参数设置模态框 #widgetModalScrim 3877、
            书签浮层 #bmScrim 3896、设置抽屉 #drawer 3929、#toast 3967
3969–17823  主脚本
  3972–4997   常量与通用工具：el 4065、首屏快照 4115–4200（readBootEntry 4131、patchBootCache 4139）、
              attachListFitter 4217（真双向高度自适应截断器）、v15 局部静默轮询调度器 4466–4997
              （SILENT_REFRESH_DEFAULTS 4482、门面 silentRefresh 4532）、fmtDateTime 4744、
              前端 normalizeConfig 4837（与服务端同口径）
  4998–5102   全局状态 state 5002、dom 5026
  5103–5310   组件注册表 WIDGET_RENDERERS 5116、registerWidget 5119、widgetLabel 5128、defaultWidget 5133
  5311–5519   search 5311
  5520–5906   countdown 5522（tick 5679、editor 5795；v19 正计时 direction:'up' 同段；
              v24 渐进式披露：xs 只留单段核心数字、sm 给「天+小时」，md/lg 才是完整天/时/分/秒）
  5907–6448   calendar 5909：closeCalendarPop 6032、renderMonthGrid 6279、renderMonth 6300、editor 6394
  6449–7198   bilibili_live：parseBiliTime 6474、v17 连续网格求解器 6539（liveCellScore 6580、
              solveLiveGrid 6609）、registerWidget 6677、实例状态 applyLiveGrid 6770、refreshLayout 6807、
              showState 6852、renderList 6880、editor 7134、paintInfo 7138
  7199–7819   custom_embed 7275：copyTextToClipboard 7206（非安全上下文退化 legacyCopyText 7220，生产 http
              内网地址必须保留兜底）、pickByPath 7243、renderIframe 7330、renderApiList 7472
              （v20 布局自适应 auto/grid/single + 紧凑拆分 + 点击复制）
  7820–8098   rss_feed 7838（showState 7896、load 7948）
  8099–8380   world_clock 8191：zoneOffsetMinutes 8119、fmtZoneTime 8149、tick 8254、editor 8295
              （v24 xs 改等列紧凑瓷砖，日期/时差在 xs 与窄卡收起）
  8381–9750   universal_http 8595：v23 KPI 主指标头 / 语义化徽章 / 状态变量 8444、showState 8670、
              runAction 8861、renderDataResult 9040、render 9103、editor 9160
  9751–10952  quick_links：quickLinkIcon 9754、quickLinkIconNode 9828、buildQuickLinkFields 9914、
              文件夹浮层 10001（closeQuickFolderPop 10005、openQuickFolderPop 10024）、
              registerWidget 10296（render 10625、editor 10766）
  10953–11214 todo_memo 10955（renderList 10992、addTodo 11043、relayout 11116）
  11215–12012 weather：buildWeatherDetailUrl 11224、**trendRangeOf 11254（v25 模块级！卡片渲染与参数设置
              编辑器共用；曾误放在 create() 内导致打开参数设置直接 ReferenceError）**、
              registerWidget 11265（weatherSig 11339、bodyInnerHeight 11362、applyHeightTier 11378、
              layoutTrend 11438、drawTrend 11484 原生 SVG 折线图、render 11694、load 11812、
              editor 11927 含「温度趋势对比范围」下拉）
  12013–12689 notification_inbox：NOTIFY_LEVEL_TEXT 12016、notifyLevelText 12018、fetchNotifyList 12023、
              notifyInboxChanged 12037、notifyAlert 12041（新消息浮窗）、messageCenter 12089（消息中心弹窗：
              按 topic 筛选 / 完整内容 / 标为已读 / 清空）、registerWidget 12321（render 12433 卡片主面板
              只列未读 + 行尾 .ni-ack 快捷已读 ackMessage 12409、load 12549）
  12690–13086 system_monitor：sysFmtBytes 12693、sysFmtUptime 12702、sysPct 12713、registerWidget 12719
              （showState 12739、barClass 12762、makeTile 12768、buildTiles 12787、buildServices 12804、
              buildDetail 12842、buildMini 12868、render 12897、load 12927、addRow 13011、syncServices 13036）
  13087–13413 外观：resolvedTheme 13091、applyTheme 13097、applyPageTitle 13107、applyWallpaperVars 13143、
              applyPalette 13197、extractPalette 13285、applyWallpaper 13337、applyBackground 13384
  13414–14671 网格与卡片：cardTitleText 13418、GRID_COLUMNS=24 13424 与 GRID_ROW_PX=24 13425、
              内容缩放 effectiveContentScale 13468 / applyContentScale 13477、applyCardSize 13559、
              密度四档 SIZE_TIERS 13583 + ensureCardSizeObserver 13664、createCardElement 13700、
              拖拽缩放吸附 measureGridMetrics 13803、编辑态自由拖拽与碰撞避让（v19 框选与整组移动 14089 起，
              selectedWidgets 14101、nearestFreeSlot 14392、findFreeSlot 14449、ensureWidgetCoords 14472、
              renderAll 14578、updateEmptyHint 14595、patchWidgetCard 14599、appendCard 14625）、
              startTicker 14657
  14672–14795 保存：validateClientConfig 14676、showToast 14718、scheduleSave 14727、flushSave 14733（防抖 POST）
  14796–16788 设置抽屉与模态框：renderGlobalForm 14857、renderGlobalExtra 14935、renderEngineList 15224、
              renderWidgetList 15231、buildWidgetEditor 15341、renderAddTypeOptions 15609、
              卡片滚动链 15618、浮层滚动锁 15671、**bindScrimClose 15735（v25 遮罩拖拽划选误关闭守卫，
              全部浮层统一走它）**、renderDrawer 15768、openDrawer 15776、closeDrawer 15784、
              setEditing 15794、单卡参数设置模态框 openWidgetModal 15845 / closeWidgetModal 15856、
              renderSettingsModal 16071（含 v25 受信任内网主机 16171、secrets 键值对 16203–16282、
              导出配置 16339 / 导入配置 16343 / 粘贴导入 16368）、isMaskedSecretValue 16386、
              importConfigText 16461 / dropImportedMasks 16479（掩码占位符过滤）/ applyImportedConfig 16524、
              添加组件模态框 16538（openAddModal 16578 / closeAddModal 16591）
  16789–17823 事件绑定与启动：bindGlobalEvents 17554（含 bindScrimClose 接线 dom.scrim 17558、
              bmScrim 17581、addModalScrim 17638、settingsScrim 17643、widgetModalScrim 17648）、
              focusSearchWidget 16797、bmResolveFolder 16884、bmIsSafeUrl 16903、bmLinkCard 17008、
              bmTreeRow 17149、bmHandleKey 17305、renderBookmarksPanel 17360、applyBookmarkTree 17459、
              openBookmarks 17515 / closeBookmarks 17532、bindBookmarkBridge 17541、loadConfig 17740、
              configFingerprint 17756、init 17776（两阶段启动：先 localStorage 快照零等待出画面，
              再后台静默校准）
```

行号会随迭代漂移：**改动跨越上述边界时请同步更新本节**。

---

## 3. 数据持久化与 Schema 契约

| 路径 | 作用 | 关键字段 |
| --- | --- | --- |
| `config.json` | 唯一配置真源 | `version`(4) / `global.bilibiliCookie`、`bilibiliRefreshSec`；**v21 可选** `global.notifyToken`（收件箱鉴权，空=不鉴权）、`global.notifyForwardBarkUrl`（收到消息后异步转发到 Bark）；**v22 可选** `global.trustedLocalHosts`（字符串数组，如 `["192.168.1.10:8123"]`，放行内网代理目标）、`global.secrets`（键值映射，下发前掩码、保存时回填）；**v25 可选** `global.messageTtlHours`（0 = 永不过期，上限 8760 = 365 天；到期消息在读取时自动隐藏）、`widgets[type=weather].config.trendRange`（0 关闭 / 3 / 7 默认 / 15，折线图对比范围；字段缺失按 7）/ `settings.pageTitle,theme,openInNewTab,defaultEngineId,contentScale(0.85–1.3),background{mode,value,blur,dim,wallpaperApi,tint},searchEngines[{id,name,shortcut,url 含 {q}}]` / `widgets[{id,type,title,w,h,colSpan,x,y,config}]` |
| `bookmarks.json` | 扩展推送的书签树 | `{tree, stats{folders,links}, updatedAt, source}`，≤8000 节点 / 深度 16 |
| `messages.json` | **v21** 统一消息收件箱（Bark / ntfy / Webhook 共用） | `{items:[{id,topic,title,body,url,level,read,createdAt}]}`，最新在前，滚动保留最近 `MESSAGES_MAX=200` 条；单条正文 ≤4000 字符、标题 ≤200、topic ≤60 |
| `backups/config-<ISO>.json` | 每次写入前自动快照 | 轮转保留 `MAX_BACKUPS=5` 份，供 `/api/config/undo`；`favicon-cache/` 为图标磁盘缓存（TTL 7 天） |
| `config.json.broken-<ts>` | `recoverBrokenConfig` 隔离出的坏文件 | 仅在配置损坏时出现 |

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

**同步到生产小主机（下文统一用 shell 变量 `PROD_HOST` 表示，目录固定 `/opt/1panel/apps/personal-startpage/`）**
```bash
PROD_HOST="<user>@<prod-host>"     # 例：root@10.0.0.10，按实际填写
cd "<repo>"
# 1) 打包：严格排除 data/、.git/、node_modules/、日志与坏文件
tar czf "$TMPDIR/ps.tar.gz" --exclude=./data --exclude=./.git --exclude=./node_modules \
  --exclude='*.log' --exclude='*.broken-*' .
scp -o BatchMode=yes "$TMPDIR/ps.tar.gz" "$PROD_HOST":/tmp/ps.tar.gz
# 2) 解压覆盖并核对 data/ 指纹未变（前后两次必须一致，否则立即停止回滚）
ssh -o BatchMode=yes "$PROD_HOST" "cd /opt/1panel/apps/personal-startpage && \
  md5sum data/config.json data/bookmarks.json && tar -xzf /tmp/ps.tar.gz -C . && \
  md5sum data/config.json data/bookmarks.json"
# 3) 重建容器（static/ 与 server.js 在镜像内，改前端也必须 --build）
ssh -o BatchMode=yes "$PROD_HOST" "cd /opt/1panel/apps/personal-startpage && docker compose up -d --build"
# 4) 验收
curl -s -o /dev/null -w "%{http_code}\n" "$PROD_URL"   # 例：PROD_URL="http://10.0.0.10:8090/"
ssh -o BatchMode=yes "$PROD_HOST" "docker ps --filter name=personal-startpage --format '{{.Status}}'"
```
小主机**没有 rsync**，只能 `tar | ssh` 或 `scp`；容器只挂载 `data/`。

---

## 6. 后续开发与验收约定

1. **局部精准修改**：只在目标函数/区块内动刀，禁止顺手重构、格式化或删除无关代码；新能力优先走"新组件 / 新函数 / 新文件"，不改旧路径行为。
2. **先定位行号再改**：用第 2 节跳读 + `grep -n` 确认，绝不整文件重写（13k 行，整写必丢代码）。
3. **默认验收只做这些**：`node --check server.js`；内联 `<script>` 段语法校验；`curl` 探测 `/` 与 `/api/config` 返回 `200`；重启 8090 后确认正常。
4. **不要默认启动无头浏览器跑端到端测试**（慢且易误判）；仅当改动涉及网格求解器、拖拽碰撞、书签键盘流等强交互时按需启用，用完清理脚本。
5. 提交信息沿用风格 `feat(vNN): …` / `fix(scope): …` / `docs: …`，一次提交只做一件事；收尾自查 `git status` 只有预期文件、`data/` 零改动、远端容器 healthy。
6. **`newtab.js` 的地址探测必须串行，禁止改回 `Promise.all`**：并行是「谁先响应谁赢」，本机回环 ~2ms、局域网小主机 ~22ms，并行竞速中局域网必输，`CANDIDATES` 顺序形同虚设；一旦选中本机就会 `rememberAddr` 记死，此后每次开新标签页都连本机那份未同步的配置（RSS 源、布局全错位）。配套不变式：① 回环地址（`127.0.0.1`/`localhost`/`::1`）永不写入 `chrome.storage`；② `boot()` 读到回环地址不直接采用，改为重新探测；③ 首选地址（非回环 / 用户手动指定）加载超时**不自动降级**，停在错误态由用户决定。