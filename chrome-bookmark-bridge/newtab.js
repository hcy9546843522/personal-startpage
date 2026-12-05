/**
 * 起始页书签桥接 —— 新标签页宿主脚本
 *
 * 职责：
 *   1. 决定 iframe 要嵌入哪个起始页地址（优先用用户指定/上次成功的地址，其次自动探测）；
 *   2. 加载完成后淡出遮罩，让首屏画面尽快可见；
 *   3. 地址不可达时给出「重试 / 打开设置」，地址一律在扩展设置页里改。
 *
 * 之所以用 iframe 而不是重定向：扩展直接接管 chrome://newtab，
 * 起始页在本页渲染，地址栏不会出现一次「跳到 http://…:8090」的二次跳动。
 *
 * v1.1.1：原先「切换地址」挂在加载遮罩上，页面加载只要零点几秒，按钮根本来不及点。
 * 地址设置整体迁到 options.html（扩展设置页），这里只留一个常驻入口。
 */
'use strict';

/** 存储键：用户指定的起始页主地址（空串表示完全自动探测） */
const STORE_ADDR = 'startpageAddr';
/** 存储键：自定义候选地址数组（空数组表示使用内置默认） */
const STORE_CANDIDATES = 'startpageCandidates';
/** 存储键：最近一次真正嵌入成功的地址，供设置页「填入当前地址」用 */
const STORE_LAST_GOOD = 'startpageLastGood';
/** 单地址探测超时：局域网内 1.5s 没响应就当不可用 */
const PROBE_TIMEOUT = 1500;
/** iframe 整体加载超时：超时后自动降级到下一个候选地址 */
const LOAD_TIMEOUT = 6000;

/** 内置默认探测顺序：先局域网小主机，再本机回环。
 *  仓库是公开的，真实内网地址不入库 —— 改成占位主机名，装好后在扩展设置页填自己的地址即可。 */
const DEFAULT_CANDIDATES = [
  'http://startpage.local:8090/',
  'http://127.0.0.1:8090/',
  'http://localhost:8090/'
];

const frame = document.getElementById('frame');
const veil = document.getElementById('veil');
const veilSpin = document.getElementById('veilSpin');
const veilTitle = document.getElementById('veilTitle');
const veilDetail = document.getElementById('veilDetail');
const veilActions = document.getElementById('veilActions');

/** 当前生效的候选列表（启动时从 storage 载入，失败则用内置默认） */
let candidates = DEFAULT_CANDIDATES.slice();
/** 当前 iframe 正在加载的地址 */
let currentAddr = '';
/** 本轮加载是否已经成功 */
let loaded = false;
/** 加载超时定时器 */
let loadTimer = 0;
/** 本轮已经失败的地址，避免反复重试同一个 */
let failedAddrs = [];
/** 用户手动指定过的地址（设置页保存的），优先于一切自动探测结果 */
let manualAddr = '';

/** 规范化用户输入的地址：补协议、补末尾斜杠；非 http(s) 一律视为空。 */
function normalizeAddr(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  // 已带协议时不要重复补 http://：ftp://x 补完会变成 http://ftp//x/，
  // 变成一个看似合法的错误地址，反而绕过了下面的协议校验。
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

/** 单个地址探活：no-cors 只关心网络层是否可达，不读响应内容。 */
function probeAddr(addr) {
  return new Promise(function (resolve) {
    let controller = null;
    let timer = 0;
    let settled = false;

    function settle(ok) {
      if (settled) return;
      settled = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      resolve(ok);
    }

    try {
      controller = new AbortController();
    } catch (err) {
      controller = null;
    }

    timer = window.setTimeout(function () {
      timer = 0;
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

    fetch(addr, options).then(function () {
      settle(true);
    }).catch(function () {
      settle(false);
    });
  });
}

/**
 * 按候选顺序串行探测，返回第一个可用的地址；全部失败返回空串。
 *
 * 为什么不用并行 Promise.all：并行是「谁先响应谁赢」，本机回环 2ms、
 * 局域网 20ms，并行竞速里局域网永远输给本机，候选顺序形同虚设。
 * 串行则严格尊重顺序，内网小主机永远优先于本机调试实例。
 */
async function detectAddr(list) {
  const targets = Array.isArray(list) && list.length ? list : candidates;
  for (let i = 0; i < targets.length; i += 1) {
    if (await probeAddr(targets[i])) return targets[i];
  }
  return '';
}

/**
 * 回环地址判定：127.0.0.1 / localhost / ::1 都是「本机」，不是真正的小主机。
 */
function isLoopbackAddr(addr) {
  const target = normalizeAddr(addr);
  if (!target) return false;
  const host = new URL(target).hostname;
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

/**
 * 地址是否属于「首选」：非回环地址一律算首选（内网小主机或用户自定义），
 * 回环地址只有在用户手动指定过时才算首选。
 */
function isPreferredAddr(addr) {
  const target = normalizeAddr(addr);
  if (!target) return false;
  if (!isLoopbackAddr(target)) return true;
  const manual = manualAddr ? normalizeAddr(manualAddr) : '';
  return Boolean(manual) && manual === target;
}

/**
 * 记住可用地址，但**只写 lastGood，绝不写主地址**。
 *
 * v1.1.1：过去这里写的是 startpageAddr，等于每次自动探测成功就把结果钉成「用户指定」，
 * 设置页里的「主地址留空 = 自动探测」第一次运行就失效了，内网小主机换 IP 后也再也探不到新地址。
 * 现在 startpageAddr 只由设置页写入；这里的值只服务于设置页的「填入当前地址」。
 */
function rememberAddr(addr) {
  try {
    chrome.storage.local.set({ [STORE_LAST_GOOD]: addr });
  } catch (err) {
    // 存储不可用（极少见）时退化为每次探测，功能不受影响
  }
}

function clearLoadTimer() {
  if (loadTimer) {
    window.clearTimeout(loadTimer);
    loadTimer = 0;
  }
}

/** 遮罩进入「连接中」状态：转圈 + 提示文字 + 隐藏操作按钮。 */
function spinVeil(title, detail) {
  veil.hidden = false;
  veil.classList.remove('is-fading');
  veilSpin.hidden = false;
  veilTitle.textContent = title;
  veilDetail.textContent = detail || '';
  veilActions.hidden = true;
}

/** 全部候选都失败：停在错误态，让用户重试或去设置页换地址。 */
function showError(addr) {
  clearLoadTimer();
  veil.hidden = false;
  veil.classList.remove('is-fading');
  veilSpin.hidden = true;
  veilTitle.textContent = '起始页没有响应';
  veilDetail.textContent = '打不开 ' + (addr || '起始页') + '，请确认 8090 服务在运行；地址可点下方「打开设置」修改。';
  veilActions.hidden = false;
}

/** 真正把地址交给 iframe，并挂上超时降级。 */
function openAddr(addr) {
  const target = normalizeAddr(addr);
  if (!target) {
    showError(addr);
    return;
  }

  currentAddr = target;
  loaded = false;
  clearLoadTimer();
  spinVeil('正在连接起始页…', target);

  loadTimer = window.setTimeout(function () {
    loadTimer = 0;
    if (loaded) return;
    // 当前地址超时：先标记失败，再静默试下一个候选
    if (failedAddrs.indexOf(currentAddr) < 0) failedAddrs.push(currentAddr);

    // 首选地址（内网小主机 / 用户手动指定）超时不自动降级：
    // 降级到本机回环会把 startpageAddr 永久写成 127.0.0.1，
    // 之后每次开新标签页都读到本机那份没同步的配置（源、布局全错位）。
    // 宁可停在错误态让用户决定，也不静默切到本机。
    if (isPreferredAddr(currentAddr)) {
      showError(currentAddr);
      return;
    }

    const rest = candidates.filter(function (url) { return failedAddrs.indexOf(url) < 0; });
    if (!rest.length) {
      showError(currentAddr);
      return;
    }
    spinVeil('正在尝试备用地址…', rest[0]);
    detectAddr(rest).then(function (found) {
      if (found) {
        // 只记「非本机」结果；本机地址不写进记忆，避免粘住
        if (!isLoopbackAddr(found)) rememberAddr(found);
        openAddr(found);
        return;
      }
      rest.forEach(function (url) {
        if (failedAddrs.indexOf(url) < 0) failedAddrs.push(url);
      });
      showError(currentAddr);
    });
  }, LOAD_TIMEOUT);

  frame.src = target;
}

/** iframe 加载完成：立刻淡出遮罩，把画面交给起始页自己。 */
frame.addEventListener('load', function () {
  if (!frame.src) return;
  loaded = true;
  clearLoadTimer();
  veil.classList.add('is-fading');
  // 记下「真的能打开」的地址，设置页据此提供「填入当前地址」
  if (currentAddr) {
    try {
      chrome.storage.local.set({ [STORE_LAST_GOOD]: currentAddr });
    } catch (err) {
      /* 存储不可用时忽略，只是少一个便利按钮 */
    }
  }
});

document.getElementById('btnRetry').addEventListener('click', function () {
  failedAddrs = [];
  spinVeil('正在重新连接…', currentAddr);
  detectAddr(startOrder()).then(function (found) {
    const target = found || currentAddr || candidates[0];
    if (found && !isLoopbackAddr(found)) rememberAddr(found);
    openAddr(target);
  });
});

/** 打开扩展的设置页：这是改地址的唯一正式入口。 */
document.getElementById('btnOptions').addEventListener('click', function () {
  try {
    chrome.runtime.openOptionsPage();
  } catch (err) {
    window.open(chrome.runtime.getURL('options.html'), '_blank');
  }
});

/** 探测顺序：手动指定的主地址排在最前，其余按候选列表。 */
function startOrder() {
  const list = [];
  const manual = manualAddr ? normalizeAddr(manualAddr) : '';
  if (manual) list.push(manual);
  candidates.forEach(function (addr) {
    if (list.indexOf(addr) < 0) list.push(addr);
  });
  return list;
}

/** 启动：读一次设置（主地址 + 候选列表），然后立刻打开或探测。 */
function boot() {
  let settled = false;

  function start(stored) {
    if (settled) return;
    settled = true;
    const items = stored || {};
    manualAddr = normalizeAddr(items[STORE_ADDR]);
    const saved = Array.isArray(items[STORE_CANDIDATES])
      ? items[STORE_CANDIDATES].map(normalizeAddr).filter(Boolean)
      : [];
    candidates = saved.length ? saved : DEFAULT_CANDIDATES.slice();

    // 用户手动指定了非回环地址：直接用，不必探测（省掉一整轮超时）
    if (manualAddr && !isLoopbackAddr(manualAddr)) {
      openAddr(manualAddr);
      return;
    }

    // 记忆里是回环地址（历史降级留下的 127.0.0.1）时不直接采用：
    // 那多半是本机调试实例，配置与线上不同步。改为按顺序重新探测，
    // 小主机可达就用小主机，不可达才退回记忆值。
    spinVeil('正在探测起始页…', candidates[0]);
    detectAddr(candidates).then(function (found) {
      const target = found || manualAddr || candidates[0];
      if (found && !isLoopbackAddr(found)) rememberAddr(found);
      openAddr(target);
    });
  }

  try {
    chrome.storage.local.get([STORE_ADDR, STORE_CANDIDATES], function (items) {
      void chrome.runtime.lastError;
      start(items);
    });
  } catch (err) {
    // chrome.storage 不可用（例如脚本被当成普通网页打开）时直接走探测
    start(null);
  }
}

boot();