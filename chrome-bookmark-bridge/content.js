/**
 * 起始页书签桥接 —— 内容脚本
 *
 * 职责：
 *   1. 页面加载后向 background 索取一次完整书签树，用 postMessage 推给页面；
 *   2. background 发现书签变动时主动推消息过来，这里再转交给页面。
 *
 * 页面侧监听 window.postMessage({ type: 'CHROME_BOOKMARKS_SYNC', tree })，
 * 收到后渲染浮层并 POST /api/bookmarks 缓存到后端。
 */
'use strict';

const SYNC_TYPE = 'CHROME_BOOKMARKS_SYNC';
const PING_TYPE = 'CHROME_BOOKMARKS_PING';

/**
 * 是否是「值得注入」的主机：本机回环 + 私有网段。
 *
 * v1.1.1：manifest 的 matches 已放宽到全部 http(s) 页面（否则用户把起始页
 * 改到别的内网 IP / 域名后，content script 根本不会被注入，书签桥接直接失效）。
 * 这里先用最便宜的一次判定挡掉公网站点，绝大多数页面连 storage 都不用读。
 */
function isPrivateHost() {
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  // IPv6 私有/链路本地地址
  if (/^\[?(fe80|fc|fd)[0-9a-f:]*\]?$/i.test(host)) return true;
  return false;
}

/** normalize 与设置页/newtab 保持一致：补协议、补末尾斜杠。 */
function normalizeAddr(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  // 已带协议时不再补 http://，否则 ftp://x 会变成 http://ftp//x/ 而通过校验
  const hasScheme = /^[a-z][a-z0-9+.\-]*:\/\//i.test(text);
  const withScheme = hasScheme ? text : 'http://' + text;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.pathname || url.pathname === '') url.pathname = '/';
    return url.href;
  } catch (err) {
    return '';
  }
}

/**
 * 当前页面是否就是用户配置的起始页地址（任意域名都算）。
 * 用户在设置页把地址改成 https://start.example.com/ 后，这里的判定跟着走。
 */
function matchesConfiguredAddr(items) {
  const here = new URL(window.location.href);
  const list = [];
  const main = normalizeAddr(items && items.startpageAddr);
  if (main) list.push(main);
  const saved = Array.isArray(items && items.startpageCandidates) ? items.startpageCandidates : [];
  saved.forEach(function (entry) {
    const addr = normalizeAddr(entry);
    if (addr) list.push(addr);
  });
  return list.some(function (addr) {
    const target = new URL(addr);
    // 只比 origin（协议 + 主机 + 端口）：起始页的子路径 / hash 不影响注入判定
    return target.origin === here.origin;
  });
}

/** 把书签树推给页面（同源窗口消息，页面用 event.source === window 校验）。 */
function pushTree(payload) {
  if (!payload || !Array.isArray(payload.tree)) return;
  window.postMessage(
    {
      type: SYNC_TYPE,
      tree: payload.tree,
      stats: payload.stats || null,
      updatedAt: payload.updatedAt || new Date().toISOString(),
      source: 'chrome-extension'
    },
    window.location.origin
  );
}

/** 主动向 background 要一次书签树。 */
function requestTree() {
  try {
    chrome.runtime.sendMessage({ type: 'GET_BOOKMARK_TREE' }, function (response) {
      if (chrome.runtime.lastError) {
        // 扩展被重载或禁用时这里会报错，静默忽略即可，页面还有后端缓存兜底
        return;
      }
      pushTree(response);
    });
  } catch (err) {
    // 扩展上下文失效（例如扩展被卸载）时 chrome.runtime 会抛错
  }
}

function startBridge() {
  // background 推送新书签树时转交给页面
  try {
    chrome.runtime.onMessage.addListener(function (message) {
      if (message && message.type === SYNC_TYPE) pushTree(message);
    });
  } catch (err) {
    /* 扩展上下文已失效，忽略 */
  }

  // 页面有时比扩展脚本先就绪，也允许页面主动来要（页面向自己 postMessage 一个 PING）
  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    if (event.data && event.data.type === PING_TYPE) requestTree();
  });

  requestTree();
}

/**
 * 入口：只有确认「当前页面就是起始页」才开始桥接，避免在无关网站上注入行为。
 *
 * v1.1.1 判定顺序：
 *   1. 用户配置里明确列出的地址（主地址 / 候选）→ 命中就启动，任意域名都支持；
 *   2. 没配置过（首次安装）→ 只认本机回环与私有网段，保持出厂行为不变。
 */
function bootIfStartpage() {
  /**
   * 命中条件：
   *   - 当前 origin 出现在设置页配置的主地址 / 候选地址里 → 启动（任意域名都支持）；
   *   - 用户**没有配置任何地址**时，才回落到「本机回环 / 私有网段」的出厂判定。
   *
   * 为什么配置后不再用私有网段兜底：桥接会把完整书签树 postMessage 给当前页面，
   * 用户在路由器后台、NAS 管理页等无关内网页面上时，书签列表不该被推到那些页面。
   * 配置即唯一事实来源，未配置时才用出厂规则。
   */
  function startOrSkip(items) {
    const configured = matchesConfiguredAddr(items);
    const hasConfig = Boolean(normalizeAddr(items && items.startpageAddr))
      || (Array.isArray(items && items.startpageCandidates)
        && items.startpageCandidates.some(function (entry) { return Boolean(normalizeAddr(entry)); }));
    if (configured || (!hasConfig && isPrivateHost())) startBridge();
  }

  try {
    chrome.storage.local.get(['startpageAddr', 'startpageCandidates'], function (items) {
      void chrome.runtime.lastError;
      startOrSkip(items || {});
    });
  } catch (err) {
    // 扩展上下文不可用（脚本被当成普通网页打开 / 扩展已重载）时退回出厂判定
    if (isPrivateHost()) startBridge();
  }
}

bootIfStartpage();