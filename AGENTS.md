# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 14612 行）。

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
| `server.js`（3872 行） | 全部后端：静态托管 + 配置读写 + 6 类外部数据代理 + 书签落盘 |
| `static/index.html`（14612 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表 / 24 列网格 / 设置抽屉 |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`） |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、按 `CANDIDATES` **串行**探测地址，见第 6 节第 6 条） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–37      头部注释、require、路径常量（DATA_DIR 28 / CONFIG_FILE 29 / BACKUP_DIR 31 / BOOKMARKS_FILE 35）
39–143    CONFIG_VERSION=4（46）与 DEFAULT_CONFIG（49）
144–198   日志与工具：pad2 148、log 157、isPlainObject 161、isHttpUrl 165、maskCookie 182、hasSessData 196
200–265   命令行 parseArgs 221（默认 0.0.0.0:8090）
267–1069  配置校验与规范化（改 schema 必看）：validateGlobal 271、validateSettings 299、validateCountdown 437、
          snapWidth 507、clampCols 522、clampRows 528、migrateLegacyConfig 540、validateQuickLinkItem 627、
          validateQuickLinks 675、validateCalendar 757、validateTodos 813、validateWidgets 855、
          normalizeConfig 992、publicConfig 1046（下发前掩码 Cookie）、restoreMaskedCookie 1059
1070–1249 v10 配置历史快照：stableStringify 1078、listConfigBackups 1088、pruneConfigBackups 1102（保留 5 份）、
          snapshotConfig 1122、archiveConfigIfChanged 1157、handleConfigUndo 1183
1250–1360 配置文件读写（原子写入 + 串行队列）：writeChain 1254、writeConfigAtomic 1262（临时文件+fsync+rename）、
          recoverBrokenConfig 1297、loadConfigFile 1311
1361–1420 HTTP 工具：sendJson 1365、readBody 1385（上限 4 MB）
1421–1721 外部请求：B 站直播代理：BILI_UA 1427、UPSTREAM_TIMEOUT_MS 1429、
          normalizeBiliLiveTime 1478（真实开播时间解析）、normalizeBiliLiveItem 1492、
          extractBiliLiveList 1522、fetchBiliLive 1536、handleBiliLive 1591、handleBiliAvatar 1648
1722–2160 网站图标：内存+磁盘双层缓存 1744–1830（TTL 7 天）、isPrivateHost 1924、faviconResolve 2020、
          faviconFor 2064、handleFavicon 2119
2161–2629 天气与通用穿墙代理：WEATHER_TTL_MS 2165、weatherCache 2171、weatherInflight 2174、
          GEO_CACHE_TTL_MS 2180 / GEO_CACHE_FILE 2182（data/weather-geo-cache.json）、GEO_TIMEOUT_MS 2187
          （5 s × 3 次重试，替代单次 12 s）、geoCache 2192、weatherCacheGet 2237、weatherCacheSet 2247、
          weatherCacheGetStale 2259（24 h 兜底旧数据）、geoCacheGet 2268 / geoCacheSet 2279、flushGeoCache 2298、
          loadGeoCacheFile 2316、fetchJsonWithTimeout 2334、resolvePlace 2349、weatherGeoError 2373、
          buildWeather 2378（Open-Meteo 免 Key，缓存 30 min，预报 8 s × 2 次重试）、
          handleWeather 2467（同城并发合并，上游失败回退旧数据并打 stale:true）、
          handleProxy 2521（POST 任意 URL → {ok,status,contentType,data}）
2630–2856 网页嵌入代理：EMBED_STRIP_HEADERS 2642、decompressBody 2671、decodeBodyText 2695、
          injectEmbedBase 2729、handleEmbed 2782（供 custom_embed 卡片用）
2857–3069 RSS/Atom 聚合：rssCache 2864（15 min，≤50 条）、parseFeedXml 2947（原生正则）、
          rssCacheGet 2979 / rssCacheSet 2989、handleRss 2997
3070–3308 随机壁纸：isPrivateHost 3078（**与 1924 同名不同实现，勿合并**）、fetchBingWallpapers 3095、
          handleWallpaperRandom 3136、handleWallpaperImage 3240
3309–3495 书签桥接：sanitizeBookmarkUrl 3314、sanitizeBookmarkTree 3329（≤8000 节点、深度 ≤16）、
          normalizeBookmarksPayload 3374、loadBookmarksCache 3399 / saveBookmarksCache 3413、
          handleBookmarks 3438（GET 读、POST 收推送）
3496–3805 路由层：handleGetConfig 3500、handlePostConfig 3510（校验→快照→原子写）、serveStatic 3615、
          handleRequest 3655（路径→处理函数分发表）
3806–3872 启动：main 3810、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
```

**本项目没有"消息推送网关"，也没有 `data/messages.json`**；唯一外部推送接收端是 `POST /api/bookmarks`。

### 2.3 `static/index.html` 区块地图

```
1–7         head 元信息（8 起为 <style>）
8–3133      <style>：设计令牌 9（:root 9 / 暗色 42 / 毛玻璃 backdrop-filter 215）、展示态-编辑态隔离 283、
            组件样式（rss 1169、world_clock 1209、universal_http 1267、快捷链接原位拖拽 1451）、
            双栏书签浮层样式 1767、截断角标 .fit-more 2520、cqh 高度密度 2563、@container card 764 起、
            四档密度 xs 2706 / sm 2830 / md 2899 / lg 2910、v17 直播弹性模板 2983、v19 框选样式 354
3134–3301   内联脚本①：首屏快照零闪烁（readCache 3145、proxyUrl 3207）
3303–3493   body DOM：<main class="grid" id="grid"> 3344、书签浮层 #bmScrim 3422、设置抽屉 #drawer 3455、#toast 3493
3495–14713  主脚本
  3498–4490   常量与工具：el 3583、首屏快照 3590–3718、attachListFitter 3735（真双向高度自适应截断器）；
              v15 局部静默轮询调度器 3984–4491（SILENT_REFRESH_DEFAULTS 3998、门面 silentRefresh 4046）；
              fmtDateTime 4258、前端 normalizeConfig 4331（与服务端同口径）
  4492–4595   全局状态 state 4496
  4597–4778   组件注册表 registerWidget 4613、widgetLabel 4622、defaultWidget 4627
  4780–4989   search 4782
  4991–5337   countdown 4993（tick 5112；v19 正计时方向判断同段）
  5338–5879   calendar 5340：renderMonthGrid 5711、renderMonth 5732、tick 5755、editor 5826
  5881–6629   bilibili_live 6109：parseBiliTime 5906、resolveLiveStart 5936、fmtLiveDuration 5953、
              v17 连续网格求解器 5971–6060（liveCellScore 6012、solveLiveGrid 6041）、
              实例状态 applyLiveGrid 6202、refreshLayout 6239、renderList 6312、editor 6566、paintInfo 6570
  6631–7049   custom_embed：pickByPath 6634、registerWidget 6666（renderIframe 6711）
  7051–7328   rss_feed 7069（load 7179）
  7330–7610   world_clock 7422（zoneOffsetMinutes 7350、fmtZoneTime 7380、tick 7485、editor 7526）
  7612–8440   universal_http 7684：runAction 7911、renderDataResult 7980、render 8039、editor 8096
  8442–9643   quick_links：quickLinkIcon 8445、quickLinkIconNode 8519、文件夹浮层 8692、
              registerWidget 8988（render 9317、editor 9458）
  9645–9905   todo_memo 9647（renderList 9684、addTodo 9735、relayout 9808）
  9907–10392  weather 9942（weatherSig 10014、applyHeightTier 10046、render 10111、load 10222）
  10394–10719 外观：主题/标题/壁纸/主色调（resolvedTheme 10398、applyWallpaperVars 10450、
              applyPalette 10504、extractPalette 10592、applyWallpaper 10644）
  10721–11977 网格与卡片：GRID_COLUMNS=24 10731 与 GRID_ROW_PX=24 10732、内容缩放 10757–10879、
              密度四档 ResizeObserver 10886–11105、拖拽缩放吸附 11107–11265（measureGridMetrics 11110）、
              编辑态自由拖拽与碰撞避让 11267–11977（v19 框选与整组移动 11294 起，nearestFreeSlot 11699、
              findFreeSlot 11756、ensureWidgetCoords 11779、renderAll 11885）
  11979–12101 保存：validateClientConfig 11983、scheduleSave 12034、flushSave 12040（防抖 POST）
  12103–13672 设置抽屉与模态框：undoConfig 12111、renderGlobalForm 12164、buildWidgetEditor 12577、
              卡片滚动链 12854、浮层滚动锁 12907、openDrawer 12961、setEditing 12979、
              单卡参数设置模态框 13030、全局与壁纸设置模态框 13048、添加组件模态框 13425
  13674–14713 事件绑定与启动：focusSearchWidget 13682、bmState 13724、bmResolveFolder 13769、
              bmIsSafeUrl 13788、bmLinkCard 13893、bmTreeRow 14034、bmHandleKey 14190、
              renderBookmarksPanel 14245、applyBookmarkTree 14344、loadBookmarksFromServer 14374、
              bindBookmarkBridge 14426、init() 14666（两阶段启动：先 localStorage 快照零等待出画面，再后台静默校准）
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
2. `CONFIG_VERSION` 升级必须先在 `migrateLegacyConfig`（server.js 540）补迁移分支，**不得直接改字段含义**。
3. `global.bilibiliCookie` 是 2 年有效真实凭据：服务端掩码下发、`restoreMaskedCookie` 回填；**禁止在日志、错误、响应中输出未掩码 Cookie**。
4. `widgets[].w/h` 是 24 列 × 24px 网格单位（不是 cols/rows），另有 `x/y/colSpan`；尺寸换算只走 `snapWidth`/`clampCols`/`clampRows`。
5. 小主机上的 `data/` 是**线上真实数据**（用户布局 + Cookie）；本机 `data/` 只是调试副本，同步时不得覆盖远端 `data/`。

---

## 4. 隐私与安全铁律

1. `data/`、`*.tar.gz`、`*.tgz`、`*.zip`、`.env*`、`*.log`、`*.broken-*` 已在 `.gitignore`；**禁止 `git add -f` 绕过**，提交前必须目视 `git status`。
2. 严禁把真实 Cookie / SESSDATA / 内网地址 / 书签内容写进代码、注释、测试或提交说明；示例用 `<masked>` 占位。
3. 既有安全校验**不得删除或放宽**：
   - `isHttpUrl` / `sanitizeBookmarkUrl` / `bmIsSafeUrl`：只放行 `http(s)`，拒 `javascript:`、`data:`；
   - 两处 `isPrivateHost`（1924、3078）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；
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
6. **`newtab.js` 的地址探测必须串行，禁止改回 `Promise.all`**：并行是「谁先响应谁赢」，本机回环 ~2ms、局域网小主机 ~22ms，并行竞速中局域网必输，`CANDIDATES` 顺序形同虚设；一旦选中本机就会 `rememberAddr` 记死，此后每次开新标签页都连本机那份未同步的配置（RSS 源、布局全错位）。配套不变式：① 回环地址（`127.0.0.1`/`localhost`/`::1`）永不写入 `chrome.storage`；② `boot()` 读到回环地址不直接采用，改为重新探测；③ 首选地址（非回环 / 用户手动指定）加载超时**不自动降级**，停在错误态由用户决定。