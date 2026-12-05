/**
 * 起始页书签桥接 —— 设置页脚本
 *
 * 设置页（options.html）取代过去只在加载那零点几秒里闪现的「切换地址」按钮：
 * 地址随时可改，改完立刻探测，探测结果直接显示在这里。
 *
 * 存储键（与 newtab.js 共用）：
 *   startpageAddr       —— 用户指定的主地址；空表示完全自动探测
 *   startpageCandidates —— 自定义候选地址数组；空表示使用内置默认
 */
'use strict';

const STORE_ADDR = 'startpageAddr';
const STORE_CANDIDATES = 'startpageCandidates';
/** newtab.js 在真正加载成功时写入的地址，作为「填入当前地址」的来源 */
const STORE_LAST_GOOD = 'startpageLastGood';

/** 内置默认候选：局域网小主机优先，其次本机回环（真实地址不入公开仓库，装好后在设置页填）。 */
const DEFAULT_CANDIDATES = [
  'http://startpage.local:8090/',
  'http://127.0.0.1:8090/',
  'http://localhost:8090/'
];

const PROBE_TIMEOUT = 2500;

const addrInput = document.getElementById('addr');
const candidatesInput = document.getElementById('candidates');
const statusEl = document.getElementById('status');
const bridgeEl = document.getElementById('bridge');

/** 规范化地址：补协议、补末尾斜杠；非 http(s) 返回空串。 */
function normalizeAddr(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  // 已经带协议（任意 scheme）时原样交给 URL 解析，交给下面统一拒绝：
  // 否则 ftp://x 会被当成「无协议」补成 http://ftp//x/，静默指向一个不存在的站点。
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

/** 把 textarea 的每行规范化；空行与重复项都丢掉。 */
function parseCandidates(text) {
  const seen = new Set();
  const out = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    const addr = normalizeAddr(line);
    if (!addr || seen.has(addr)) return;
    seen.add(addr);
    out.push(addr);
  });
  return out;
}

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = 'status' + (kind ? ' is-' + kind : '');
}

/** 探活：no-cors 只判断网络层是否可达。 */
function probeAddr(addr) {
  return new Promise(function (resolve) {
    let settled = false;
    let timer = 0;
    let controller = null;

    function settle(ok) {
      if (settled) return;
      settled = true;
      if (timer) window.clearTimeout(timer);
      resolve(ok);
    }

    try {
      controller = new AbortController();
    } catch (err) {
      controller = null;
    }

    timer = window.setTimeout(function () {
      if (controller) {
        try { controller.abort(); } catch (err) { /* 已中断 */ }
      }
      settle(false);
    }, PROBE_TIMEOUT);

    const options = {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      redirect: 'follow',
      credentials: 'omit'
    };
    if (controller) options.signal = controller.signal;

    fetch(addr, options).then(function () { settle(true); })
      .catch(function () { settle(false); });
  });
}

/** 读取当前存储，回填表单。 */
function loadSettings() {
  return new Promise(function (resolve) {
    try {
      chrome.storage.local.get([STORE_ADDR, STORE_CANDIDATES], function (items) {
        const stored = items || {};
        addrInput.value = normalizeAddr(stored[STORE_ADDR]) || '';
        const list = Array.isArray(stored[STORE_CANDIDATES]) ? stored[STORE_CANDIDATES] : [];
        candidatesInput.value = list.length ? list.map(normalizeAddr).filter(Boolean).join('\n') : '';
        resolve(stored);
      });
    } catch (err) {
      setStatus('无法读取扩展存储：' + (err && err.message ? err.message : '未知错误'), 'error');
      resolve({});
    }
  });
}

/** 探测顺序：主地址（若填写）→ 自定义候选 → 内置默认。 */
function orderFor(stored) {
  const main = normalizeAddr(addrInput.value);
  const custom = parseCandidates(candidatesInput.value);
  const saved = Array.isArray(stored && stored[STORE_CANDIDATES]) ? stored[STORE_CANDIDATES].map(normalizeAddr).filter(Boolean) : [];
  const rest = custom.length ? custom : (saved.length ? saved : DEFAULT_CANDIDATES);
  const list = [];
  [main].concat(rest).forEach(function (addr) {
    if (addr && list.indexOf(addr) < 0) list.push(addr);
  });
  return list;
}

/** 保存：主地址空串也要写（表示「回到自动探测」）。 */
function saveSettings() {
  const main = normalizeAddr(addrInput.value);
  const rawAddr = String(addrInput.value || '').trim();
  if (rawAddr && !main) {
    setStatus('主地址不是合法的 http(s) 地址，未保存：' + rawAddr, 'error');
    addrInput.focus();
    return Promise.resolve(false);
  }
  const candidates = parseCandidates(candidatesInput.value);
  return new Promise(function (resolve) {
    try {
      chrome.storage.local.set({ [STORE_ADDR]: main, [STORE_CANDIDATES]: candidates }, function () {
        if (chrome.runtime.lastError) {
          setStatus('保存失败：' + chrome.runtime.lastError.message, 'error');
          resolve(false);
          return;
        }
        addrInput.value = main;
        candidatesInput.value = candidates.join('\n');
        setStatus(main
          ? '已保存。之后新标签页固定打开 ' + main
          : '已保存。主地址留空，新标签页按候选列表自动探测。', 'ok');
        resolve(true);
      });
    } catch (err) {
      setStatus('保存失败：' + (err && err.message ? err.message : '未知错误'), 'error');
      resolve(false);
    }
  });
}

/* ------------------------------- 事件 ------------------------------- */

document.getElementById('btnFillCurrent').addEventListener('click', function () {
  try {
    chrome.storage.local.get(STORE_LAST_GOOD, function (items) {
      void chrome.runtime.lastError;
      const addr = normalizeAddr(items && items[STORE_LAST_GOOD]);
      if (!addr) {
        setStatus('还没有「成功打开过」的地址记录。开一次新标签页让起始页加载成功后，这里就有值了；也可以直接手填。', 'error');
        return;
      }
      addrInput.value = addr;
      setStatus('已填入最近一次成功打开的地址：' + addr, 'ok');
    });
  } catch (err) {
    setStatus('读取失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  }
});

document.getElementById('btnResetCandidates').addEventListener('click', function () {
  candidatesInput.value = '';
  setStatus('候选地址已清空，保存后使用内置默认顺序。', 'ok');
});

document.getElementById('btnProbe').addEventListener('click', async function () {
  const stored = await loadSettings();
  const list = orderFor(stored);
  if (!list.length) {
    setStatus('没有可探测的地址，请先填写主地址或候选列表。', 'error');
    return;
  }
  setStatus('正在探测 ' + list.length + ' 个地址…');
  for (let i = 0; i < list.length; i += 1) {
    const addr = list[i];
    setStatus('正在探测（' + (i + 1) + '/' + list.length + '）：' + addr);
    if (await probeAddr(addr)) {
      // 按钮叫「探测并打开」，就真的打开：否则用户点完只看到一行「可用」，
      // 还得自己想下一个动作是什么。顺手记住这个地址供「填入当前地址」使用。
      try {
        chrome.storage.local.set({ [STORE_LAST_GOOD]: addr });
      } catch (err) { /* 存储不可用不影响打开 */ }
      setStatus('可用：' + addr + '\n已在新标签页打开。', 'ok');
      try {
        chrome.tabs.create({ url: addr }, function () { void chrome.runtime.lastError; });
      } catch (err) {
        window.open(addr, '_blank');
      }
      return;
    }
  }
  setStatus('全部地址都没有响应：\n' + list.join('\n') + '\n请确认起始页服务（默认 8090 端口）正在运行。', 'error');
});

document.getElementById('btnOpenNewtab').addEventListener('click', function () {
  try {
    // 不传 url：Chrome 会打开真正的「新标签页」，正好被本扩展的 newtab 覆写接管
    chrome.tabs.create({}, function () {
      void chrome.runtime.lastError;
    });
  } catch (err) {
    setStatus('打开新标签页失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  }
});

document.getElementById('btnSave').addEventListener('click', function () {
  saveSettings();
});

document.getElementById('btnCancel').addEventListener('click', async function () {
  const stored = await loadSettings();
  void stored;
  setStatus('已还原为上次保存的设置。');
});

addrInput.addEventListener('keydown', function (event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  saveSettings();
});

/* --------------------------- 书签桥接状态 --------------------------- */

/** 向后台要一次书签树，顺便验证 manifest 权限与后台是否正常。 */
function refreshBridgeStatus() {
  try {
    chrome.runtime.sendMessage({ type: 'GET_BOOKMARK_TREE' }, function (payload) {
      if (chrome.runtime.lastError) {
        bridgeEl.textContent = '后台未响应：' + chrome.runtime.lastError.message;
        bridgeEl.className = 'status is-error';
        return;
      }
      const stats = payload && payload.stats;
      if (!payload || !Array.isArray(payload.tree)) {
        bridgeEl.textContent = '还没读到书签树。确认扩展已获得「读取书签」权限。';
        bridgeEl.className = 'status is-error';
        return;
      }
      const folders = stats ? stats.folders : 0;
      const links = stats ? stats.links : 0;
      const when = payload.updatedAt ? new Date(payload.updatedAt).toLocaleString() : '刚刚';
      bridgeEl.textContent = '桥接正常：' + folders + ' 个文件夹 / ' + links + ' 条书签（' + when + '）';
      bridgeEl.className = 'status is-ok';
    });
  } catch (err) {
    bridgeEl.textContent = '扩展上下文失效：' + (err && err.message ? err.message : '未知错误');
    bridgeEl.className = 'status is-error';
  }
}

loadSettings().then(function () {
  refreshBridgeStatus();
  setStatus('设置已载入。改完点「保存设置」，或直接「探测并打开起始页」先试一次。');
});