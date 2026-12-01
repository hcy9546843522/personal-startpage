# 起始页书签桥接（chrome-bookmark-bridge）

把 Chrome **原生书签**实时同步到自托管起始页。装好之后：

- Chrome 里增删改书签 → 已打开的起始页浮层**立即刷新**；
- 起始页把书签树 `POST /api/bookmarks` 缓存到后端 `data/bookmarks.json`，
  所以**手机、内网其它设备**打开同一台服务器的起始页，也能看到最新同步的书签。

零外部依赖，只用 Chrome 扩展 API + 页面自带的 `postMessage` 通道。

## 三步加载本地扩展

1. 打开 Chrome，地址栏输入 `chrome://extensions`，右上角打开「**开发者模式**」。
2. 点左上角「**加载已解压的扩展程序**」，选中本项目里的 `chrome-bookmark-bridge/` 文件夹。
3. 打开起始页（默认 `http://127.0.0.1:8090/`），
   点页面顶部「**书签**」按钮 —— 右侧状态栏显示「N 条 · M 夹」即同步成功。

> 若扩展已装但页面没数据：刷新一次起始页（内容脚本在 `document_idle` 注入），
> 或点浮层里「重新读取」。仍然为空时检查扩展是否被禁用、以及起始页地址是否在
> `manifest.json` 的 `matches` 里（默认只覆盖 `localhost / 127.0.0.1`）。

### 用内网 IP 访问起始页

Chrome 的 `matches` **不支持** `192.168.*` 这种部分通配，必须写精确主机名。
想用 `http://192.168.1.5:8090/` 打开也要同步书签，就把下面这行加进
`content_scripts.matches`（换成你自己的 IP），然后到 `chrome://extensions` 点扩展的「刷新」：

```json
"http://192.168.1.5/*"
```

不加也能用：手机上打开起始页读的是后端 `data/bookmarks.json` 缓存，
只是**这台电脑**用该 IP 打开页面时不会自动推送新书签。

## 工作原理

```
chrome.bookmarks 事件
        │  (onCreated / onChanged / onMoved / onRemoved / onImportEnded …)
        ▼
background.js  ── chrome.bookmarks.getTree() → 精简树 ──┐
        │  chrome.tabs.sendMessage                        │
        ▼                                                 │
content.js  ── window.postMessage({                       │
                  type: 'CHROME_BOOKMARKS_SYNC',          │
                  tree, stats, updatedAt                  │
              })                                          │
        ▼                                                 │
起始页 static/index.html                                  │
   ├─ 渲染「浏览器书签」浮层（搜索 + 文件夹树）  ◀──────────┘
   └─ POST /api/bookmarks  →  data/bookmarks.json（供其它设备读取）
```

- `background.js`：MV3 service worker。六类书签事件统一 300ms 防抖后重读整棵树，
  再广播给所有标签；不缓存状态，所以被浏览器休眠也不影响正确性。
- `content.js`：注入到起始页，首次加载主动索取一次树，之后转发 background 的推送。
- 页面侧校验 `event.source === window` 且 `type === 'CHROME_BOOKMARKS_SYNC'` 才接收，
  其它窗口/第三方脚本的消息一律丢弃。

## 文件清单

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | MV3 声明：`bookmarks` 权限 + service worker + 内容脚本匹配规则 |
| `background.js` | 监听书签变动、读取完整树、广播给所有标签、响应首次拉取 |
| `content.js` | 页面与扩展之间的 `postMessage` 桥 |
| `README.md` | 本文件 |

## 权限说明

- `bookmarks`：读取书签树（唯一必需权限）。
- 内容脚本限定在起始页地址段内运行，不会注入到其它网站。
- 扩展只**读取**书签，从不修改、删除你的书签。

## 常见问题

**书签太多会不会很慢？**
单次同步通常几十毫秒；后端对树做深度（16 层）与节点数（8000）双重上限保护，
超限部分会截断而不是报错。

**换了起始页端口怎么办？**
不用改。Chrome 的 match pattern 主机部分不含端口，`http://127.0.0.1/*` 对
`8090 / 8091 / 9000` 任意端口都生效。只有换**主机名/IP**时才需要改 `matches`。

**能同步到手机吗？**
手机不装扩展也能看：它读的是后端 `data/bookmarks.json` 缓存，
前提是**至少有一台装扩展的电脑**打开过起始页把数据推上去。