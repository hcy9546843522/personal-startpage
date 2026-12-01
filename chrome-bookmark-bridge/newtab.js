/**
 * 起始页书签桥接 —— 新标签页宿主脚本
 *
 * 职责：
 *   1. 决定 iframe 要嵌入哪个起始页地址（优先用上次成功的地址，其次自动探测）；
 *   2. 加载完成后淡出遮罩，让首屏画面尽快可见；
 *   3. 地址不可达时给出「重试 / 切换地址」，并把可用地址记到 chrome.storage.local。
 *
 * 之所以用 iframe 而不是重定向：扩展直接接管 chrome://newtab，
 * 起始页在本页渲染，地址栏不会出现一次「跳到 http://…:8090」的二次跳动。
 */
'use strict';

/** 存储键：上次成功打开的起始页地址 */
const STORE_KEY = 'startpageAddr';
/** 单地址探测超时：局域网内 1.5s 没响应就当不可用 */
const PROBE_TIMEOUT = 1500;
/** iframe 整体加载超时：超时后自动降级到下一个候选地址 */
const LOAD_TIMEOUT = 6000;

/** 探测顺序：先内网小主机，再本机回环 */
const CANDIDATES = [
  'http://192.168.10.50:8090/',
  'http://127.0.0.1:8090/',
  'http://localhost:8090/'
];

const frame = document.getElementById('frame');
const veil = document.getElementById('veil');
const veilSpin = document.getElementById('veilSpin');
const veilTitle = document.getElementById('veilTitle');
const veilDetail = document.getElementById('veilDetail');
const veilActions = document.getElementById('veilActions');
const panel = document.getElementById('panel');
const addrInput = document.getElementById('addrInput');

/** 当前 iframe 正在加载的地址 */
let currentAddr = '';
/** 本轮加载是否已经成功 */
let loaded = false;
/** 加载超时定时器 */
let loadTimer = 0;
/** 本轮已经失败的地址，避免反复重试同一个 */
let failedAddrs = [];

/** 规范化用户输入的地址：补协议、补末尾斜杠；非 http(s) 一律视为空。 */
function normalizeAddr(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  const withScheme = /^https?:\/\//i.test(text) ? text : 'http://' + text;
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

/** 并行探测候选地址，返回最快可用的那个；全部失败返回空串。 */
async function detectAddr(list) {
  const targets = Array.isArray(list) && list.length ? list : CANDIDATES;
  const results = await Promise.all(targets.map(probeAddr));
  const index = results.indexOf(true);
  return index >= 0 ? targets[index] : '';
}

/** 记住可用地址，下次打开新标签页直接用，省掉探测时间。 */
function rememberAddr(addr) {
  try {
    chrome.storage.local.set({ [STORE_KEY]: addr });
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

/** 全部候选都失败：停在错误态，让用户重试或换地址。 */
function showError(addr) {
  clearLoadTimer();
  veil.hidden = false;
  veil.classList.remove('is-fading');
  veilSpin.hidden = true;
  veilTitle.textContent = '起始页没有响应';
  veilDetail.textContent = '打不开 ' + (addr || '起始页') + '，请确认 8090 服务在运行。';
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
    const rest = CANDIDATES.filter(function (url) { return failedAddrs.indexOf(url) < 0; });
    if (!rest.length) {
      showError(currentAddr);
      return;
    }
    spinVeil('正在尝试备用地址…', rest[0]);
    detectAddr(rest).then(function (found) {
      if (found) {
        rememberAddr(found);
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
});

/** 面板显隐 */
function openPanel() {
  addrInput.value = currentAddr || '';
  panel.hidden = false;
  window.setTimeout(function () {
    addrInput.focus();
    addrInput.select();
  }, 0);
}

function closePanel() {
  panel.hidden = true;
}

document.getElementById('btnRetry').addEventListener('click', function () {
  failedAddrs = [];
  spinVeil('正在重新连接…', currentAddr);
  detectAddr(CANDIDATES).then(function (found) {
    const target = found || currentAddr || CANDIDATES[0];
    if (found) rememberAddr(found);
    openAddr(target);
  });
});

document.getElementById('btnChange').addEventListener('click', openPanel);
document.getElementById('btnCancel').addEventListener('click', closePanel);

document.getElementById('btnSave').addEventListener('click', function () {
  const target = normalizeAddr(addrInput.value);
  if (!target) {
    addrInput.focus();
    return;
  }
  closePanel();
  failedAddrs = [];
  rememberAddr(target);
  openAddr(target);
});

addrInput.addEventListener('keydown', function (event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    document.getElementById('btnSave').click();
  }
});

document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && !panel.hidden) closePanel();
});

/** 启动：有上次成功地址就直接打开（这一步不需要任何等待），否则探测。 */
function boot() {
  let stored = '';
  try {
    chrome.storage.local.get(STORE_KEY, function (items) {
      stored = normalizeAddr(items && items[STORE_KEY]);
      if (stored) {
        openAddr(stored);
        return;
      }
      // 首次安装：并行嗅探一遍，边探测边等待
      spinVeil('正在探测起始页…', CANDIDATES[0]);
      detectAddr(CANDIDATES).then(function (found) {
        const target = found || CANDIDATES[0];
        if (found) rememberAddr(found);
        openAddr(target);
      });
    });
  } catch (err) {
    // chrome.storage 不可用（例如脚本被当成普通网页打开）时直接走探测
    spinVeil('正在探测起始页…', CANDIDATES[0]);
    detectAddr(CANDIDATES).then(function (found) {
      openAddr(found || CANDIDATES[0]);
    });
  }
}

boot();