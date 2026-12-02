# AGENTS.md — 后续 AI 维护交接

接手本仓库先读本文件，再按行号局部读源码。**不要全量通读**（`static/index.html` 有 13588 行）。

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
| `server.js`（3690 行） | 全部后端：静态托管 + 配置读写 + 6 类外部数据代理 + 书签落盘 |
| `static/index.html`（13588 行） | 全部前端：设计令牌 / 组件样式 / 组件注册表 / 24 列网格 / 设置抽屉 |
| `data/` | 运行数据（**已 gitignore，绝不入库**，见第 4 节） |
| `package.json` `Dockerfile` `docker-compose.yml` | 启动脚本与编排（`8090:8090`，挂载 `./data:/app/data`） |
| `chrome-bookmark-bridge/` | MV3 扩展：`manifest.json`（覆写新标签页 + 注入 content script）、`background.js`（`chrome.bookmarks` 监听→广播）、`content.js`（postMessage 桥）、`newtab.html`/`newtab.js`（iframe 承载起始页、多地址探测） |
| `README.md` | 面向人的完整文档；与代码冲突时**以代码与本文件为准** |

### 2.2 `server.js` 区块地图

```
1–37      头部注释、require、路径常量（DATA_DIR/CONFIG_FILE/BACKUP_DIR/BOOKMARKS_FILE）
39–143    CONFIG_VERSION=4 与 DEFAULT_CONFIG；144–199 日志与工具：log、isPlainObject、
          isHttpUrl、maskCookie、hasSessData；200–266 命令行 parseArgs（默认 0.0.0.0:8090）
267–1063  配置校验与规范化（改 schema 必看）：validateGlobal 271、validateSettings 299、validateCountdown 437、
          snapWidth 501、clampCols 516、clampRows 522、migrateLegacyConfig 534、validateQuickLinkItem 621、
          validateQuickLinks 669、validateCalendar 751、validateTodos 807、validateWidgets 849、
          normalizeConfig 986、publicConfig 1040（下发前掩码 Cookie）、restoreMaskedCookie 1053
1064–1354 原子存储与落盘：stableStringify 1072、listConfigBackups 1082、pruneConfigBackups 1096（保留 5 份）、
          snapshotConfig 1116、archiveConfigIfChanged 1151、handleConfigUndo 1177、writeChain 串行队列 1248、
          writeConfigAtomic 1256（临时文件+fsync+rename）、recoverBrokenConfig 1291、loadConfigFile 1305
1355–1414 HTTP 工具：sendJson 1359、sendText 1369、readBody 1379（上限 4 MB）
1415–1715 B 站直播代理：normalizeBiliLiveTime 1472（真实开播时间解析）、normalizeBiliLiveItem 1486、
          extractBiliLiveList 1516、fetchBiliLive 1530、handleBiliLive 1585、handleBiliAvatar 1642
1716–2154 网站图标：内存+磁盘双层缓存 1738–1824（TTL 7 天）、isPrivateHost 1918、faviconResolve 2014、
          faviconFor 2058、handleFavicon 2113
2155–2450 天气与通用穿墙代理：buildWeather 2228（Open-Meteo 免 Key，缓存 30 min）、handleWeather 2316、
          handleProxy 2342（POST 任意 URL → {ok,status,contentType,data}）
2451–2677 网页嵌入代理：EMBED_STRIP_HEADERS 2463、decompressBody 2492、decodeBodyText 2516、
          injectEmbedBase 2550、handleEmbed 2603（供 custom_embed 卡片用）
2678–2888 RSS/Atom 聚合：parseFeedXml 2768（原生正则）、rssCache 2800/2810（15 min，≤50 条）、handleRss 2818
2889–3127 随机壁纸：isPrivateHost 2897（**与 1918 同名不同实现，勿合并**）、fetchBingWallpapers 2914、
          handleWallpaperRandom 2955、handleWallpaperImage 3059
3128–3314 书签桥接：sanitizeBookmarkTree 3148（≤8000 节点、深度 ≤16）、normalizeBookmarksPayload 3193、
          load/saveBookmarksCache 3218/3232、handleBookmarks 3257（GET 读、POST 收推送）
3315–3624 路由层：handleGetConfig 3319、handlePostConfig 3329（校验→快照→原子写）、serveStatic 3434、
          handleRequest 3474（路径→处理函数分发表）
3625–3690 启动：main 3629、监听、SIGINT/SIGTERM 优雅关闭、uncaught 兜底
```

**本项目没有"消息推送网关"，也没有 `data/messages.json`**；唯一外部推送接收端是 `POST /api/bookmarks`。

### 2.3 `static/index.html` 区块地图

```
1–7         head 元信息
8–3041      <style>：设计令牌 9（:root 9 / 暗色 38 / 毛玻璃 backdrop-filter 190）、展示态-编辑态隔离 361、
            组件样式（rss 1113、world_clock 1153、universal 1211、快捷链接拖拽 1395）、
            双栏书签浮层样式 1681、截断角标 .fit-more 2427、cqh 密度切换 2473、@container card 2552、
            四档密度 xs 2614 / sm 2738 / md 2807 / lg 2818、v17 直播弹性模板 2891
3042–3157   内联脚本①：首屏快照零闪烁（readCache 3053、proxyUrl 3115）
3159–3349   body DOM：<main id="grid"> 3200、书签浮层 #bmScrim 3278、设置抽屉 #drawer 3311
3351–13588  主脚本
  3354–4111   常量与工具：el 3439、首屏快照 3446–3574、attachListFitter 3591（真双向高度自适应截断器）；
              v15 局部静默轮询调度器 3840–4111（SILENT_REFRESH_DEFAULTS 3854、门面 silentRefresh 3902）
  4113–4444   时间工具、前端 normalizeConfig 4186（与服务端同口径）、全局状态 state 4344
  4445–5116   组件注册表 registerWidget 4461、defaultWidget 4475；search 4628、countdown 4839
  5117–5659   calendar：日程存取 5157、悬浮预览 5184、编辑浮层 5238、按内高切月/周 5384
  5660–6365   bilibili_live：parseBiliTime 5667、resolveLiveStart 5697、fmtLiveDuration 5714、
              v17 连续网格求解器 5732–5912（liveCellScore 5773、solveLiveGrid 5802）、
              实例状态 5913–6365（applyLiveGrid 5961、refreshLayout 5998、renderList 6063、
              load 6196、paintInfo 6305）
  6366–7280   custom_embed 6366（pickByPath 6369、renderIframe 6444）、rss_feed 6752（load 6855）、
              world_clock 6999（zoneOffsetMinutes 7019、fmtZoneTime 7049、tick 7154）
  7281–8064   universal_http：数据读取模式 7480、动作触发模式 7515、runAction 7539、
              renderDataResult 7608、render 7665、editor 7780+
  8065–9052   quick_links：图标 8068–8146、文件夹浮层 8224–8360、v12 编辑态拖拽增删 8361–9052
  9053–9686   todo_memo 9053（renderList 9092、addTodo 9143、relayout 9216）、
              weather 9315（applyHeightTier 9393、render 9445、load 9540）
  9687–9926   外观：主题/标题/壁纸/主色调（resolvedTheme 9691、applyPalette 9760、
              extractPalette 9798、applyWallpaper 9850）
  9927–10870  网格与卡片：GRID_COLUMNS=24 与 GRID_ROW_PX=24 见 9937、内容缩放 9963–10086、
              密度四档 ResizeObserver 10087–10295、拖拽缩放吸附 10296–10455、
              编辑态自由拖拽与碰撞避让 10456–10870（nearestFreeSlot 10591、findFreeSlot 10648、
              ensureWidgetCoords 10671、renderAll 10777）
  10871–10994 保存：validateClientConfig 10875、scheduleSave 10926、flushSave 10932（防抖 POST）
  10995–12561 设置抽屉与模态框：undoConfig 11003、renderGlobalForm 11056、buildWidgetEditor 11469、
              卡片滚动链 11746、浮层滚动锁 11799、编辑模式 11868、
              单卡参数设置模态框 11916、全局与壁纸设置模态框 11936、添加组件模态框 12313
  12562–13539 事件绑定与书签浮层：focusSearchWidget 12570、bmState 12612、bmResolveFolder 12657、
              bmLinkCard 12781、bmTreeRow 12922、bmHandleKey 13078、renderBookmarksPanel 13133、
              applyBookmarkTree 13232、loadBookmarksFromServer 13262、bindBookmarkBridge 13314
  13541–13588 init()：两阶段启动（先 localStorage 快照零等待出画面，再后台静默校准）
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
   - 两处 `isPrivateHost`（1918、2897）：挡 localhost、127/10/192.168/172.16-31/169.254/`::1`/`fc00::`，防代理沦为内网探测器；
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