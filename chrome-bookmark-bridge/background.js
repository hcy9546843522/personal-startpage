/**
 * 起始页书签桥接 —— 后台 Service Worker（Manifest V3）
 *
 * 职责：
 *   1. 监听 chrome.bookmarks 的所有变动事件，变动后重新读取完整书签树；
 *   2. 把新树广播给所有已打开的起始页标签，由 content.js 转交给页面；
 *   3. 响应 content.js 的 GET_BOOKMARK_TREE 请求（页面首次打开时拉一次）。
 *
 * 说明：MV3 的 service worker 会被浏览器随时休眠，所以这里不缓存状态，
 * 每次事件都直接读 chrome.bookmarks.getTree()，保证不会因为内存丢失而不同步。
 */
'use strict';

const SYNC_TYPE = 'CHROME_BOOKMARKS_SYNC';

/**
 * Chrome 原始书签节点 → 精简树。
 * 只保留前端真正需要的字段（id / title / url / children），
 * 顺带把 dateAdded 一并带上，便于页面展示排序。
 */
function simplifyNode(node) {
  if (!node || typeof node !== 'object') return null;

  // 根节点（id "0"）本身没有意义，直接摊平它的 children
  const isRoot = node.id === '0';

  if (node.url) {
    return {
      id: String(node.id),
      title: String(node.title || node.url).trim(),
      url: String(node.url),
      dateAdded: typeof node.dateAdded === 'number' ? node.dateAdded : undefined
    };
  }

  const children = Array.isArray(node.children)
    ? node.children.map(simplifyNode).filter(Boolean)
    : [];

  if (isRoot) return { id: '0', title: 'root', children };
  return {
    id: String(node.id),
    title: String(node.title || '未命名文件夹').trim(),
    children
  };
}

/** 统计文件夹与链接数量，页面状态栏直接用。 */
function countNodes(tree) {
  const stats = { folders: 0, links: 0 };
  (function walk(list) {
    list.forEach(function (node) {
      if (!node) return;
      if (node.url) {
        stats.links += 1;
        return;
      }
      stats.folders += 1;
      if (Array.isArray(node.children)) walk(node.children);
    });
  })(tree);
  return stats;
}

/** 读取完整书签树，返回 { tree, stats, updatedAt }；失败时返回 null。 */
function readTree() {
  return new Promise(function (resolve) {
    try {
      chrome.bookmarks.getTree(function (nodes) {
        if (chrome.runtime.lastError) {
          console.warn('[书签桥接] 读取书签失败：', chrome.runtime.lastError.message);
          resolve(null);
          return;
        }
        const simplified = (nodes || []).map(simplifyNode).filter(Boolean);
        // getTree 返回一个「根」节点数组，取它的 children 作为真正的书签栏 + 其他书签
        const tree = simplified.length && simplified[0].children
          ? simplified[0].children
          : simplified;
        resolve({
          tree: tree,
          stats: countNodes(tree),
          updatedAt: new Date().toISOString()
        });
      });
    } catch (err) {
      console.warn('[书签桥接] 读取书签异常：', err && err.message);
      resolve(null);
    }
  });
}

/** 把最新书签树广播给所有起始页标签。 */
async function broadcastTree() {
  const payload = await readTree();
  if (!payload) return;

  chrome.tabs.query({}, function (tabs) {
    (tabs || []).forEach(function (tab) {
      if (!tab.id) return;
      chrome.tabs.sendMessage(
        tab.id,
        {
          type: SYNC_TYPE,
          tree: payload.tree,
          stats: payload.stats,
          updatedAt: payload.updatedAt
        },
        // 没有注入 content script 的标签会报「Receiving end does not exist」，属正常情况
        function () { void chrome.runtime.lastError; }
      );
    });
  });
}

/** 变动事件统一走这里，加 300ms 防抖，避免批量导入时反复读取整棵树。 */
let debounceTimer = null;
function scheduleBroadcast() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(function () {
    debounceTimer = null;
    broadcastTree();
  }, 300);
}

const EVENTS = [
  'onCreated',
  'onRemoved',
  'onChanged',
  'onMoved',
  'onChildrenReordered',
  'onImportEnded'
];

EVENTS.forEach(function (name) {
  const event = chrome.bookmarks && chrome.bookmarks[name];
  if (!event || typeof event.addListener !== 'function') return;
  event.addListener(function () { scheduleBroadcast(); });
});

// content.js 首次加载时主动索取一次完整树
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || message.type !== 'GET_BOOKMARK_TREE') return undefined;
  readTree().then(function (payload) {
    sendResponse(payload || { tree: [], stats: { folders: 0, links: 0 } });
  });
  // 异步 sendResponse 必须 return true 保持消息通道
  return true;
});

// service worker 启动（含浏览器重启后首次唤醒）时推一次，保证页面数据是最新的
chrome.runtime.onStartup.addListener(function () { scheduleBroadcast(); });
chrome.runtime.onInstalled.addListener(function () { scheduleBroadcast(); });