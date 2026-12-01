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
 * 只在起始页上工作：本机回环 + 私有网段。
 * matches 已把注入范围限制在本机；这里再校验一次，
 * 避免以后有人改成宽松 matches 时脚本跑到无关网站上。
 */
function isStartpageHost() {
  const host = window.location.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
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

if (isStartpageHost()) startBridge();