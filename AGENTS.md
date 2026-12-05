# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 16997 行）。

---

## 1. 项目定位与技术栈红线

- **形态**：私有化自托管起始页 / 信息聚合看板。生产跑在 HP T628（Debian，`192.168.10.50`）的 Docker 容器内，端口 **8090**。
- **架构**：纯原生 Node.js 后端（`server.js` 只 require `node:http|fs|fs/promises|path|zlib|crypto`）+ 单个原生 HTML 单页（`static/index.html`，CSS/JS 全内联）。
- **红线（违反即不予合入）**：
  1. **禁止 npm 依赖**（`package.json` 无 `dependencies`，`node_modules/` 已被 `.gitignore` + `.dockerignore` 排除）；**禁止前端构建工具**（无 webpack/vite/tsc/postcss，改完即生效）；**禁止外部 CDN**（无外链字体/JS，图标只用 emoji、站点 favicon 或 `/api/favicon` 代理）。
  2. 无数据库、无框架、无状态库，`data/*.json` 是唯一持久层。Node `>=18`（engines），镜像 `node:24-alpine`。

---

## 2. 核心文件与代码行号地图

### 2.1 文件职责

| 文件 | 职责 |
| --- | --- |
| `server.js`（4821 行） | 全部后端：静态托管 + 配置读写 + 6 类外部数据代理 + 书签落盘 + 消息收件箱 + 主机/服务探针 |
| `static/index.html`（16997 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表（13 个）/ 24 列网格 / 设置抽屉 |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`） |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、按 `CANDIDATES` **串行**探测地址，见第 6 节第 6 条） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–57      头部注释、require、路径常量（DATA_DIR 30 / CONFIG_FILE 31 / BACKUP_DIR 33 / MAX_BACKUPS 34 /
          BOOKMARKS_FILE 37 / MESSAGES_FILE 41 / MESSAGES_MAX 42 / MESSAGE_BODY_MAX 43）
44–57     v23 探针常量：SYSTEM_MONITOR_TTL_MS 47（5 s 缓存）、SYSTEM_PROBE_TIMEOUT_MS 48、SYSTEM_PROBE_MAX 49
58–163    CONFIG_VERSION=4（58）与 DEFAULT_CONFIG（61）
164–234   日志与工具：pad2 168、log 177、isPlainObject 181、isHttpUrl 185、maskCookie 202、hasSessData 231
235–301   命令行 parseArgs 256（默认 0.0.0.0:8090）
302–1270  配置校验与规范化（改 schema 必看）：validateGlobal 306（含 notifyToken 341 / notifyForwardBarkUrl 349 /
          trustedLocalHosts、secrets 校验）、validateSettings 402、validateCountdown 540、
          snapWidth 610、clampCols 625、clampRows 631、migrateLegacyConfig 643、validateQuickLinkItem 730、
          validateQuickLinks 778、validateCalendar 860、validateTodos 916、validateWidgets 1014、
          normalizeConfig 1155、publicConfig 1209（下发前掩码 Cookie 与 secrets）、restoreMaskedCookie 1236
1271–1450 v10 配置历史快照：stableStringify 1279、listConfigBackups 1289、pruneConfigBackups 1303（保留 5 份）、
          snapshotConfig 1323、archiveConfigIfChanged 1358、handleConfigUndo 1384
1451–1561 配置文件读写（原子写入 + 串行队列）：writeChain 1455、writeConfigAtomic 1463（临时文件+fsync+rename）、
          recoverBrokenConfig 1498、loadConfigFile 1512
1562–1621 HTTP 工具：sendJson 1566、readBody 1586（上限 4 MB）
1622–1922 外部请求：B 站直播代理：BILI_UA 1628、UPSTREAM_TIMEOUT_MS 1630、
          normalizeBiliLiveTime 1679（真实开播时间解析）、normalizeBiliLiveItem 1693、
          extractBiliLiveList 1723、fetchBiliLive 1737、handleBiliLive 1792、handleBiliAvatar 1849
1923–2361 网站图标：内存+磁盘双层缓存（TTL 7 天）、isPrivateHost 2125、faviconResolve 2221、
          faviconFor 2265、handleFavicon 2320
2362–2916 天气与通用穿墙代理：WEATHER_TTL_MS 2366、WEATHER_STALE_MAX_MS 2371、WEATHER_CACHE_MAX 2373、
          GEO_CACHE_TTL_MS 2381 / GEO_CACHE_FILE 2383、GEO_TIMEOUT_MS 2388（5 s × 3 次重试）、
          weatherCacheGet 2438 / weatherCacheSet 2448、weatherCacheGetStale 2460（24 h 兜底旧数据）、
          geoCacheGet 2469 / geoCacheSet 2480、fetchJsonWithTimeout 2535、resolvePlace 2550、
          weatherGeoError 2574、buildWeather 2579（Open-Meteo 免 Key，缓存 30 min，预报 8 s × 2 次重试）、
          handleWeather 2668（同城并发合并，上游失败回退旧数据并打 stale:true）、
          isTrustedLocalHost 2741（v22：命中 global.trustedLocalHosts 才放行内网）、
          expandSecretPlaceholders 2762（v22：{{SECRET_KEY}} → global.secrets）、
          handleProxy 2774（POST 任意 URL → {ok,status,contentType,data}）
2917–3143 网页嵌入代理：EMBED_STRIP_HEADERS 2929、decompressBody 2958、decodeBodyText 2982、
          injectEmbedBase 3016、handleEmbed 3069（供 custom_embed 卡片用）
3144–3373 RSS/Atom 聚合：rssCache 3151（15 min，≤50 条）、parseFeedXml 3246（原生正则，
          v21 起频道级 link 兜底 3254：item/entry 自身无 http(s) link 时继承 channel<->feed 级 link）、
          rssCacheGet 3283 / rssCacheSet 3293、handleRss 3301
3374–3612 随机壁纸：isPrivateHost 3382（**与 2125 同名不同实现，勿合并**）、fetchBingWallpapers 3399、
          handleWallpaperRandom 3440、handleWallpaperImage 3544
3613–3799 书签桥接：sanitizeBookmarkUrl 3618、sanitizeBookmarkTree 3633（≤8000 节点、深度 ≤16）、
          normalizeBookmarksPayload 3678、loadBookmarksCache / saveBookmarksCache、handleBookmarks 3742
3800–4195 v21 统一消息收件箱：MESSAGE_LEVELS 3806、normalizeMessageLevel 3811（Bark level / ntfy priority
          收敛四档）、clipText 3822、sanitizeStoredMessage 3827、writeJsonAtomic 3847、loadMessages 3871、
          queueMessagesTask 3893（读-改-写串行）、appendMessage 3900（最新在前，超 200 条滚动丢弃）、
          markMessagesRead 3911、clearMessages 3933、pickFirstString 3946、
          parseNotifyRequest 3960（全协议自适应：Bark 路径传参 / ntfy 纯文本 Body + 请求头 / 通用 JSON 与表单）、
          notifyAuthorized 4039（可选 global.notifyToken：?token= 与 Authorization: Bearer）、
          forwardNotifyToBark 4053（可选 global.notifyForwardBarkUrl 异步转发，失败只记日志）、
          messagesSummary 4077、handleNotify 4093（GET/POST/DELETE + /api/notify/:topic）
4196–4426 v23 宿主机与服务探针（只读）：sampleCpuTimes 4209、readCpuUsage 4227（差分算实时占用）、
          readDiskUsage 4245（数据盘 statfs，失败退回根分区）、normalizeProbeServices 4272、
          collectProbeServices 4292（汇总各 system_monitor 卡片登记的服务，去重 ≤24）、
          probeService 4309（只取连通性/状态码/耗时，正文立刻丢弃）、collectSystemMonitor 4348、
          buildSystemMonitor 4394（5 s TTL + 并发合并）、handleSystemMonitor 4412
4427–4753 路由层：handleGetConfig 4431、handlePostConfig 4441（校验→快照→原子写）、serveStatic 4548、
          handleRequest 4588（路径→处理函数分发表；/api/notify* 4622、/api/system-monitor 4631）
4754–4821 启动：main 4758、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
```

**本项目只有一个外部推送接收端**：`POST /api/notify`（v21 起，写入 `data/messages.json`，滚动保留最近 200 条）与 `POST /api/bookmarks`（扩展推送书签树）。

### 2.3 `static/index.html` 区块地图

```
1–7         head 元信息（8 起为 <style>）
8–3550      <style>：设计令牌 9（:root 9 / 暗色 37 / 毛玻璃 backdrop-filter 215）、展示态-编辑态隔离 283、
            v19 框选 354、@container card 容器查询 764、组件样式（custom_embed 列表 1171、rss 1247、
            world_clock 1287、universal_http 1345、快捷链接原位拖拽 1621）、双栏书签浮层 1937、
            截断角标 .fit-more 2690、cqh 高度密度 2734、四档密度 xs 2876 / sm 3021 / md 3090 / lg 3101、
            v17 直播弹性模板 3175、notification_inbox 3324、v23 宿主机与服务探针 3481
3551–3718   内联脚本①：首屏快照零闪烁（readCache 3562、proxyUrl 3624）
3719–3911   body DOM：<main class="grid" id="grid"> 3761、书签浮层 #bmScrim 3839、设置抽屉 #drawer 3872、
            #toast 3910、添加组件模态框 3764、全局与壁纸设置模态框 3800、单卡参数设置模态框 3819
3912–16995  主脚本
  3915–4932   常量与工具：el 4006、首屏快照 4013–4141、attachListFitter 4158（真双向高度自适应截断器）、
              v15 局部静默轮询调度器 4407–4932（SILENT_REFRESH_DEFAULTS 4421、门面 silentRefresh 4473）、
              fmtDateTime 4685、前端 normalizeConfig 4772（与服务端同口径）
  4933–5037   全局状态 state 4937
  5038–5243   组件注册表 registerWidget 5054、widgetLabel 5063、defaultWidget 5068
  5244–5454   search 5246（render 5289）
  5455–5841   countdown 5457（tick 5614、editor 5730；v19 正计时 direction:'up' 同段；
              v24 渐进式披露：xs 只留单段核心数字、sm 给「天+小时」，md/lg 才是完整天/时/分/秒）
  5842–6384   calendar 5844：renderMonthGrid 6215、renderMonth 6236、tick 6259、editor 6330
  6385–7134   bilibili_live：parseBiliTime 6410、v17 连续网格求解器 6475（liveCellScore 6516、
              solveLiveGrid 6545）、registerWidget 6613、实例状态 applyLiveGrid 6706、refreshLayout 6743、
              renderList 6816、editor 7070、paintInfo 7074
  7135–7755   custom_embed 7211：copyTextToClipboard 7142（非安全上下文退化 legacyCopyText，生产 http
              内网地址必须保留兜底）、pickByPath 7179、renderIframe 7266、renderApiList 7408
              （v20 布局自适应 auto/grid/single + 紧凑拆分 + 点击复制）
  7756–8034   rss_feed 7774（load 7884）
  8035–8316   world_clock 8127：zoneOffsetMinutes 8055、fmtZoneTime 8085、tick 8190、editor 8231
              （v24 xs 改等列紧凑瓷砖，日期/时差在 xs 与窄卡收起）
  8317–9686   universal_http 8531：v23 KPI 主指标头 / 语义化徽章 / 状态变量 8380、runAction 8797、
              renderDataResult 8976、render 9039、editor 9096
  9687–10889  quick_links：quickLinkIcon 9690、quickLinkIconNode 9764、buildQuickLinkFields 9850、
              文件夹浮层 9937（openQuickFolderPop 9960）、registerWidget 10233（render 10562、editor 10703）
  10890–11151 todo_memo 10890（renderList 10929、addTodo 10980、relayout 11053）
  11152–11638 weather 11152（weatherSig 11259、applyHeightTier 11291、render 11356、load 11467）
  11639–12205 notification_inbox：NOTIFY_LEVEL_TEXT 11642、notifyLevelText 11644、fetchNotifyList 11649、
              notifyInboxChanged 11663、notifyAlert 11668（新消息浮窗）、messageCenter 11715（消息中心弹窗：
              按 topic 筛选 / 完整内容 / 标为已读 setRead 11806 / 清空 11828）、registerWidget 11923
              （cfg 11954、mode 11958 三态 list/ticker/badge、showState 11967、fillTicker 11976、
              render 11999、load 12093）
  12206–12602 system_monitor：sysFmtBytes 12209、sysFmtUptime 12218、sysPct 12229、registerWidget 12235
              （cfg 12251、host 12262、services 12266、barClass 12278、makeTile 12284、buildTiles 12303、
              buildServices 12320、buildDetail 12358、buildMini 12384、render 12413、load 12443、
              addRow 12527、syncServices 12552）
  12603–12929 外观：resolvedTheme 12607、applyWallpaperVars 12659、applyPalette 12713、
              extractPalette 12801、applyWallpaper 12853
  12930–14187 网格与卡片：GRID_COLUMNS=24 12940 与 GRID_ROW_PX=24 12941、内容缩放 12966–13089、
              密度四档 ResizeObserver 13090–13315、拖拽缩放吸附 13316–13475（measureGridMetrics 13319）、
              编辑态自由拖拽与碰撞避让 13476–14187（v19 框选与整组移动 13606 起，
              nearestFreeSlot 13908、findFreeSlot 13965、ensureWidgetCoords 13988、renderAll 14094）
  14188–14311 保存：validateClientConfig 14192、scheduleSave 14243、flushSave 14249（防抖 POST）
  14312–15955 设置抽屉与模态框：undoConfig 14320、renderGlobalForm 14373、buildWidgetEditor 14857、
              卡片滚动链 15134、浮层滚动锁 15187、openDrawer 15241、setEditing 15259、
              单卡参数设置模态框 15308、全局与壁纸设置模态框 15328、添加组件模态框 15705
  15956–16995 事件绑定与启动：focusSearchWidget 15964、bmState 16006、bmResolveFolder 16051、
              bmIsSafeUrl 16070、bmLinkCard 16175、bmTreeRow 16316、bmHandleKey 16472、
              renderBookmarksPanel 16527、applyBookmarkTree 16626、loadBookmarksFromServer 16656、
              bindBookmarkBridge 16708、init 16948（两阶段启动：先 localStorage 快照零等待出画面，
              再后台静默校准）
```

行号会随迭代漂移：**改动跨越上述边界时请同步更新本节**。

---

## 3. 数据持久化与 Schema 契约

| 路径 | 作用 | 关键字段 |
| --- | --- | --- |
| `config.json` | 唯一配置真源 | `version`(4) / `global.bilibiliCookie`、`bilibiliRefreshSec`；**v21 可选** `global.notifyToken`（收件箱鉴权，空=不鉴权）、`global.notifyForwardBarkUrl`（收到消息后异步转发到 Bark）；**v22 可选** `global.trustedLocalHosts`（字符串数组，如 `["192.168.1.10:8123"]`，放行内网代理目标）、`global.secrets`（键值映射，下发前掩码、保存时回填）/ `settings.pageTitle,theme,openInNewTab,defaultEngineId,contentScale(0.85–1.3),background{mode,value,blur,dim,wallpaperApi,tint},searchEngines[{id,name,shortcut,url 含 {q}}]` / `widgets[{id,type,title,w,h,colSpan,x,y,config}]` |
| `bookmarks.json` | 扩展推送的书签树 | `{tree, stats{folders,links}, updatedAt, source}`，≤8000 节点 / 深度 16 |
| `messages.json` | **v21** 统一消息收件箱（Bark / ntfy / Webhook 共用） | `{items:[{id,topic,title,body,url,level,read,createdAt}]}`，最新在前，滚动保留最近 `MESSAGES_MAX=200` 条；单条正文 ≤4000 字符、标题 ≤200、topic ≤60 |
| `backups/config-<ISO>.json` | 每次写入前自动快照 | 轮转保留 `MAX_BACKUPS=5` 份，供 `/api/config/undo`；`favicon-cache/` 为图标磁盘缓存（TTL 7 天） |
| `config.json.broken-<ts>` | `recoverBrokenConfig` 隔离出的坏文件 | 仅在配置损坏时出现 |

**契约要求**
1. 新增字段必须**可选且有默认值**，走 `normalizeConfig` / `migrateLegacyConfig` 兜底；旧配置文件必须仍能启动。
2. `CONFIG_VERSION` 升级必须先在 `migrateLegacyConfig`（server.js 643）补迁移分支，**不得直接改字段含义**。
3. `global.bilibiliCookie` 是 2 年有效真实凭据：服务端掩码下发、`restoreMaskedCookie` 回填；**禁止在日志、错误、响应中输出未掩码 Cookie**。
4. `widgets[].w/h` 是 24 列 × 24px 网格单位（不是 cols/rows），另有 `x/y/colSpan`；尺寸换算只走 `snapWidth`/`clampCols`/`clampRows`。
5. 小主机上的 `data/` 是**线上真实数据**（用户布局 + Cookie）；本机 `data/` 只是调试副本，同步时不得覆盖远端 `data/`。

---

## 4. 隐私与安全铁律

1. `data/`、`*.tar.gz`、`*.tgz`、`*.zip`、`.env*`、`*.log`、`*.broken-*` 已在 `.gitignore`；**禁止 `git add -f` 绕过**，提交前必须目视 `git status`。
2. 严禁把真实 Cookie / SESSDATA / 内网地址 / 书签内容写进代码、注释、测试或提交说明；示例用 `<masked>` 占位。
3. 既有安全校验**不得删除或放宽**：
   - `isHttpUrl` / `sanitizeBookmarkUrl` / `bmIsSafeUrl`：只放行 `http(s)`，拒 `javascript:`、`data:`；
   - 两处 `isPrivateHost`（2125、3382）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；**v22 起 `handleProxy` 唯一放行通道是 `isTrustedLocalHost`（2741）——只认用户显式配置在 `global.trustedLocalHosts` 里的主机:端口，默认仍是全量拦截，禁止放宽为通配或前缀匹配**；
   - `EMBED_STRIP_HEADERS`：转发前必须剥掉 `x-frame-options` / `content-security-policy*` / `set-cookie` 等；
   - `readBody` 的 `MAX_BODY_BYTES`（4 MB）与各代理 `*_MAX_BYTES` 上限。
   - 外部资源一律经后端代理，前端不直连，保持单一可审计出口。
4. 服务默认监听 `0.0.0.0:8090`（局域网可用）；**本项目无鉴权**（`global.notifyToken` 只保护收件箱写入，不是登录态），不得直接暴露公网。
5. `global.secrets` 与 `global.bilibiliCookie` 同等对待：`publicConfig`（1209）下发前掩码、`restoreMaskedCookie`（1236）保存时回填；`{{SECRET_KEY}}` 占位符只在服务端 `expandSecretPlaceholders`（2762）展开，**明文永不进入前端与日志**。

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

**同步到 HP T628（`hpt628` = `192.168.10.50`，目录 `/opt/1panel/apps/personal-startpage/`）**
```bash
cd "<repo>"
# 1) 打包：严格排除 data/、.git/、node_modules/、日志与坏文件
tar czf "$TMPDIR/ps.tar.gz" --exclude=./data --exclude=./.git --exclude=./node_modules \
  --exclude='*.log' --exclude='*.broken-*' .
scp -o BatchMode=yes "$TMPDIR/ps.tar.gz" hpt628:/tmp/ps.tar.gz
# 2) 解压覆盖并核对 data/ 指纹未变（前后两次必须一致，否则立即停止回滚）
ssh -o BatchMode=yes hpt628 "cd /opt/1panel/apps/personal-startpage && \
  md5sum data/config.json data/bookmarks.json && tar -xzf /tmp/ps.tar.gz -C . && \
  md5sum data/config.json data/bookmarks.json"
# 3) 重建容器（static/ 与 server.js 在镜像内，改前端也必须 --build）
ssh -o BatchMode=yes hpt628 "cd /opt/1panel/apps/personal-startpage && docker compose up -d --build"
# 4) 验收
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.10.50:8090/
ssh -o BatchMode=yes hpt628 "docker ps --filter name=personal-startpage --format '{{.Status}}'"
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