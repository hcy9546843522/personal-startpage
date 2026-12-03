# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 13804 行）。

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
| `server.js`（3864 行） | 全部后端：静态托管 + 配置读写 + 6 类外部数据代理 + 书签落盘 |
| `static/index.html`（13804 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表 / 24 列网格 / 设置抽屉 |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`） |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、多地址探测） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–37      头部注释、require、路径常量（DATA_DIR 28 / CONFIG_FILE 29 / BACKUP_DIR 31 / BOOKMARKS_FILE 35）
39–143    CONFIG_VERSION=4（46）与 DEFAULT_CONFIG（49）；144–198 日志与工具：pad2 148、log 157、isPlainObject 161、
          isHttpUrl 165、maskCookie 182、hasSessData 196；200–265 命令行 parseArgs 221（默认 0.0.0.0:8090）
267–1063  配置校验与规范化（改 schema 必看）：validateGlobal 271、validateSettings 299、validateCountdown 437、
          snapWidth 501、clampCols 516、clampRows 522、migrateLegacyConfig 534、validateQuickLinkItem 621、
          validateQuickLinks 669、validateCalendar 751、validateTodos 807、validateWidgets 849、
          normalizeConfig 986、publicConfig 1040（下发前掩码 Cookie）、restoreMaskedCookie 1053
1064–1243 v10 配置历史快照：stableStringify 1072、listConfigBackups 1082、pruneConfigBackups 1096（保留 5 份）、
          snapshotConfig 1116、archiveConfigIfChanged 1151、handleConfigUndo 1177
1244–1354 配置文件读写（原子写入 + 串行队列）：writeChain 1248、writeConfigAtomic 1256（临时文件+fsync+rename）、
          recoverBrokenConfig 1291、loadConfigFile 1305
1355–1414 HTTP 工具：sendJson 1359、readBody 1379（上限 4 MB）
1415–1715 外部请求：B 站直播代理：BILI_UA 1421、UPSTREAM_TIMEOUT_MS 1423、
          normalizeBiliLiveTime 1472（真实开播时间解析）、normalizeBiliLiveItem 1486、
          extractBiliLiveList 1516、fetchBiliLive 1530、handleBiliLive 1585、handleBiliAvatar 1642
1716–2154 网站图标：内存+磁盘双层缓存 1738–1824（TTL 7 天）、isPrivateHost 1918、faviconResolve 2014、
          faviconFor 2058、handleFavicon 2113
2155–2623 天气与通用穿墙代理：WEATHER_TTL_MS 2159、weatherCache 2165、weatherInflight 2168、
          GEO_CACHE_TTL_MS 2174 / GEO_CACHE_FILE 2176（data/weather-geo-cache.json）、GEO_TIMEOUT_MS 2181
          （5 s × 3 次重试，替代单次 12 s）、geoCache 2186、weatherCacheGet 2231、weatherCacheSet 2241、
          weatherCacheGetStale 2253（24 h 兜底旧数据）、geoCacheGet 2262 / geoCacheSet 2273、flushGeoCache 2291、
          loadGeoCacheFile 2310、fetchJsonWithTimeout 2328、resolvePlace 2343、weatherGeoError 2367、
          buildWeather 2372（Open-Meteo 免 Key，缓存 30 min，预报 8 s × 2 次重试）、
          handleWeather 2461（同城并发合并，上游失败回退旧数据并打 stale:true）、
          handleProxy 2515（POST 任意 URL → {ok,status,contentType,data}）
2624–2850 网页嵌入代理：EMBED_STRIP_HEADERS 2636、decompressBody 2665、decodeBodyText 2689、
          injectEmbedBase 2723、handleEmbed 2776（供 custom_embed 卡片用）
2851–3061 RSS/Atom 聚合：rssCache 2858（15 min，≤50 条）、parseFeedXml 2941（原生正则）、
          rssCacheGet 2973 / rssCacheSet 2983、handleRss 2991
3062–3300 随机壁纸：isPrivateHost 3070（**与 1918 同名不同实现，勿合并**）、fetchBingWallpapers 3087、
          handleWallpaperRandom 3128、handleWallpaperImage 3232
3301–3487 书签桥接：sanitizeBookmarkUrl 3306、sanitizeBookmarkTree 3321（≤8000 节点、深度 ≤16）、
          normalizeBookmarksPayload 3366、loadBookmarksCache 3391 / saveBookmarksCache 3405、
          handleBookmarks 3430（GET 读、POST 收推送）
3488–3797 路由层：handleGetConfig 3492、handlePostConfig 3502（校验→快照→原子写）、serveStatic 3607、
          handleRequest 3647（路径→处理函数分发表）
3798–3864 启动：main 3802、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
```

**本项目没有"消息推送网关"，也没有 `data/messages.json`**；唯一外部推送接收端是 `POST /api/bookmarks`。

### 2.3 `static/index.html` 区块地图

```
1–7         head 元信息（8 起为 <style>）
8–3044      <style>：设计令牌 9（:root 9 / 暗色 38 / 毛玻璃 backdrop-filter 190）、展示态-编辑态隔离 363、
            组件样式（rss 1116、world_clock 1156、universal_http 1214、快捷链接拖拽 1398）、
            双栏书签浮层样式 1684、截断角标 .fit-more 2428、cqh 密度切换 2474、@container card 2553、
            四档密度 xs 2617 / sm 2741 / md 2810 / lg 2821、v17 直播弹性模板 2894
3045–3160   内联脚本①：首屏快照零闪烁（readCache 3056、proxyUrl 3118）
3162–3352   body DOM：<main id="grid"> 3203、书签浮层 #bmScrim 3281、设置抽屉 #drawer 3314、#toast 3352
3354–13803  主脚本
  3357–4344   常量与工具：el 3442、首屏快照 3449–3574、attachListFitter 3594（真双向高度自适应截断器）；
              v15 局部静默轮询调度器 3843–4115（SILENT_REFRESH_DEFAULTS 3857、门面 silentRefresh 3905）；
              fmtDateTime 4117、前端 normalizeConfig 4190（与服务端同口径）
  4346–4447   全局状态 state 4350
  4449–4630   组件注册表 registerWidget 4465、widgetLabel 4474、defaultWidget 4479
  4632–4841   search 4634
  4843–5120   countdown 4845（tick 4947）
  5121–5662   calendar 5123：renderMonthGrid 5494、renderMonth 5515、tick 5538、editor 5609
  5664–6412   bilibili_live 5892：parseBiliTime 5689、resolveLiveStart 5719、fmtLiveDuration 5736、
              v17 连续网格求解器 5754–5824（liveCellScore 5795、solveLiveGrid 5824）、
              实例状态 applyLiveGrid 5985、refreshLayout 6022、renderList 6095、editor 6349、paintInfo 6353
  6414–6832   custom_embed：pickByPath 6417、registerWidget 6449（renderIframe 6494）
  6834–7111   rss_feed 6852（load 6962）
  7113–7393   world_clock 7205（zoneOffsetMinutes 7133、fmtZoneTime 7163、tick 7268、editor 7309）
  7395–8223   universal_http 7467：runAction 7694、renderDataResult 7763、render 7822、editor 7879
  8225–9211   quick_links：quickLinkIcon 8228、quickLinkIconNode 8302、文件夹浮层 8384、
              registerWidget 8477（render 8806、editor 8944）
  9213–9473   todo_memo 9215（renderList 9252、addTodo 9303、relayout 9376）
  9475–9900   weather 9477（weatherSig 9549、applyHeightTier 9581、render 9646、load 9743）
  9902–10140  外观：主题/标题/壁纸/主色调（resolvedTheme 9906、applyWallpaperVars 9948、
              applyPalette 9975、extractPalette 10013、applyWallpaper 10065）
  10142–11084 网格与卡片：GRID_COLUMNS=24 10152 与 GRID_ROW_PX=24 10153、内容缩放 10178–10300、
              密度四档 ResizeObserver 10302–10509、拖拽缩放吸附 10511–10669（measureGridMetrics 10514）、
              编辑态自由拖拽与碰撞避让 10671–11084（nearestFreeSlot 10806、findFreeSlot 10863、
              ensureWidgetCoords 10886、renderAll 10992）
  11086–11208 保存：validateClientConfig 11090、scheduleSave 11141、flushSave 11147（防抖 POST）
  11210–12775 设置抽屉与模态框：undoConfig 11218、renderGlobalForm 11271、buildWidgetEditor 11684、
              卡片滚动链 11961、浮层滚动锁 12014、openDrawer 12068、编辑模式 12083、
              单卡参数设置模态框 12131、全局与壁纸设置模态框 12151、添加组件模态框 12528
  12777–13803 事件绑定与启动：focusSearchWidget 12785、bmState 12827、bmResolveFolder 12872、
              bmIsSafeUrl 12891、bmLinkCard 12996、bmTreeRow 13137、bmHandleKey 13293、
              renderBookmarksPanel 13348、applyBookmarkTree 13447、loadBookmarksFromServer 13477、
              bindBookmarkBridge 13529、init() 13756（两阶段启动：先 localStorage 快照零等待出画面，再后台静默校准）
```

行号会随迭代漂移：**改动跨越上述边界时请同步更新本节**。

---

## 3. 数据持久化与 Schema 契约

| 路径 | 作用 | 关键字段 |
| --- | --- | --- |
| `config.json` | 唯一配置真源 | `version`(4) / `global.bilibiliCookie`、`bilibiliRefreshSec` / `settings.pageTitle,theme,openInNewTab,defaultEngineId,contentScale(0.85–1.3),background{mode,value,blur,dim,wallpaperApi,tint},searchEngines[{id,name,shortcut,url 含 {q}}]` / `widgets[{id,type,title,w,h,colSpan,x,y,config}]` |
| `bookmarks.json` | 扩展推送的书签树 | `{tree, stats{folders,links}, updatedAt, source}`，≤8000 节点 / 深度 16 |
| `backups/config-<ISO>.json` | 每次写入前自动快照 | 轮转保留 `MAX_BACKUPS=5` 份，供 `/api/config/undo`；`favicon-cache/` 为图标磁盘缓存（TTL 7 天） |
| `config.json.broken-<ts>` | `recoverBrokenConfig` 隔离出的坏文件 | 仅在配置损坏时出现 |

**契约要求**
1. 新增字段必须**可选且有默认值**，走 `normalizeConfig` / `migrateLegacyConfig` 兜底；旧配置文件必须仍能启动。
2. `CONFIG_VERSION` 升级必须先在 `migrateLegacyConfig`（server.js 534）补迁移分支，**不得直接改字段含义**。
3. `global.bilibiliCookie` 是 2 年有效真实凭据：服务端掩码下发、`restoreMaskedCookie` 回填；**禁止在日志、错误、响应中输出未掩码 Cookie**。
4. `widgets[].w/h` 是 24 列 × 24px 网格单位（不是 cols/rows），另有 `x/y/colSpan`；尺寸换算只走 `snapWidth`/`clampCols`/`clampRows`。
5. 小主机上的 `data/` 是**线上真实数据**（用户布局 + Cookie）；本机 `data/` 只是调试副本，同步时不得覆盖远端 `data/`。

---

## 4. 隐私与安全铁律

1. `data/`、`*.tar.gz`、`*.tgz`、`*.zip`、`.env*`、`*.log`、`*.broken-*` 已在 `.gitignore`；**禁止 `git add -f` 绕过**，提交前必须目视 `git status`。
2. 严禁把真实 Cookie / SESSDATA / 内网地址 / 书签内容写进代码、注释、测试或提交说明；示例用 `<masked>` 占位。
3. 既有安全校验**不得删除或放宽**：
   - `isHttpUrl` / `sanitizeBookmarkUrl` / `bmIsSafeUrl`：只放行 `http(s)`，拒 `javascript:`、`data:`；
   - 两处 `isPrivateHost`（1918、3070）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；
   - `EMBED_STRIP_HEADERS`：转发前必须剥掉 `x-frame-options` / `content-security-policy*` / `set-cookie` 等；
   - `readBody` 的 `MAX_BODY_BYTES`（4 MB）与各代理 `*_MAX_BYTES` 上限。
   - 外部资源一律经后端代理，前端不直连，保持单一可审计出口。
4. 服务默认监听 `0.0.0.0:8090`（局域网可用）；**本项目无鉴权**，不得直接暴露公网。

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