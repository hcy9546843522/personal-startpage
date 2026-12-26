#!/usr/bin/env node
/**
 * personal-startpage —— 自托管个人起始页后端
 *
 * 设计约束：
 *   - 仅使用 Node.js 内置模块，无第三方依赖。
 *   - 静态页面从 ./static 托管，配置持久化到 ./data/config.json。
 *   - POST /api/config 采用「写临时文件 + fsync + 原子重命名」落盘，
 *     避免进程中断或断电造成配置文件损坏。
 *
 * 用法：
 *   node server.js
 *   node server.js --host 127.0.0.1 --port 8090
 *   node server.js --port=9000
 *   HOST=0.0.0.0 PORT=8090 node server.js
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
// v23：宿主机与服务在线探针只读原生 os 指标（不使用任何第三方系统信息库）
const os = require('node:os');

const APP_ROOT = __dirname;
const STATIC_DIR = path.join(APP_ROOT, 'static');
const DATA_DIR = path.join(APP_ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
/** v10：配置历史快照目录（每次写入前落一份，轮转保留最近 MAX_BACKUPS 份） */
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_BACKUPS = 5;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** v10：Chrome 书签树缓存（扩展推送 → 后端落盘 → 未装扩展的设备也能读最新书签） */
const BOOKMARKS_FILE = path.join(DATA_DIR, 'bookmarks.json');
const BOOKMARKS_MAX_NODES = 8000;
const BOOKMARKS_MAX_DEPTH = 16;
/** v21：统一消息收件箱（Bark / ntfy / 通用 Webhook 都往这里塞），滚动保留最近 N 条 */
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const MESSAGES_MAX = 200;
const MESSAGE_BODY_MAX = 4000;
const MESSAGE_TITLE_MAX = 200;
const MESSAGE_TOPIC_MAX = 60;
/** v23：宿主机与服务探针（只读；短时缓存，避免多卡片 / 多标签轮询把主机刷爆） */
const SYSTEM_MONITOR_TTL_MS = 5000;
const SYSTEM_PROBE_TIMEOUT_MS = 3500;
const SYSTEM_PROBE_MAX = 24;

/**
 * 配置版本：
 *   1 = 12 列 × 48px 旧网格
 *   2 = 24 列 × 24px 网格（含 x/y 坐标）
 *   3 = v5 布局（搜索卡收拢到 3 行，消除标题栏隐藏后的空白）
 *   4 = v6 数据模型（quick_links 升级为 items + folder；calendar 增加 days 日程表）
 */
const CONFIG_VERSION = 4;

/** 首次启动时写入的默认配置。 */
const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  global: {
    bilibiliCookie: '',
    bilibiliRefreshSec: 120,
    // v21：消息收件箱鉴权（留空 = 不鉴权，局域网内网使用）
    notifyToken: '',
    // v21：收到消息后异步转发到指定 Bark 地址（留空 = 不转发）
    notifyForwardBarkUrl: '',
    // v22：万能请求允许访问的内网主机白名单（默认空 = 继续拦全部内网 IP）
    trustedLocalHosts: [],
    // v22：万能请求占位符密钥表，下发前端前掩码，保存时回填
    secrets: {},
    // v25：消息收件箱自动过期（小时）。0 = 永不过期，到期消息在读取时隐藏并清理
    messageTtlHours: 0
  },
  settings: {
    pageTitle: '我的起始页',
    theme: 'auto',
    openInNewTab: true,
    // 默认搜索引擎：留空表示使用 searchEngines 的第一项
    defaultEngineId: '',
    // v13：全局内容缩放倍率（与单组件 contentScale 相乘生效）
    contentScale: 1,
    background: {
      mode: 'auto',
      value: '',
      // 随机/自定义壁纸：模糊度 0~30px、暗色遮罩 0~85%、是否按壁纸自动取色
      blur: 6,
      dim: 20,
      wallpaperApi: '',
      tint: true
    },
    searchEngines: [
      { id: 'baidu', name: '百度', shortcut: 'bd', url: 'https://www.baidu.com/s?wd={q}' },
      { id: 'google', name: 'Google', shortcut: 'g', url: 'https://www.google.com/search?q={q}' },
      { id: 'bilibili', name: 'B站', shortcut: 'b', url: 'https://search.bilibili.com/all?keyword={q}' },
      { id: 'github', name: 'GitHub', shortcut: 'gh', url: 'https://github.com/search?q={q}' },
      { id: 'bing', name: '必应', shortcut: 'bing', url: 'https://www.bing.com/search?q={q}' }
    ]
  },
  widgets: [
    {
      id: 'w_search',
      type: 'search',
      title: '搜索',
      // v12：与前端 RECOMMENDED_LAYOUT 保持一致，重置配置时不回落到旧布局
      x: 6,
      y: 1,
      w: 14,
      h: 2,
      colSpan: 2,
      config: { engineId: 'baidu', placeholder: '' }
    },
    {
      id: 'w_calendar',
      type: 'calendar',
      title: '日历与时钟',
      x: 11,
      y: 4,
      w: 7,
      h: 12,
      colSpan: 1,
      config: {}
    },
    {
      id: 'w_quick_links',
      type: 'quick_links',
      title: '快捷导航',
      x: 1,
      y: 4,
      w: 10,
      h: 10,
      colSpan: 1,
      config: {
        items: [
          { id: 'lnk_github', kind: 'link', name: 'GitHub', url: 'https://github.com', icon: '', bgColor: '' },
          { id: 'lnk_wiki', kind: 'link', name: '维基百科', url: 'https://zh.wikipedia.org', icon: '', bgColor: '' },
          { id: 'lnk_hn', kind: 'link', name: 'Hacker News', url: 'https://news.ycombinator.com', icon: '', bgColor: '' },
          { id: 'lnk_bilibili', kind: 'link', name: '哔哩哔哩', url: 'https://www.bilibili.com', icon: '', bgColor: '' },
          { id: 'lnk_sspai', kind: 'link', name: '少数派', url: 'https://sspai.com', icon: '', bgColor: '' },
          { id: 'lnk_zhihu', kind: 'link', name: '知乎', url: 'https://www.zhihu.com', icon: '', bgColor: '' }
        ]
      }
    },
    {
      id: 'w_weather',
      type: 'weather',
      title: '天气',
      x: 1,
      y: 14,
      w: 5,
      h: 10,
      colSpan: 1,
      // 演示城市：Open-Meteo 免 Key，开箱即可出图；改成自己所在城市即可
      config: { city: '北京', refreshSec: 1200 }
    },
    {
      id: 'w_todo',
      type: 'todo_memo',
      title: '待办与便签',
      x: 6,
      y: 14,
      w: 5,
      h: 10,
      colSpan: 1,
      config: { items: [], memo: '' }
    },
    {
      id: 'w_countdown',
      type: 'countdown',
      title: '倒计时',
      x: 11,
      y: 16,
      w: 7,
      h: 4,
      colSpan: 1,
      config: {
        displayMode: 'compact',
        events: [
          { id: 'evt_new_year', name: '元旦', target: '2027-01-01T00:00', direction: 'down' },
          { id: 'evt_spring', name: '春节', target: '2027-02-06T00:00', direction: 'down' }
        ]
      }
    },
    {
      id: 'w_world_clock',
      type: 'world_clock',
      title: '世界时钟',
      x: 11,
      y: 20,
      w: 7,
      h: 4,
      colSpan: 1,
      config: {
        cities: [
          { name: '北京', tz: 'Asia/Shanghai' },
          { name: '东京', tz: 'Asia/Tokyo' },
          { name: '纽约', tz: 'America/New_York' },
          { name: '伦敦', tz: 'Europe/London' }
        ]
      }
    },
    {
      id: 'w_universal',
      type: 'universal_http',
      title: '万能请求演示',
      x: 18,
      y: 4,
      w: 7,
      h: 10,
      colSpan: 1,
      // 公开只读演示接口（JSONPlaceholder），无需任何 Key；
      // 换成自己的服务地址 + global.trustedLocalHosts 即可接管内网设备
      config: {
        mode: 'data',
        url: 'https://jsonplaceholder.typicode.com/posts?_limit=5',
        method: 'GET',
        headersText: '',
        bodyText: '',
        arrayPath: '',
        display: 'list',
        titleField: 'title',
        valueField: 'id',
        labelField: '',
        linkField: '',
        pollSec: 0,
        actions: []
      }
    },
    {
      id: 'w_rss',
      type: 'rss_feed',
      title: 'RSS 订阅',
      x: 18,
      y: 14,
      w: 7,
      h: 10,
      colSpan: 1,
      config: { url: 'https://sspai.com/feed', limit: 8, refreshSec: 900 }
    }
  ]
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

/* ------------------------------------------------------------------ */
/* 日志与工具                                                          */
/* ------------------------------------------------------------------ */

function pad2(value) {
  return String(value).padStart(2, '0');
}

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function log(message) {
  console.log(`[${stamp()}] ${message}`);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

function defaultConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

/** Cookie 掩码：只暴露末 4 位，用于前端回显与「未改动」判定。 */
const COOKIE_MASK_PREFIX = '••••••';

function maskCookie(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  // 过短的串不暴露任何可见字符，避免掩码反而泄露全部内容
  if (value.length <= 8) return COOKIE_MASK_PREFIX;
  const tail = value.slice(-4);
  return COOKIE_MASK_PREFIX + tail;
}

function isMaskedCookie(value) {
  return typeof value === 'string' && value.startsWith(COOKIE_MASK_PREFIX);
}

/**
 * v21/v22：通用密钥掩码（notifyToken、global.secrets）。
 * 与 Cookie 同一视觉前缀，前端据此判断「原样回传 = 不修改」。
 */
function maskSecret(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  if (value.length <= 8) return COOKIE_MASK_PREFIX;
  return COOKIE_MASK_PREFIX + value.slice(-2);
}

function isMaskedSecret(value) {
  return typeof value === 'string' && value.startsWith(COOKIE_MASK_PREFIX);
}

/** 从 Cookie 串里判断是否包含 SESSDATA（B 站鉴权必需）。 */
function hasSessData(cookie) {
  return typeof cookie === 'string' && /(^|;\s*)SESSDATA=/i.test(cookie);
}

/* ------------------------------------------------------------------ */
/* 命令行参数                                                          */
/* ------------------------------------------------------------------ */

function printHelp() {
  console.log(
    [
      '',
      'personal-startpage —— 自托管个人起始页',
      '',
      '用法：node server.js [选项]',
      '',
      '选项：',
      '  --host <地址>   监听地址，默认 0.0.0.0（环境变量 HOST）',
      '  --port <端口>   监听端口，默认 8090（环境变量 PORT）',
      '  --help          显示本帮助',
      ''
    ].join('\n')
  );
}

function parseArgs(argv) {
  const options = {
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 8090)
  };

  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error(`环境变量 PORT 不是有效端口：${process.env.PORT}`);
  }

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }

    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (name !== '--host' && name !== '--port') {
      throw new Error(`未知参数：${arg}（可用：--host、--port、--help）`);
    }

    let value = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      i += 1;
      value = argv[i];
    }
    if (value === undefined || value === '') {
      throw new Error(`参数 ${name} 缺少取值`);
    }

    if (name === '--port') {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`无效端口：${value}`);
      }
      options.port = port;
    } else {
      options.host = value;
    }
  }

  return options;
}

/* ------------------------------------------------------------------ */
/* 配置校验与规范化                                                    */
/* ------------------------------------------------------------------ */

function validateGlobal(global, problems) {
  if (!isPlainObject(global)) {
    problems.push('global 必须是对象');
    return;
  }

  if (typeof global.bilibiliCookie !== 'string') {
    problems.push('global.bilibiliCookie 必须是字符串');
  } else if (!isMaskedCookie(global.bilibiliCookie)) {
    // 掩码值原样保留，真实值在这里裁剪长度；清空请传空字符串
    global.bilibiliCookie = global.bilibiliCookie.trim().slice(0, 4096);
  }

  const refresh = Number(global.bilibiliRefreshSec);
  if (!Number.isFinite(refresh)) {
    problems.push('global.bilibiliRefreshSec 必须是数字');
  } else if (refresh < 30 || refresh > 3600) {
    problems.push('global.bilibiliRefreshSec 必须在 30 ~ 3600 秒之间');
  } else {
    global.bilibiliRefreshSec = Math.round(refresh);
  }

  // 只保留白名单字段，避免前端回传的辅助字段（hasCookie 等）落盘
  Object.keys(global).forEach((key) => {
    if (key !== 'bilibiliCookie' && key !== 'bilibiliRefreshSec'
      && key !== 'notifyToken' && key !== 'notifyForwardBarkUrl' && key !== 'messageTtlHours'
      && key !== 'trustedLocalHosts' && key !== 'secrets') delete global[key];
  });

  validateNotifyGlobal(global, problems);
  validateProxyGlobal(global, problems);
}

/** v21：消息收件箱的全局配置（全部可选，缺省即关闭）。 */
function validateNotifyGlobal(global, problems) {
  if (global.notifyToken === undefined) {
    global.notifyToken = '';
  } else if (typeof global.notifyToken !== 'string') {
    problems.push('global.notifyToken 必须是字符串');
  } else if (!isMaskedSecret(global.notifyToken)) {
    global.notifyToken = global.notifyToken.trim().slice(0, 128);
  }

  if (global.notifyForwardBarkUrl === undefined) {
    global.notifyForwardBarkUrl = '';
  } else if (typeof global.notifyForwardBarkUrl !== 'string') {
    problems.push('global.notifyForwardBarkUrl 必须是字符串');
  } else {
    const url = global.notifyForwardBarkUrl.trim().slice(0, 2048);
    // 留空表示关闭转发；非空必须是 http(s)，免得配成 javascript: 之类
    if (url && !isHttpUrl(url)) {
      problems.push('global.notifyForwardBarkUrl 必须是 http(s) 地址或留空');
    } else {
      global.notifyForwardBarkUrl = url;
    }
  }

  // v25：消息自动过期（小时）。0 = 永不过期；未配置的旧 config.json 按 0 处理
  if (global.messageTtlHours === undefined || global.messageTtlHours === null) {
    global.messageTtlHours = 0;
  } else {
    const ttl = Number(global.messageTtlHours);
    if (!Number.isFinite(ttl) || ttl < 0) {
      problems.push('global.messageTtlHours 必须是 0 或正数（小时）');
    } else {
      global.messageTtlHours = Math.min(24 * 365, Math.round(ttl));
    }
  }
}

/** v22：万能请求的信任主机与占位符密钥（默认不信任、无密钥，行为与旧版一致）。 */
function validateProxyGlobal(global, problems) {
  if (global.trustedLocalHosts === undefined) {
    global.trustedLocalHosts = [];
  } else if (!Array.isArray(global.trustedLocalHosts)) {
    problems.push('global.trustedLocalHosts 必须是数组');
  } else {
    const seen = new Set();
    global.trustedLocalHosts = global.trustedLocalHosts
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim().toLowerCase().replace(/\/+$/, ''))
      // 只接受 host[:port]，挡掉带协议前缀或路径的写法
      .filter((item) => /^[a-z0-9.:[\]_-]{1,120}$/.test(item))
      .filter((item) => {
        if (seen.has(item)) return false;
        seen.add(item);
        return true;
      })
      .slice(0, 50);
  }

  if (global.secrets === undefined) {
    global.secrets = {};
  } else if (!isPlainObject(global.secrets)) {
    problems.push('global.secrets 必须是对象');
  } else {
    const next = {};
    Object.keys(global.secrets).slice(0, 50).forEach((key) => {
      if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) return;
      const value = global.secrets[key];
      if (typeof value !== 'string') return;
      // 掩码值原样保留，保存时由 restoreMaskedSecrets 换回真实值
      next[key] = isMaskedSecret(value) ? value : value.slice(0, 4096);
    });
    global.secrets = next;
  }
}

function validateSettings(settings, problems) {
  if (typeof settings.pageTitle !== 'string' || !settings.pageTitle.trim()) {
    problems.push('settings.pageTitle 必须是非空字符串');
  } else {
    settings.pageTitle = settings.pageTitle.trim().slice(0, 60);
  }

  if (!['auto', 'dark', 'light'].includes(settings.theme)) {
    problems.push('settings.theme 只能是 auto / dark / light');
  }

  if (typeof settings.openInNewTab !== 'boolean') {
    problems.push('settings.openInNewTab 必须是布尔值');
  }

  // v13：全局内容缩放倍率（85%~130%）。旧配置缺省按 1.0 处理。
  if (settings.contentScale !== undefined && settings.contentScale !== null) {
    const globalScale = Number(settings.contentScale);
    if (!Number.isFinite(globalScale)) {
      problems.push('settings.contentScale 必须是数字');
      settings.contentScale = 1;
    } else if (globalScale < 0.85 || globalScale > 1.3) {
      problems.push('settings.contentScale 必须在 0.85 ~ 1.3 之间');
      settings.contentScale = Math.min(1.3, Math.max(0.85, globalScale));
    } else {
      settings.contentScale = globalScale;
    }
  }

  if (!isPlainObject(settings.background)) {
    problems.push('settings.background 必须是对象');
  } else {
    if (!['auto', 'gradient', 'solid', 'image', 'wallpaper', 'none'].includes(settings.background.mode)) {
      problems.push('settings.background.mode 只能是 auto / gradient / solid / image / wallpaper / none');
    }
    if (typeof settings.background.value !== 'string') {
      problems.push('settings.background.value 必须是字符串');
    } else {
      settings.background.value = settings.background.value.slice(0, 2048);
    }

    // 壁纸观感：模糊度 0~30px、暗色遮罩 0~85%
    const blur = Number(settings.background.blur);
    if (!Number.isFinite(blur)) {
      settings.background.blur = 6;
    } else {
      settings.background.blur = Math.min(30, Math.max(0, Math.round(blur)));
    }

    const dim = Number(settings.background.dim);
    if (!Number.isFinite(dim)) {
      settings.background.dim = 20;
    } else {
      settings.background.dim = Math.min(85, Math.max(0, Math.round(dim)));
    }

    if (typeof settings.background.wallpaperApi !== 'string') {
      settings.background.wallpaperApi = '';
    } else {
      settings.background.wallpaperApi = settings.background.wallpaperApi.trim().slice(0, 2048);
    }

    settings.background.tint = settings.background.tint !== false;

    // 只保留白名单字段，避免前端回传的辅助状态（currentUrl 等）落盘
    Object.keys(settings.background).forEach((key) => {
      if (!['mode', 'value', 'blur', 'dim', 'wallpaperApi', 'tint'].includes(key)) {
        delete settings.background[key];
      }
    });
  }

  if (!Array.isArray(settings.searchEngines) || settings.searchEngines.length === 0) {
    problems.push('settings.searchEngines 必须是非空数组');
    return;
  }

  if (settings.searchEngines.length > 30) {
    problems.push('settings.searchEngines 最多 30 个搜索引擎');
  }

  const seen = new Set();
  settings.searchEngines.forEach((engine, index) => {
    const at = `settings.searchEngines[${index}]`;
    if (!isPlainObject(engine)) {
      problems.push(`${at} 必须是对象`);
      return;
    }
    if (typeof engine.id !== 'string' || !engine.id.trim()) {
      problems.push(`${at}.id 必须是非空字符串`);
    } else if (seen.has(engine.id)) {
      problems.push(`${at}.id 重复：${engine.id}`);
    } else {
      seen.add(engine.id);
    }

    if (typeof engine.name !== 'string' || !engine.name.trim()) {
      problems.push(`${at}.name 必须是非空字符串`);
    } else {
      engine.name = engine.name.trim().slice(0, 24);
    }

    if (typeof engine.shortcut !== 'string') {
      problems.push(`${at}.shortcut 必须是字符串`);
    } else {
      engine.shortcut = engine.shortcut.trim().slice(0, 16);
    }

    if (typeof engine.url !== 'string' || !isHttpUrl(engine.url)) {
      problems.push(`${at}.url 必须是 http(s) 链接`);
    } else if (!engine.url.includes('{q}')) {
      problems.push(`${at}.url 必须包含 {q} 占位符`);
    } else {
      engine.url = engine.url.trim().slice(0, 2048);
    }
  });

  // 默认搜索引擎：留空或引用了不存在的 id 时退回第一项，保证前端始终可用
  if (typeof settings.defaultEngineId !== 'string') {
    settings.defaultEngineId = '';
  } else {
    settings.defaultEngineId = settings.defaultEngineId.trim().slice(0, 64);
  }
  if (settings.defaultEngineId && !seen.has(settings.defaultEngineId)) {
    settings.defaultEngineId = '';
  }
  if (!settings.defaultEngineId && settings.searchEngines.length) {
    settings.defaultEngineId = settings.searchEngines[0].id;
  }

  // 只保留白名单字段，避免旧前端回传的辅助字段落盘
  Object.keys(settings).forEach((key) => {
    if (!['pageTitle', 'theme', 'openInNewTab', 'defaultEngineId', 'contentScale', 'background', 'searchEngines'].includes(key)) {
      delete settings[key];
    }
  });
}

function validateCountdown(events, at, problems) {
  if (!Array.isArray(events)) {
    problems.push(`${at}.config.events 必须是数组`);
    return;
  }
  if (events.length > 50) {
    problems.push(`${at}.config.events 最多 50 个事件`);
  }
  const seen = new Set();
  events.forEach((event, index) => {
    const eat = `${at}.config.events[${index}]`;
    if (!isPlainObject(event)) {
      problems.push(`${eat} 必须是对象`);
      return;
    }
    if (typeof event.id !== 'string' || !event.id.trim()) {
      problems.push(`${eat}.id 必须是非空字符串`);
    } else if (seen.has(event.id)) {
      problems.push(`${eat}.id 重复：${event.id}`);
    } else {
      seen.add(event.id);
    }
    if (typeof event.name !== 'string' || !event.name.trim()) {
      problems.push(`${eat}.name 必须是非空字符串`);
    } else {
      event.name = event.name.trim().slice(0, 40);
    }
    if (typeof event.target !== 'string' || !event.target.trim()) {
      problems.push(`${eat}.target 必须是非空字符串`);
    } else if (Number.isNaN(Date.parse(event.target))) {
      problems.push(`${eat}.target 不是有效时间：${event.target}`);
    }
    /**
     * 计时方向：down（默认，倒数到目标）/ up（正计时，从目标时刻起累计）。
     * 这里对非法值做宽容纠正而不是报错——方向只是展示偏好，
     * 没必要因为一个手滑的字眼让整份配置保存失败。
     */
    if (event.direction !== 'up') event.direction = 'down';
  });
}

/**
 * 网格尺寸（v5）：24 列底座 + 24px 行高，宽高为自由整数单位。
 * 旧版为 12 列 × 48px，迁移时宽高各 ×2 即可保持视觉比例不变。
 */
const GRID_COLUMNS = 24;
const GRID_ROW_PX = 24;
const MIN_COLS = 1;
const MAX_COLS = 24;
const MIN_ROWS = 1;
const MAX_ROWS = 32;
/** 显式 y 坐标的合理上限，避免异常配置把画布拉到几万像素。 */
const MAX_Y = 400;
/**
 * 搜索卡的标准高度（行）：标题栏与快捷键提示行默认隐藏，
 * 3 行（3×24 + 2×10 = 92px）刚好容纳引擎胶囊 + 输入框。
 */
const SEARCH_CARD_ROWS = 3;
/** 缩放磁吸预设档位（24 列 × 24px 单位）；前端拖动时命中即吸附。 */
const SIZE_PRESETS = [
  { id: 'mini', label: '微缩卡', w: 4, h: 3 },
  { id: 'compact', label: '紧凑卡', w: 6, h: 4 },
  { id: 'standard', label: '标准方卡', w: 8, h: 6 },
  { id: 'wide', label: '宽卡', w: 12, h: 6 },
  { id: 'full', label: '通栏', w: 24, h: 3 }
];
/** 旧版 12 列时代的宽度档位，仅用于迁移时兜底。 */
const WIDTH_STEPS = [3, 4, 6, 8, 9, 12];

/** 把任意宽度收拢到旧版 12 列吸附档位（仅迁移用）。 */
function snapWidth(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 6;
  let best = WIDTH_STEPS[0];
  let bestDiff = Infinity;
  WIDTH_STEPS.forEach((step) => {
    const diff = Math.abs(step - num);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = step;
    }
  });
  return best;
}

function clampCols(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 12;
  return Math.min(MAX_COLS, Math.max(MIN_COLS, Math.round(num)));
}

function clampRows(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 6;
  return Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.round(num)));
}

/**
 * 历史配置平滑迁移（幂等，版本号驱动）：
 *   v1 → v3：12 列 × 48px 换算到 24 列 × 24px，宽高各 ×2，缺失的 x/y 按流式顺序推算；
 *   v2 → v3：尺寸已是 24 列单位，只修正搜索卡高度，并把下方卡片整体上移；
 * 两种路径都走「搜索卡瘦身」这一步，因为 v5 的搜索卡隐藏了标题栏与快捷键提示行。
 */
function migrateLegacyConfig(parsed) {
  const version = Number(parsed && parsed.version);
  if (version === CONFIG_VERSION) return { config: parsed, migrated: false };
  if (!isPlainObject(parsed) || !Array.isArray(parsed.widgets)) {
    return { config: parsed, migrated: false };
  }

  const widgets = parsed.widgets.filter(isPlainObject);

  if (version === 3) {
    // v3 → v4：只升级数据模型版本号。quick_links 的 links → items 迁移、
    // calendar 的 days 补默认值都由各自的校验器幂等完成，这里不能碰尺寸，
    // 否则会掉进下面的 v1 分支把布局二次放大。
    parsed.version = CONFIG_VERSION;
    return { config: parsed, migrated: true };
  }

  if (version === 2) {
    // v2 已经是 24 列 × 24px 坐标，只需收紧搜索卡
    shrinkSearchCards(widgets);
    parsed.version = CONFIG_VERSION;
    return { config: parsed, migrated: true };
  }

  // 第一步（v1）：在旧单位下确定尺寸（兼容 colSpan 老字段）
  widgets.forEach((widget) => {
    if (widget.w === undefined && widget.h === undefined && widget.colSpan !== undefined) {
      widget.w = widget.colSpan === 2 ? 12 : 6;
      widget.h = 6;
    }
    const w = Number(widget.w);
    const h = Number(widget.h);
    widget.w = Math.min(12, Math.max(1, Number.isFinite(w) ? Math.round(w) : 6));
    widget.h = Math.min(16, Math.max(1, Number.isFinite(h) ? Math.round(h) : 6));
  });

  // 第二步：按旧 12 列行式流排布，得出每张卡的 (col,row)
  let cursorCol = 1;
  let cursorRow = 1;
  let rowSpan = 0;
  widgets.forEach((widget) => {
    if (cursorCol + widget.w - 1 > 12) {
      cursorCol = 1;
      cursorRow += rowSpan;
      rowSpan = 0;
    }
    const col = cursorCol;
    const row = cursorRow;
    cursorCol += widget.w;
    rowSpan = Math.max(rowSpan, widget.h);

    // 第三步：旧坐标 ×2 换算到 24 列，尺寸同步 ×2
    widget.x = (col - 1) * 2 + 1;
    widget.y = (row - 1) * 2 + 1;
    widget.w = widget.w * 2;
    widget.h = widget.h * 2;
  });

  shrinkSearchCards(widgets);

  parsed.version = CONFIG_VERSION;
  return { config: parsed, migrated: true };
}

/**
 * 把过高的搜索卡收紧到 SEARCH_CARD_ROWS，并把完全位于其下方的卡片整体上移。
 * 只有「起点在搜索卡底边之下」的卡片才会移动，避免动到并排的邻居。
 */
function shrinkSearchCards(widgets) {
  widgets.forEach((widget) => {
    if (widget.type !== 'search') return;
    const oldH = Number(widget.h);
    if (!Number.isFinite(oldH) || oldH <= SEARCH_CARD_ROWS) return;
    const baseY = Number(widget.y);
    const bottom = (Number.isFinite(baseY) ? baseY : 1) + oldH;
    const shrink = oldH - SEARCH_CARD_ROWS;
    widget.h = SEARCH_CARD_ROWS;
    widgets.forEach((other) => {
      if (other === widget) return;
      const y = Number(other.y);
      if (!Number.isFinite(y) || y < bottom) return;
      other.y = Math.max(1, y - shrink);
    });
  });
}

/** 单个快捷链接项的规范字段（普通链接 / 文件夹内的子项共用）。 */
function validateQuickLinkItem(link, at, problems, seen) {
  if (!isPlainObject(link)) {
    problems.push(`${at} 必须是对象`);
    return false;
  }
  if (typeof link.id !== 'string' || !link.id.trim()) {
    problems.push(`${at}.id 必须是非空字符串`);
  } else if (seen.has(link.id)) {
    problems.push(`${at}.id 重复：${link.id}`);
  } else {
    seen.add(link.id);
  }
  link.kind = 'link';
  if (typeof link.name !== 'string') {
    problems.push(`${at}.name 必须是字符串`);
  } else {
    link.name = link.name.trim().slice(0, 40);
  }
  // 允许空地址作为「草稿」，否则新增后未填完就阻塞整份配置保存
  if (typeof link.url !== 'string') {
    problems.push(`${at}.url 必须是字符串`);
  } else if (!link.url.trim()) {
    link.url = '';
  } else if (!isHttpUrl(link.url)) {
    problems.push(`${at}.url 必须是 http(s) 链接`);
  } else {
    link.url = link.url.trim().slice(0, 2048);
  }
  if (link.icon === undefined) link.icon = '';
  else if (typeof link.icon !== 'string') problems.push(`${at}.icon 必须是字符串`);
  else link.icon = link.icon.trim().slice(0, 8);

  // 自定义底色（文字/Emoji 图标时使用），留空表示跟随主题
  if (link.bgColor === undefined) link.bgColor = '';
  else if (typeof link.bgColor !== 'string') problems.push(`${at}.bgColor 必须是字符串`);
  else link.bgColor = link.bgColor.trim().slice(0, 32);
  return true;
}

/**
 * quick_links 数据模型（v6）：
 *   config.items = [
 *     { id, kind: 'link', name, url, icon, bgColor },
 *     { id, kind: 'folder', name, children: [ …link ] }
 *   ]
 * 旧版 config.links（无 kind 字段的扁平数组）在此自动升级为 items，
 * 每个条目按普通链接处理，保证老 config.json 直接可用。
 */
function validateQuickLinks(config, at, problems) {
  let list = config.items;

  if (!Array.isArray(list)) {
    if (Array.isArray(config.links)) {
      // v5 → v6：扁平 links 就地升级为 items，全部视为普通链接
      list = config.links.map((entry) => {
        const item = isPlainObject(entry) ? { ...entry } : entry;
        if (isPlainObject(item)) item.kind = 'link';
        return item;
      });
    } else if (config.links === undefined && config.items === undefined) {
      list = [];
    } else {
      problems.push(`${at}.config.items 必须是数组`);
      return;
    }
  }

  if (list.length > 60) {
    problems.push(`${at}.config.items 最多 60 个快捷方式或文件夹`);
  }

  const seen = new Set();
  const cleaned = [];
  list.forEach((entry, index) => {
    const iat = `${at}.config.items[${index}]`;
    if (!isPlainObject(entry)) {
      problems.push(`${iat} 必须是对象`);
      return;
    }
    // 旧条目没有 kind，一律按普通链接处理
    const kind = entry.kind === 'folder' ? 'folder' : 'link';
    if (kind === 'link') {
      if (validateQuickLinkItem(entry, iat, problems, seen)) cleaned.push(entry);
      return;
    }

    entry.kind = 'folder';
    if (typeof entry.id !== 'string' || !entry.id.trim()) {
      problems.push(`${iat}.id 必须是非空字符串`);
    } else if (seen.has(entry.id)) {
      problems.push(`${iat}.id 重复：${entry.id}`);
    } else {
      seen.add(entry.id);
    }
    if (typeof entry.name !== 'string') {
      problems.push(`${iat}.name 必须是字符串`);
    } else {
      entry.name = entry.name.trim().slice(0, 40);
    }
    if (entry.children === undefined) entry.children = [];
    if (!Array.isArray(entry.children)) {
      problems.push(`${iat}.children 必须是数组`);
      cleaned.push(entry);
      return;
    }
    if (entry.children.length > 60) {
      problems.push(`${iat}.children 最多 60 个子网站`);
    }
    const children = [];
    entry.children.forEach((child, childIndex) => {
      const cat = `${iat}.children[${childIndex}]`;
      if (validateQuickLinkItem(child, cat, problems, seen)) children.push(child);
    });
    entry.children = children;
    // 文件夹不需要 url / icon 字段
    delete entry.url;
    delete entry.icon;
    delete entry.bgColor;
    cleaned.push(entry);
  });

  config.items = cleaned;
  // links 已并入 items，删掉避免两份数据互相覆盖
  delete config.links;
}

/**
 * calendar 日程（v6）：config.days = { "2026-12-01": [ { id, text, done } ] }
 * 键为本地日期 YYYY-MM-DD，值是该日的多条备注；空数组的日期直接丢弃保持精简。
 */
function validateCalendar(config, at, problems) {
  if (config.days === undefined || config.days === null) {
    config.days = {};
    return;
  }
  if (!isPlainObject(config.days)) {
    problems.push(`${at}.config.days 必须是对象`);
    config.days = {};
    return;
  }
  const out = {};
  const seen = new Set();
  let total = 0;
  Object.keys(config.days).forEach((key) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
      problems.push(`${at}.config.days 的键必须是 YYYY-MM-DD：${key}`);
      return;
    }
    const entries = config.days[key];
    if (!Array.isArray(entries)) {
      problems.push(`${at}.config.days["${key}"] 必须是数组`);
      return;
    }
    const kept = [];
    entries.forEach((item, index) => {
      const iat = `${at}.config.days["${key}"][${index}]`;
      if (!isPlainObject(item)) {
        problems.push(`${iat} 必须是对象`);
        return;
      }
      if (typeof item.id !== 'string' || !item.id.trim()) {
        problems.push(`${iat}.id 必须是非空字符串`);
      } else if (seen.has(item.id)) {
        problems.push(`${iat}.id 重复：${item.id}`);
      } else {
        seen.add(item.id);
      }
      if (typeof item.text !== 'string' || !item.text.trim()) {
        problems.push(`${iat}.text 必须是非空字符串`);
        return;
      }
      kept.push({
        id: item.id,
        text: item.text.trim().slice(0, 200),
        done: Boolean(item.done)
      });
      total += 1;
    });
    if (kept.length) out[key] = kept;
  });
  if (total > 2000) {
    problems.push(`${at}.config.days 最多 2000 条日程`);
  }
  config.days = out;
}

function validateTodos(config, at, problems) {
  if (config.items === undefined) {
    config.items = [];
    return;
  }
  if (!Array.isArray(config.items)) {
    problems.push(`${at}.config.items 必须是数组`);
    return;
  }
  if (config.items.length > 200) {
    problems.push(`${at}.config.items 最多 200 条待办`);
  }
  const seen = new Set();
  config.items.forEach((item, index) => {
    const iat = `${at}.config.items[${index}]`;
    if (!isPlainObject(item)) {
      problems.push(`${iat} 必须是对象`);
      return;
    }
    if (typeof item.id !== 'string' || !item.id.trim()) {
      problems.push(`${iat}.id 必须是非空字符串`);
    } else if (seen.has(item.id)) {
      problems.push(`${iat}.id 重复：${item.id}`);
    } else {
      seen.add(item.id);
    }
    if (typeof item.text !== 'string' || !item.text.trim()) {
      problems.push(`${iat}.text 必须是非空字符串`);
    } else {
      item.text = item.text.trim().slice(0, 200);
    }
    if (typeof item.done !== 'boolean') item.done = Boolean(item.done);
    if (item.createdAt !== undefined && typeof item.createdAt !== 'number') {
      problems.push(`${iat}.createdAt 必须是数字`);
    }
  });
  if (config.memo !== undefined) {
    if (typeof config.memo !== 'string') problems.push(`${at}.config.memo 必须是字符串`);
    else config.memo = config.memo.slice(0, 4000);
  }
}

/**
 * v23：system_monitor 卡片配置。全部字段可选（旧配置无此类型卡片，天然兼容）：
 *   services:[{name,url}] 或 ["https://..."] —— 只用于「在线探针」，需用户显式登记；
 *   refreshSec —— 采集间隔，缺省走前端静默刷新默认值。
 */
function validateSystemMonitorConfig(config, at, problems) {
  if (config.services === undefined || config.services === null) {
    config.services = [];
    return;
  }
  if (!Array.isArray(config.services)) {
    problems.push(`${at}.config.services 必须是数组`);
    config.services = [];
    return;
  }
  if (config.services.length > SYSTEM_PROBE_MAX) {
    problems.push(`${at}.config.services 最多 ${SYSTEM_PROBE_MAX} 项`);
  }
  const seen = new Set();
  const kept = [];
  config.services.slice(0, SYSTEM_PROBE_MAX).forEach((item, index) => {
    const iat = `${at}.config.services[${index}]`;
    let name = '';
    let url = '';
    if (typeof item === 'string') {
      url = item.trim();
    } else if (isPlainObject(item)) {
      url = typeof item.url === 'string' ? item.url.trim() : '';
      name = typeof item.name === 'string' ? item.name.trim() : '';
    } else {
      problems.push(`${iat} 必须是字符串或 {name,url} 对象`);
      return;
    }
    if (!url) return;
    if (!isHttpUrl(url)) {
      problems.push(`${iat}.url 必须是 http(s) 地址`);
      return;
    }
    if (seen.has(url)) return;
    seen.add(url);
    // 内网监控地址由用户显式登记在这里，属于白名单，不做私网拦截
    kept.push({ name: (name || url).slice(0, 40), url: url.slice(0, 2048) });
  });
  config.services = kept;

  if (config.refreshSec !== undefined && config.refreshSec !== null && config.refreshSec !== '') {
    const sec = Number(config.refreshSec);
    if (!Number.isFinite(sec)) {
      problems.push(`${at}.config.refreshSec 必须是数字`);
      delete config.refreshSec;
    } else {
      config.refreshSec = Math.min(3600, Math.max(5, Math.round(sec)));
    }
  }
}

function validateWidgets(widgets, problems) {
  if (widgets.length > 60) {
    problems.push('widgets 最多 60 个卡片');
  }
  const seen = new Set();
  widgets.forEach((widget, index) => {
    const at = `widgets[${index}]`;
    if (!isPlainObject(widget)) {
      problems.push(`${at} 必须是对象`);
      return;
    }
    if (typeof widget.id !== 'string' || !widget.id.trim()) {
      problems.push(`${at}.id 必须是非空字符串`);
    } else if (seen.has(widget.id)) {
      problems.push(`${at}.id 重复：${widget.id}`);
    } else {
      seen.add(widget.id);
    }
    if (typeof widget.type !== 'string' || !widget.type.trim()) {
      problems.push(`${at}.type 必须是非空字符串`);
    }
    if (typeof widget.title !== 'string') {
      problems.push(`${at}.title 必须是字符串`);
    } else {
      widget.title = widget.title.slice(0, 60);
    }
    // v29：可选 hidden（默认 false）——隐藏只表示主界面不渲染、不轮询，卡片配置完整保留。
    // 缺省不写入 false，旧配置与旧前端都能无缝读写。
    if (widget.hidden !== undefined) {
      if (typeof widget.hidden !== 'boolean') {
        problems.push(`${at}.hidden 必须是布尔值`);
      } else if (widget.hidden === false) {
        delete widget.hidden;
      }
    }
    // 尺寸（v5）：24 列自由整数单位，旧 colSpan 仅作为兜底映射
    if (widget.w === undefined && widget.h === undefined && widget.colSpan !== undefined) {
      widget.w = widget.colSpan === 2 ? 24 : 12;
      widget.h = 12;
    }
    if (widget.w === undefined) widget.w = 12;
    if (widget.h === undefined) widget.h = 12;

    const widthNum = Number(widget.w);
    if (!Number.isFinite(widthNum)) {
      problems.push(`${at}.w 必须是数字`);
    } else {
      widget.w = clampCols(widthNum);
    }

    const heightNum = Number(widget.h);
    if (!Number.isFinite(heightNum)) {
      problems.push(`${at}.h 必须是数字`);
    } else if (heightNum < MIN_ROWS || heightNum > MAX_ROWS) {
      problems.push(`${at}.h 必须在 ${MIN_ROWS} ~ ${MAX_ROWS} 之间`);
      widget.h = clampRows(heightNum);
    } else {
      widget.h = Math.round(heightNum);
    }

    // 坐标（v5）：x 为起始列 1~24，y 为起始行 >= 1。缺省交给前端流式排布
    if (widget.x !== undefined && widget.x !== null) {
      const xNum = Number(widget.x);
      if (!Number.isFinite(xNum)) {
        problems.push(`${at}.x 必须是数字`);
        delete widget.x;
      } else {
        widget.x = Math.min(MAX_COLS, Math.max(MIN_COLS, Math.round(xNum)));
      }
    }
    if (widget.y !== undefined && widget.y !== null) {
      const yNum = Number(widget.y);
      if (!Number.isFinite(yNum)) {
        problems.push(`${at}.y 必须是数字`);
        delete widget.y;
      } else {
        widget.y = Math.min(MAX_Y, Math.max(1, Math.round(yNum)));
      }
    }
    // 卡片不能横向溢出画布
    if (widget.x !== undefined && widget.x + widget.w - 1 > MAX_COLS) {
      widget.x = Math.max(MIN_COLS, MAX_COLS - widget.w + 1);
    }

    // colSpan 作为兼容字段同步维护，旧前端/旧配置都能读
    widget.colSpan = widget.w > 12 ? 2 : 1;
    if (!isPlainObject(widget.config)) {
      problems.push(`${at}.config 必须是对象`);
      return;
    }

    if (widget.type === 'search') {
      if (widget.config.engineId !== undefined && typeof widget.config.engineId !== 'string') {
        problems.push(`${at}.config.engineId 必须是字符串`);
      }
      if (widget.config.placeholder !== undefined && typeof widget.config.placeholder !== 'string') {
        problems.push(`${at}.config.placeholder 必须是字符串`);
      } else if (typeof widget.config.placeholder === 'string') {
        widget.config.placeholder = widget.config.placeholder.slice(0, 120);
      }
    }

    if (widget.type === 'countdown') {
      // v30：可选 sortMode（缺省 = nearest 临近优先 / 显式 manual = 保持添加顺序）；
      // 只保留 manual，其它值（含 nearest、非法串）一律删掉，缺省即默认，前端同口径
      if (widget.config.sortMode !== 'manual') delete widget.config.sortMode;
      validateCountdown(widget.config.events, at, problems);
    }

    if (widget.type === 'quick_links') {
      validateQuickLinks(widget.config, at, problems);
    }

    if (widget.type === 'calendar') {
      validateCalendar(widget.config, at, problems);
    }

    if (widget.type === 'todo_memo') {
      validateTodos(widget.config, at, problems);
    }

    if (widget.type === 'system_monitor') {
      validateSystemMonitorConfig(widget.config, at, problems);
    }

    if (widget.type === 'weather') {
      if (typeof widget.config.city !== 'string') {
        problems.push(`${at}.config.city 必须是字符串`);
      } else {
        widget.config.city = widget.config.city.trim().slice(0, 40);
      }
    }

    // v13：单组件内容缩放倍率（80%~150%）。旧配置缺省不写入，前端按 1.0 处理。
    if (widget.config.contentScale !== undefined && widget.config.contentScale !== null) {
      const scale = Number(widget.config.contentScale);
      if (!Number.isFinite(scale)) {
        problems.push(`${at}.config.contentScale 必须是数字`);
      } else if (scale < 0.8 || scale > 1.5) {
        problems.push(`${at}.config.contentScale 必须在 0.8 ~ 1.5 之间`);
        widget.config.contentScale = Math.min(1.5, Math.max(0.8, scale));
      } else {
        widget.config.contentScale = scale;
      }
    }
  });
}

/**
 * 校验并规范化配置。
 * @param {unknown} input
 * @returns {{config: object|null, problems: string[]}}
 */
function normalizeConfig(input) {
  const problems = [];

  if (!isPlainObject(input)) {
    return { config: null, problems: ['配置根节点必须是 JSON 对象'] };
  }

  let out;
  try {
    out = JSON.parse(JSON.stringify(input));
  } catch (err) {
    return { config: null, problems: ['配置包含无法序列化的内容'] };
  }

  if (!isPlainObject(out.global)) {
    out.global = defaultConfig().global;
  } else {
    validateGlobal(out.global, problems);
  }

  if (!isPlainObject(out.settings)) {
    problems.push('settings 必须是对象');
  } else {
    validateSettings(out.settings, problems);
  }

  if (!Array.isArray(out.widgets)) {
    problems.push('widgets 必须是数组');
  } else {
    validateWidgets(out.widgets, problems);
  }

  if (problems.length) {
    return { config: null, problems };
  }

  if (typeof out.version !== 'number' || !Number.isFinite(out.version)) {
    out.version = 1;
  }

  const engineIds = new Set(out.settings.searchEngines.map((engine) => engine.id));
  const fallbackId = out.settings.searchEngines[0].id;
  out.widgets.forEach((widget) => {
    if (widget.type === 'search' && !engineIds.has(widget.config.engineId)) {
      widget.config.engineId = fallbackId;
    }
  });

  return { config: out, problems: [] };
}

/**
 * 对外返回的配置副本：把 Cookie 换成掩码，避免明文暴露给前端。
 */
function publicConfig(config) {
  const copy = JSON.parse(JSON.stringify(config));
  if (copy.global && typeof copy.global.bilibiliCookie === 'string') {
    copy.global.hasCookie = Boolean(copy.global.bilibiliCookie.trim());
    copy.global.hasSessData = hasSessData(copy.global.bilibiliCookie);
    copy.global.bilibiliCookie = maskCookie(copy.global.bilibiliCookie);
  }
  // v21/v22：notifyToken 与 secrets 同样只下发掩码，前端原样回传即「不修改」
  if (copy.global && isPlainObject(copy.global)) {
    if (typeof copy.global.notifyToken === 'string') {
      copy.global.hasNotifyToken = Boolean(copy.global.notifyToken.trim());
      copy.global.notifyToken = maskSecret(copy.global.notifyToken);
    }
    if (isPlainObject(copy.global.secrets)) {
      const maskedSecrets = {};
      Object.keys(copy.global.secrets).forEach((key) => {
        maskedSecrets[key] = maskSecret(copy.global.secrets[key]);
      });
      copy.global.secrets = maskedSecrets;
    }
  }
  return copy;
}

/**
 * 提交配置时还原掩码值：前端若原样回传掩码，表示「不修改」，沿用磁盘上的真实 Cookie。
 */
function restoreMaskedCookie(incoming, stored) {
  if (!incoming || !isPlainObject(incoming.global)) return;
  const value = incoming.global.bilibiliCookie;
  if (typeof value === 'string' && isMaskedCookie(value)) {
    incoming.global.bilibiliCookie = isPlainObject(stored) && isPlainObject(stored.global) &&
      typeof stored.global.bilibiliCookie === 'string'
      ? stored.global.bilibiliCookie
      : '';
  }
}

/**
 * v21/v22：还原 notifyToken 与 secrets 的掩码回传。
 * 掩码值 → 磁盘真实值；空字符串 → 明确清空；其它按新值写入。
 */
function restoreMaskedSecrets(incoming, stored) {
  if (!incoming || !isPlainObject(incoming.global)) return;
  const storedGlobal = isPlainObject(stored) && isPlainObject(stored.global) ? stored.global : {};

  const token = incoming.global.notifyToken;
  if (typeof token === 'string' && isMaskedSecret(token)) {
    incoming.global.notifyToken = typeof storedGlobal.notifyToken === 'string' ? storedGlobal.notifyToken : '';
  }

  if (isPlainObject(incoming.global.secrets)) {
    const storedSecrets = isPlainObject(storedGlobal.secrets) ? storedGlobal.secrets : {};
    Object.keys(incoming.global.secrets).forEach((key) => {
      const value = incoming.global.secrets[key];
      if (typeof value === 'string' && isMaskedSecret(value)) {
        incoming.global.secrets[key] = typeof storedSecrets[key] === 'string' ? storedSecrets[key] : '';
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* v10：配置历史快照（写入前自动存档，轮转保留最近 5 份）              */
/* ------------------------------------------------------------------ */

/**
 * 稳定序列化：键名排序后再 JSON.stringify。
 * 用于「内容没变就别存档」的判断，避免键顺序不同被误判成有改动。
 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(function (key) {
    return JSON.stringify(key) + ':' + stableStringify(value[key]);
  }).join(',') + '}';
}

/** 列出历史快照文件名，按时间从旧到新（文件名时间戳固定宽度，字典序即时间序）。 */
async function listConfigBackups() {
  let names;
  try {
    names = await fsp.readdir(BACKUP_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .filter(function (name) { return /^config-.*\.json$/.test(name); })
    .sort();
}

/** 轮转：只保留最近 MAX_BACKUPS 份，多出来的最旧快照直接删除。 */
async function pruneConfigBackups() {
  const names = await listConfigBackups();
  const extra = names.length - MAX_BACKUPS;
  if (extra <= 0) return names;
  const doomed = names.slice(0, extra);
  for (const name of doomed) {
    try {
      await fsp.unlink(path.join(BACKUP_DIR, name));
    } catch (err) {
      if (err.code !== 'ENOENT') log(`清理旧快照失败（${name}）：${err.message}`);
    }
  }
  return names.slice(extra);
}

/**
 * 把当前磁盘上的配置原样存一份快照。
 * 必须在「写入新配置之前」调用，这样快照代表可回退的上一版。
 * @returns {Promise<string|null>} 快照文件名；没有可快照内容时返回 null
 */
async function snapshotConfig() {
  let raw;
  try {
    raw = await fsp.readFile(CONFIG_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!raw.trim()) return null;

  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  // 毫秒时间戳 + 冲突自增后缀，保证同一毫秒内连续写入也不会互相覆盖
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let name = `config-${stamp}.json`;
  let seq = 1;
  for (;;) {
    try {
      await fsp.access(path.join(BACKUP_DIR, name));
      seq += 1;
      name = `config-${stamp}-${seq}.json`;
    } catch (err) {
      break;
    }
  }

  await fsp.writeFile(path.join(BACKUP_DIR, name), raw, 'utf8');
  await pruneConfigBackups();
  return name;
}

/**
 * 写入新配置前按需存档：内容与磁盘一致时不重复存档，
 * 避免「只点保存没改动」把有用的历史挤掉。
 * @returns {Promise<string|null>} 新快照文件名
 */
async function archiveConfigIfChanged(nextConfig) {
  let currentRaw;
  try {
    currentRaw = await fsp.readFile(CONFIG_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!currentRaw.trim()) return null;

  let current = null;
  try {
    current = JSON.parse(currentRaw);
  } catch (err) {
    // 磁盘上的配置已损坏，先存一份再让正常写入覆盖它，便于事后排查
    return snapshotConfig();
  }

  if (stableStringify(current) === stableStringify(nextConfig)) return null;
  return snapshotConfig();
}

/**
 * 撤销：用最近一份快照覆盖当前配置，并消费掉该快照（可连续撤销）。
 * 快照内容同样要过校验，损坏的快照直接丢弃并报错，不会写坏线上配置。
 */
async function handleConfigUndo(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  try {
    const names = await listConfigBackups();
    if (!names.length) {
      sendJson(res, 404, { error: '没有可撤销的历史快照' });
      return;
    }

    const latest = names[names.length - 1];
    const filePath = path.join(BACKUP_DIR, latest);
    let snapshot;
    try {
      snapshot = JSON.parse(await fsp.readFile(filePath, 'utf8'));
    } catch (err) {
      await fsp.unlink(filePath).catch(function () {});
      sendJson(res, 500, { error: `最新快照不可用（已移除）：${err.message}` });
      return;
    }

    const normalized = normalizeConfig(snapshot);
    if (!normalized.config) {
      await fsp.unlink(filePath).catch(function () {});
      sendJson(res, 500, { error: '快照校验失败（已移除）', problems: normalized.problems });
      return;
    }

    // Cookie 变化同样要清掉直播缓存，避免继续返回旧账号数据
    let previousCookie = '';
    try {
      const stored = await loadConfigFile();
      previousCookie = stored && stored.global && typeof stored.global.bilibiliCookie === 'string'
        ? stored.global.bilibiliCookie
        : '';
    } catch (err) { /* 读不到就当空，交给下面的比较 */ }
    const nextCookie = normalized.config.global && typeof normalized.config.global.bilibiliCookie === 'string'
      ? normalized.config.global.bilibiliCookie
      : '';
    if (nextCookie !== previousCookie) {
      biliLiveCache.payload = null;
      biliLiveCache.fetchedAt = 0;
    }

    await queueWrite(normalized.config);
    // 消费掉这份快照：下一次撤销取更早的一份
    await fsp.unlink(filePath).catch(function (err) {
      if (err.code !== 'ENOENT') log(`删除已消费快照失败：${err.message}`);
    });

    const remaining = await listConfigBackups();
    sendJson(res, 200, {
      ok: true,
      restoredFrom: latest,
      remaining: remaining.length,
      config: publicConfig(normalized.config)
    });
  } catch (err) {
    log(`撤销配置失败：${err.stack || err.message}`);
    sendJson(res, 500, { error: `撤销失败：${err.message}` });
  }
}

/* ------------------------------------------------------------------ */
/* 配置文件读写（原子写入 + 串行队列）                                 */
/* ------------------------------------------------------------------ */

let writeChain = Promise.resolve();

function queueWrite(config) {
  const task = () => writeConfigAtomic(config);
  writeChain = writeChain.then(task, task);
  return writeChain;
}

async function writeConfigAtomic(config) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const payload = `${JSON.stringify(config, null, 2)}\n`;
  const tmpFile = path.join(
    DATA_DIR,
    `.config.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );

  let handle = null;
  try {
    handle = await fsp.open(tmpFile, 'w');
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tmpFile, CONFIG_FILE);
  } catch (err) {
    if (handle) {
      try {
        await handle.close();
      } catch (closeErr) {
        log(`关闭临时文件失败：${closeErr.message}`);
      }
    }
    try {
      await fsp.unlink(tmpFile);
    } catch (unlinkErr) {
      if (unlinkErr.code !== 'ENOENT') {
        log(`清理临时文件失败：${unlinkErr.message}`);
      }
    }
    throw err;
  }
}

async function recoverBrokenConfig(reason) {
  const suffix = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = `${CONFIG_FILE}.broken-${suffix}`;
  try {
    await fsp.rename(CONFIG_FILE, backupFile);
    log(`配置文件不可用（${reason}），已备份为 ${path.basename(backupFile)} 并重建默认配置`);
  } catch (err) {
    log(`配置文件不可用（${reason}），备份失败：${err.message}`);
  }
  const fresh = defaultConfig();
  await queueWrite(fresh);
  return fresh;
}

async function loadConfigFile() {
  await fsp.mkdir(DATA_DIR, { recursive: true });

  let raw;
  try {
    raw = await fsp.readFile(CONFIG_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      const fresh = defaultConfig();
      await queueWrite(fresh);
      log(`未发现配置文件，已生成默认配置：${CONFIG_FILE}`);
      return fresh;
    }
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return recoverBrokenConfig(`JSON 解析失败：${err.message}`);
  }

  // v5：旧版 12 列 × 48px 配置自动升级到 24 列 × 24px，并落盘固化
  let migrated = false;
  try {
    const result = migrateLegacyConfig(parsed);
    parsed = result.config;
    migrated = result.migrated;
  } catch (err) {
    log(`配置迁移失败，按原样读取：${err.message}`);
  }

  const normalized = normalizeConfig(parsed);
  if (!normalized.config) {
    return recoverBrokenConfig(`结构校验失败：${normalized.problems.join('；')}`);
  }

  if (migrated) {
    try {
      await queueWrite(normalized.config);
      log('配置已迁移到 v5 网格（24 列 × 24px）');
    } catch (err) {
      log(`迁移后写入失败：${err.message}`);
    }
  }

  return normalized.config;
}

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                           */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('请求体过大（上限 4 MB）');
        err.statusCode = 413;
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', fail);
    req.on('aborted', () => fail(Object.assign(new Error('请求被中断'), { statusCode: 400 })));
  });
}

/* ------------------------------------------------------------------ */
/* 外部请求：B 站直播代理 + 通用 CORS 代理                             */
/* ------------------------------------------------------------------ */

const BILI_FEED_URL =
  'https://api.live.bilibili.com/xlive/web-ucenter/v1/xfetter/FeedList?page=1&pagesize=30';
const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UPSTREAM_TIMEOUT_MS = 12000;
const PROXY_MAX_BYTES = 2 * 1024 * 1024;
/** 万能请求组件允许的方法白名单。 */
const PROXY_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** B 站直播内存缓存（最近一次成功结果）。 */
const biliLiveCache = { payload: null, fetchedAt: 0 };

function absoluteUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  if (value.startsWith('//')) return `https:${value}`;
  // B 站图片服务器一律走 https，混合内容会被浏览器拦截
  if (/^http:\/\//i.test(value)) return `https://${value.slice(7)}`;
  return value;
}

/**
 * 从 FeedList 的多种返回结构里提取头像地址。
 * B 站不同端返回的字段路径不一致，这里全部兜住。
 */
function pickBiliFace(item) {
  if (!isPlainObject(item)) return '';
  const candidates = [
    item.face,
    item.user_cover,
    item.avatar,
    item.head_url,
    isPlainObject(item.anchor_info) && isPlainObject(item.anchor_info.base_info)
      ? item.anchor_info.base_info.face
      : '',
    isPlainObject(item.anchor_info) ? item.anchor_info.face : '',
    isPlainObject(item.uinfo) && isPlainObject(item.uinfo.base) ? item.uinfo.base.face : '',
    isPlainObject(item.user_info) ? item.user_info.face : ''
  ];
  for (const candidate of candidates) {
    const url = absoluteUrl(candidate);
    if (url) return url;
  }
  return '';
}

/**
 * 统一 live_time：优先产出「秒级 Unix 时间戳」（number）。
 * B 站不同接口给的格式不一致，这里全部兜住：
 *   - 纯数字（可带小数）：按秒级时间戳处理；13 位则视为毫秒并折回秒
 *   - "YYYY-MM-DD HH:mm:ss" 日期串：原样返回，交给前端按 +08:00 解析
 *   - 缺失 / 非法 / <= 0：一律返回 0（前端据此不渲染已播时长行，绝不编造「刚刚开播」）
 */
function normalizeBiliLiveTime(raw) {
  if (raw == null) return 0;
  const text = String(raw).trim();
  if (!text) return 0;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (!Number.isFinite(num) || num <= 0) return 0;
    // 13 位是毫秒级时间戳，折回秒，保持前端口径统一
    return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
  }
  return text;
}

/** 统一 roomid 为字符串，兼容 B 站返回数字或字符串。 */
function normalizeBiliLiveItem(item) {
  if (!isPlainObject(item)) return null;
  const roomid = item.roomid != null ? item.roomid : item.room_id;
  if (roomid == null) return null;
  const room = String(roomid);
  const baseInfo = isPlainObject(item.anchor_info) && isPlainObject(item.anchor_info.base_info)
    ? item.anchor_info.base_info
    : null;
  const uname = typeof item.uname === 'string' && item.uname
    ? item.uname
    : baseInfo && typeof baseInfo.uname === 'string'
      ? baseInfo.uname
      : '';
  return {
    uid: item.uid != null ? String(item.uid) : '',
    uname,
    face: pickBiliFace(item),
    title: typeof item.title === 'string' ? item.title : '',
    roomid: room,
    area_v2_name: typeof item.area_v2_name === 'string'
      ? item.area_v2_name
      : typeof item.area_name === 'string'
        ? item.area_name
        : '',
    live_time: normalizeBiliLiveTime(item.live_time),
    cover: absoluteUrl(item.cover || item.keyframe || item.system_cover || ''),
    link: `https://live.bilibili.com/${room}`
  };
}

function extractBiliLiveList(payload) {
  const data = isPlainObject(payload) ? payload.data : null;
  if (Array.isArray(data)) return data;
  if (!isPlainObject(data)) return [];
  if (Array.isArray(data.list)) return data.list;
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.rooms)) return data.rooms;
  return [];
}

/**
 * 拉取 B 站关注直播列表。
 * @returns {Promise<object>} 标准化结果
 */
async function fetchBiliLive(cookie) {
  const headers = {
    'User-Agent': BILI_UA,
    Referer: 'https://live.bilibili.com/',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Cookie: cookie
  };

  let response;
  try {
    response = await fetch(BILI_FEED_URL, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (err) {
    const reason = err && err.name === 'TimeoutError' ? '请求 B 站超时' : `请求 B 站失败：${err.message}`;
    return { status: 'error', message: reason, list: [] };
  }

  let body;
  try {
    body = await response.json();
  } catch (err) {
    return {
      status: 'error',
      message: `B 站返回了非 JSON 内容（HTTP ${response.status}）`,
      list: []
    };
  }

  const code = body && typeof body.code === 'number' ? body.code : -1;
  if (code !== 0) {
    const message = (body && (body.message || body.msg)) || `B 站接口错误码 ${code}`;
    const hint = code === -101 || code === -400
      ? `${message}（Cookie 可能已失效，请在设置中重新粘贴）`
      : code === -352
        ? `${message}（触发风控，请稍后再试或调大刷新间隔）`
        : message;
    return { status: 'error', message: hint, code, list: [] };
  }

  const rawList = extractBiliLiveList(body);
  const list = rawList.map(normalizeBiliLiveItem).filter(Boolean);

  return {
    status: 'ok',
    list,
    total: list.length,
    fetchedAt: Date.now()
  };
}

async function handleBiliLive(req, res, query) {
  let config;
  try {
    config = await loadConfigFile();
  } catch (err) {
    sendJson(res, 500, { status: 'error', message: `读取配置失败：${err.message}`, list: [] });
    return;
  }

  const global = isPlainObject(config.global) ? config.global : {};
  const cookie = typeof global.bilibiliCookie === 'string' ? global.bilibiliCookie.trim() : '';
  const refreshSec = Number.isFinite(Number(global.bilibiliRefreshSec))
    ? Math.max(30, Math.round(Number(global.bilibiliRefreshSec)))
    : 120;

  if (!cookie) {
    sendJson(res, 200, { status: 'no_cookie', message: '尚未配置 B 站 Cookie', list: [] });
    return;
  }

  if (!hasSessData(cookie)) {
    sendJson(res, 200, {
      status: 'error',
      message: 'Cookie 中缺少 SESSDATA，请重新从浏览器复制完整 Cookie',
      list: []
    });
    return;
  }

  const force = query.get('force') === '1';
  const age = Date.now() - biliLiveCache.fetchedAt;
  if (!force && biliLiveCache.payload && age < refreshSec * 1000) {
    sendJson(res, 200, Object.assign({}, biliLiveCache.payload, {
      cached: true,
      ageSec: Math.floor(age / 1000)
    }));
    return;
  }

  const result = await fetchBiliLive(cookie);
  if (result.status === 'ok') {
    biliLiveCache.payload = result;
    biliLiveCache.fetchedAt = result.fetchedAt;
    log(`B 站直播已刷新：${result.total} 个在播`);
  } else {
    log(`B 站直播获取失败：${result.message}`);
  }

  sendJson(res, 200, Object.assign({ status: result.status, message: result.message, list: result.list }, {
    cached: false
  }));
}

/* B 站头像转发：绕开 hdslb.com 的 Referer 防盗链，并统一 https */
const AVATAR_MAX_BYTES = 1.5 * 1024 * 1024;
const AVATAR_HOST_RE = /(^|\.)hdslb\.com$/i;

async function handleBiliAvatar(req, res, query) {
  const target = absoluteUrl(query.get('url') || '');
  if (!target) {
    sendJson(res, 400, { ok: false, error: '缺少 url 参数' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'url 不是合法地址' });
    return;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    sendJson(res, 400, { ok: false, error: 'url 必须是 http(s) 地址' });
    return;
  }

  if (!AVATAR_HOST_RE.test(parsed.hostname)) {
    sendJson(res, 403, { ok: false, error: `只允许转发 B 站图片域名（*.hdslb.com），收到：${parsed.hostname}` });
    return;
  }

  let response;
  try {
    response = await fetch(parsed.href, {
      method: 'GET',
      headers: {
        'User-Agent': BILI_UA,
        Referer: 'https://live.bilibili.com/',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (err) {
    sendJson(res, 502, { ok: false, error: `拉取头像失败：${err.message}` });
    return;
  }

  if (!response.ok) {
    sendJson(res, 502, { ok: false, error: `上游返回 HTTP ${response.status}` });
    return;
  }

  let buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (err) {
    sendJson(res, 502, { ok: false, error: `读取头像数据失败：${err.message}` });
    return;
  }

  if (buffer.length > AVATAR_MAX_BYTES) {
    sendJson(res, 502, { ok: false, error: '头像体积超过 1.5 MB 上限' });
    return;
  }

  const contentType = String(response.headers.get('content-type') || '');
  if (!/^image\//i.test(contentType)) {
    sendJson(res, 502, { ok: false, error: `上游返回的不是图片（${contentType || '未知类型'}）` });
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(buffer.length),
    'Cache-Control': 'public, max-age=86400'
  });
  res.end(buffer);
}

/* ------------------------------------------------------------------ */
/* 网站图标：/api/favicon?url=<站点地址>                                */
/* 抓取优先级：页面声明的 apple-touch-icon → 常见图标路径 → 图标服务兜底   */
/* 结果同时进内存缓存与 data/favicon-cache 磁盘缓存，避免反复打目标站      */
/* ------------------------------------------------------------------ */

const FAVICON_CACHE_DIR = path.join(DATA_DIR, 'favicon-cache');
const FAVICON_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAVICON_MAX_BYTES = 1024 * 1024;
const FAVICON_HTML_MAX_BYTES = 512 * 1024;
const FAVICON_TIMEOUT_MS = 9000;
/** 内网地址用短超时：不可达时不该让页面空等整个公网超时。 */
const FAVICON_PRIVATE_TIMEOUT_MS = 2500;
const FAVICON_CACHE_MAX = 300;
const FAVICON_CONCURRENCY = 4;
/** 记住「已经确定没有图标」的站点，避免每次渲染都重走一遍抓取。 */
const FAVICON_MISS_TTL_MS = 6 * 60 * 60 * 1000;

/** url(origin) → { startedAt, promise } 合并同一站点的并发请求。 */
const faviconInflight = new Map();
/** origin → { method, buffer, contentType, fetchedAt } 或 { fetchedAt, miss: true } */
const faviconMemory = new Map();
let faviconActive = 0;
const faviconWaiters = [];

function faviconMemoryGet(origin) {
  const hit = faviconMemory.get(origin);
  if (!hit) return null;
  if (hit.miss) {
    if (Date.now() - hit.fetchedAt > FAVICON_MISS_TTL_MS) {
      faviconMemory.delete(origin);
      return null;
    }
    return hit;
  }
  if (Date.now() - hit.fetchedAt > FAVICON_TTL_MS) {
    faviconMemory.delete(origin);
    return null;
  }
  return hit;
}

function faviconMemorySet(origin, entry) {
  if (faviconMemory.size >= FAVICON_CACHE_MAX) {
    // 简单淘汰：删掉最早写入的一条
    const oldest = faviconMemory.keys().next();
    if (!oldest.done) faviconMemory.delete(oldest.value);
  }
  faviconMemory.set(origin, entry);
}

function faviconCachePaths(origin) {
  const key = crypto.createHash('sha1').update(origin).digest('hex');
  return {
    bin: path.join(FAVICON_CACHE_DIR, key + '.bin'),
    meta: path.join(FAVICON_CACHE_DIR, key + '.json')
  };
}

async function faviconDiskGet(origin) {
  const files = faviconCachePaths(origin);
  try {
    const [metaRaw, buffer] = await Promise.all([
      fsp.readFile(files.meta, 'utf8'),
      fsp.readFile(files.bin)
    ]);
    const meta = JSON.parse(metaRaw);
    if (!meta || !meta.contentType || !meta.fetchedAt) return null;
    if (Date.now() - meta.fetchedAt > FAVICON_TTL_MS) return null;
    if (!buffer || !buffer.length) return null;
    return { method: meta.method || '', buffer, contentType: meta.contentType, fetchedAt: meta.fetchedAt };
  } catch (err) {
    return null;
  }
}

async function faviconDiskSet(origin, entry) {
  const files = faviconCachePaths(origin);
  try {
    await fsp.mkdir(FAVICON_CACHE_DIR, { recursive: true });
    await fsp.writeFile(files.bin, entry.buffer);
    await fsp.writeFile(files.meta, JSON.stringify({
      origin: origin,
      method: entry.method,
      contentType: entry.contentType,
      fetchedAt: entry.fetchedAt
    }));
  } catch (err) {
    log(`图标磁盘缓存写入失败：${err.message}`);
  }
}

async function faviconAcquire() {
  if (faviconActive < FAVICON_CONCURRENCY) {
    faviconActive += 1;
    return;
  }
  await new Promise((resolve) => faviconWaiters.push(resolve));
  faviconActive += 1;
}

function faviconRelease() {
  faviconActive -= 1;
  const next = faviconWaiters.shift();
  if (next) next();
}

/** 限制单个响应体大小，避免目标站返回超大文件把内存打满。 */
async function readCapped(response, cap) {
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > cap) return null;
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      try { await reader.cancel(); } catch (err) { /* 忽略取消异常 */ }
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function faviconIsImage(contentType) {
  return /^image\//i.test(String(contentType || ''));
}

/** 嗅探图片魔数：部分站点 content-type 给成 octet-stream。 */
function faviconLooksLikeImage(buffer) {
  if (!buffer || buffer.length < 12) return false;
  const b = buffer;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  if (b.toString('ascii', 0, 4) === 'GIF8') return true; // GIF
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return true; // WEBP
  if (b.toString('ascii', 0, 4) === '<svg' || b.toString('utf8', 0, 200).indexOf('<svg') !== -1) return true;
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return true; // ICO
  return false;
}

function faviconGuessContentType(buffer) {
  if (!buffer || buffer.length < 12) return 'image/png';
  const b = buffer;
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01) return 'image/x-icon';
  if (b.toString('utf8', 0, 200).indexOf('<svg') !== -1) return 'image/svg+xml';
  return 'image/png';
}

/**
 * 抓取一个候选图标地址。成功返回 { buffer, contentType }；失败返回 null。
 * 不抛异常，单个候选失败不影响后面的兜底。
 */
async function faviconFetchCandidate(target, referer, timeoutMs) {
  let response;
  try {
    response = await fetch(target, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': BILI_UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        ...(referer ? { Referer: referer } : {})
      },
      signal: AbortSignal.timeout(timeoutMs || FAVICON_TIMEOUT_MS)
    });
  } catch (err) {
    return null;
  }
  if (!response.ok) return null;
  const contentType = String(response.headers.get('content-type') || '');
  // 站点 404 页/登录页常返回 200 + text/html，绝不能当成图标
  if (/^text\/html|^application\/xhtml/i.test(contentType)) return null;
  let buffer;
  try {
    buffer = await readCapped(response, FAVICON_MAX_BYTES);
  } catch (err) {
    return null;
  }
  if (!buffer || !buffer.length) return null;
  if (!faviconIsImage(contentType) && !faviconLooksLikeImage(buffer)) return null;
  // 兜底魔数判定为 SVG 时再确认不是整页 HTML（页面里内联 <svg> 很常见）
  if (!faviconIsImage(contentType) && /^\s*<(!doctype|html)/i.test(buffer.toString('utf8', 0, 64))) {
    return null;
  }
  return {
    buffer: buffer,
    contentType: faviconIsImage(contentType) ? contentType.split(';')[0].trim() : faviconGuessContentType(buffer)
  };
}

/** 私网 / 回环 / 链路本地地址：外部图标服务拿不到内网图标，只会回灰色占位图。 */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan')) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (host === '::1' || /^f[cde][0-9a-f]{2}:/i.test(host)) return true;
  return false;
}

/** 抓首页 HTML（必要时解 gzip/deflate/br），返回字符串；失败返回空串。 */
async function faviconFetchHtml(origin, timeoutMs) {
  let response;
  try {
    response = await fetch(origin + '/', {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': BILI_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(timeoutMs || FAVICON_TIMEOUT_MS)
    });
  } catch (err) {
    return '';
  }
  if (!response.ok) return '';
  const contentType = String(response.headers.get('content-type') || '');
  if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) return '';
  let buffer;
  try {
    buffer = await readCapped(response, FAVICON_HTML_MAX_BYTES);
  } catch (err) {
    return '';
  }
  if (!buffer || !buffer.length) return '';

  const encoding = String(response.headers.get('content-encoding') || '').toLowerCase();
  try {
    if (encoding.indexOf('br') !== -1) buffer = zlib.brotliDecompressSync(buffer);
    else if (encoding.indexOf('deflate') !== -1) buffer = zlib.inflateSync(buffer);
    else if (encoding.indexOf('gzip') !== -1) buffer = zlib.gunzipSync(buffer);
  } catch (err) {
    // 声明了压缩但内容没压缩（或截断）时，退回原始文本
  }
  return buffer.toString('utf8');
}

/** 从 HTML 里挑出最大尺寸的 icon 地址，apple-touch-icon 优先。 */
function faviconExtractFromHtml(html, origin) {
  const found = [];
  const linkRe = /<link\b[^>]*>/gi;
  let match;
  while ((match = linkRe.exec(html))) {
    const tag = match[0];
    const relMatch = /\brel\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!relMatch) continue;
    const rel = String(relMatch[2] || relMatch[3] || relMatch[4] || '').toLowerCase();
    if (rel.indexOf('icon') === -1) continue;
    const hrefMatch = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!hrefMatch) continue;
    const href = String(hrefMatch[2] || hrefMatch[3] || hrefMatch[4] || '').trim();
    if (!href || /^data:/i.test(href)) continue;

    let absolute;
    try {
      absolute = new URL(href, origin + '/').href;
    } catch (err) {
      continue;
    }

    const sizeMatch = /\bsizes\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const sizes = String(sizeMatch ? (sizeMatch[2] || sizeMatch[3] || sizeMatch[4] || '') : '');
    let weight = 0;
    if (rel.indexOf('apple-touch-icon') !== -1) weight += 1000;
    if (rel === 'icon' || rel === 'shortcut icon') weight += 200;
    const sizeNumbers = sizes.match(/\d+/g);
    if (sizeNumbers && sizeNumbers.length) {
      weight += Math.min(512, Math.max.apply(null, sizeNumbers.map(Number)));
    }
    // 带 sizes 的 apple-touch-icon（180×180 左右）最适合做高清图标
    found.push({ href: absolute, weight: weight });
  }
  found.sort((a, b) => b.weight - a.weight);
  const seen = new Set();
  return found
    .map((entry) => entry.href)
    .filter((href) => {
      if (seen.has(href)) return false;
      seen.add(href);
      return true;
    });
}

/** 真正的抓取流程：拿到就返回 { method, buffer, contentType }。 */
async function faviconResolve(origin) {
  // 内网/回环地址：直连通常秒失败，用更短的超时和更少的探测项，避免前端空等几十秒
  const host = new URL(origin).hostname;
  const privateHost = isPrivateHost(host);
  const timeout = privateHost ? FAVICON_PRIVATE_TIMEOUT_MS : FAVICON_TIMEOUT_MS;

  // 1) 读首页 <link rel="icon">，apple-touch-icon 优先
  const html = await faviconFetchHtml(origin, timeout);
  if (html) {
    const declared = faviconExtractFromHtml(html, origin);
    for (const href of declared.slice(0, privateHost ? 2 : 6)) {
      const hit = await faviconFetchCandidate(href, origin + '/', timeout);
      if (hit) return { method: 'html:' + href, buffer: hit.buffer, contentType: hit.contentType };
    }
  }

  // 2) 常见图标路径
  const conventional = privateHost
    ? ['/favicon.ico', '/apple-touch-icon.png']
    : ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/favicon.ico', '/favicon.png'];
  for (const suffix of conventional) {
    const hit = await faviconFetchCandidate(origin + suffix, origin + '/', timeout);
    if (hit) return { method: 'path:' + suffix, buffer: hit.buffer, contentType: hit.contentType };
  }

  // 3) 图标服务兜底（国内源优先，再退海外；任一成功即用）
  //    私网/回环地址不走外部服务：它们只会拿到灰色占位图，反而盖住前端首字图标
  if (privateHost) return null;

  const services = [
    'https://favicon.im/' + encodeURIComponent(host) + '?larger=true',
    'https://api.iowen.cn/favicon/' + encodeURIComponent(host) + '.png',
    'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(host) + '.ico',
    'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=128'
  ];
  for (const target of services) {
    const hit = await faviconFetchCandidate(target, '');
    if (hit) return { method: 'service:' + target, buffer: hit.buffer, contentType: hit.contentType };
  }

  return null;
}

/** 对外入口：内存 → 磁盘 → 抓取，任一环节命中即返回。 */
function faviconFor(origin) {
  const memoryHit = faviconMemoryGet(origin);
  if (memoryHit) {
    if (memoryHit.miss) return Promise.resolve(null);
    return Promise.resolve({
      buffer: memoryHit.buffer,
      contentType: memoryHit.contentType
    });
  }

  const running = faviconInflight.get(origin);
  if (running) return running.promise;

  const promise = (async () => {
    const diskHit = await faviconDiskGet(origin);
    if (diskHit) {
      faviconMemorySet(origin, diskHit);
      return { buffer: diskHit.buffer, contentType: diskHit.contentType };
    }

    await faviconAcquire();
    let resolved;
    try {
      resolved = await faviconResolve(origin);
    } catch (err) {
      log(`抓取网站图标失败（${origin}）：${err.message}`);
      resolved = null;
    } finally {
      faviconRelease();
    }

    if (!resolved) {
      faviconMemorySet(origin, { miss: true, fetchedAt: Date.now() });
      return null;
    }

    const entry = {
      method: resolved.method,
      buffer: resolved.buffer,
      contentType: resolved.contentType,
      fetchedAt: Date.now()
    };
    faviconMemorySet(origin, entry);
    await faviconDiskSet(origin, entry);
    return { buffer: entry.buffer, contentType: entry.contentType };
  })();

  faviconInflight.set(origin, { promise: promise });
  promise.finally(() => {
    const current = faviconInflight.get(origin);
    if (current && current.promise === promise) faviconInflight.delete(origin);
  });
  return promise;
}

async function handleFavicon(req, res, query) {
  const raw = String(query.get('url') || '').trim();
  if (!raw) {
    sendJson(res, 400, { ok: false, error: '缺少 url 参数' });
    return;
  }

  // 允许直接传站点地址，也允许传裸域名（补 https://）
  let parsed;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'url 不是合法地址' });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    sendJson(res, 400, { ok: false, error: 'url 必须是 http(s) 地址' });
    return;
  }

  const origin = parsed.origin;
  const result = await faviconFor(origin);
  if (!result) {
    // 让浏览器可以短时间复用「没有图标」的结论，但仍会再次尝试
    res.writeHead(404, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=600'
    });
    res.end(JSON.stringify({ ok: false, error: '未能获取该站点图标' }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': result.contentType || 'image/png',
    'Content-Length': String(result.buffer.length),
    // 图标按周缓存，改站点图标后最多一周刷新
    'Cache-Control': 'public, max-age=604800',
    'X-Favicon-Origin': origin
  });
  res.end(result.buffer);
}

/* ------------------------------------------------------------------ */
/* 天气代理：Open-Meteo（免 Key），内存缓存 30 分钟                      */
/* ------------------------------------------------------------------ */

const WEATHER_TTL_MS = 30 * 60 * 1000;
/**
 * v25：趋势图取数窗口。past_days 取满 7 天（趋势范围最大档是前 7 后 7），
 * forecast_days = 今天 + 未来 7 天。两段合起来一次请求拿完，不多打上游。
 */
const WEATHER_PAST_DAYS = 7;
const WEATHER_FORECAST_DAYS = 8;
/**
 * 过期缓存的兜底期：上游抖动时宁可继续显示几小时前的天气，也不要让卡片
 * 头部整块变成「读取失败」。超过这个时长才彻底作废。
 */
const WEATHER_STALE_MAX_MS = 24 * 60 * 60 * 1000;
const weatherCache = new Map();
const WEATHER_CACHE_MAX = 60;
/** 同一城市的并发请求合并成一次上游往返（首屏 + 手动刷新会同时打过来）。 */
const weatherInflight = new Map();

/**
 * 地理编码结果（城市名 → 经纬度）几乎不变：进程内长期缓存并落盘，
 * 重启后也不必再查一次。这是天气链路上最慢的一跳。
 */
const GEO_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GEO_CACHE_MAX = 200;
const GEO_CACHE_FILE = path.join(DATA_DIR, 'weather-geo-cache.json');
/**
 * 地理编码单独用更短的超时 + 多次重试：首次 TLS 握手偶发卡到 10s 以上，
 * 用 12s 的单次超时会把整张天气卡一起拖死。
 */
const GEO_TIMEOUT_MS = 5000;
const GEO_ATTEMPTS = 3;
/** 地理编码找不到城市时，记住这个结论一小段时间，避免每次刷新都白跑一趟。 */
const GEO_MISS_TTL_MS = 10 * 60 * 1000;

const geoCache = new Map();
let geoCacheWriteTimer = null;
let geoCacheWriting = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** WMO 天气码 → 中文描述 + 图标。 */
const WEATHER_CODES = {
  0: ['晴', '☀️'],
  1: ['晴间多云', '🌤️'],
  2: ['多云', '⛅'],
  3: ['阴', '☁️'],
  45: ['雾', '🌫️'],
  48: ['霜雾', '🌫️'],
  51: ['小毛毛雨', '🌦️'],
  53: ['毛毛雨', '🌦️'],
  55: ['大毛毛雨', '🌦️'],
  56: ['冻毛毛雨', '🌧️'],
  57: ['强冻毛毛雨', '🌧️'],
  61: ['小雨', '🌧️'],
  63: ['中雨', '🌧️'],
  65: ['大雨', '🌧️'],
  66: ['冻雨', '🌧️'],
  67: ['强冻雨', '🌧️'],
  71: ['小雪', '🌨️'],
  73: ['中雪', '🌨️'],
  75: ['大雪', '🌨️'],
  77: ['雪粒', '🌨️'],
  80: ['阵雨', '🌦️'],
  81: ['中阵雨', '🌧️'],
  82: ['强阵雨', '⛈️'],
  85: ['阵雪', '🌨️'],
  86: ['强阵雪', '🌨️'],
  95: ['雷阵雨', '⛈️'],
  96: ['雷阵雨伴冰雹', '⛈️'],
  99: ['强雷暴伴冰雹', '⛈️']
};

function describeWeather(code) {
  const pair = WEATHER_CODES[code];
  return pair ? { text: pair[0], icon: pair[1] } : { text: '未知', icon: '🌡️' };
}

function weatherCacheGet(key) {
  const hit = weatherCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > WEATHER_TTL_MS) {
    weatherCache.delete(key);
    return null;
  }
  return hit.payload;
}

function weatherCacheSet(key, payload) {
  if (weatherCache.size >= WEATHER_CACHE_MAX) {
    const oldest = weatherCache.keys().next();
    if (!oldest.done) weatherCache.delete(oldest.value);
  }
  weatherCache.set(key, { at: Date.now(), payload });
}

/**
 * 拿缓存里的旧数据（已过期但还没到 WEATHER_STALE_MAX_MS）。
 * 上游失败时用它顶上，前端仍显示上一次成功的城市/温度/图标。
 */
function weatherCacheGetStale(key) {
  const hit = weatherCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > WEATHER_STALE_MAX_MS) return null;
  return hit.payload;
}

/* ---------------- 地理编码缓存：进程内 + 磁盘双层 ---------------- */

function geoCacheGet(key) {
  const hit = geoCache.get(key);
  if (!hit) return null;
  const ttl = hit.place ? GEO_CACHE_TTL_MS : GEO_MISS_TTL_MS;
  if (Date.now() - hit.at > ttl) {
    geoCache.delete(key);
    return null;
  }
  return hit;
}

function geoCacheSet(key, place) {
  if (geoCache.size >= GEO_CACHE_MAX) {
    const oldest = geoCache.keys().next();
    if (!oldest.done) geoCache.delete(oldest.value);
  }
  geoCache.set(key, { at: Date.now(), place: place || null });
  scheduleGeoCacheFlush();
}

/** 落盘节流：地理编码结果很少变化，攒够 2 秒再写一次即可。 */
function scheduleGeoCacheFlush() {
  if (geoCacheWriteTimer) return;
  geoCacheWriteTimer = setTimeout(() => {
    geoCacheWriteTimer = null;
    flushGeoCache();
  }, 2000);
  if (typeof geoCacheWriteTimer.unref === 'function') geoCacheWriteTimer.unref();
}

async function flushGeoCache() {
  if (geoCacheWriting) return;
  geoCacheWriting = true;
  try {
    const entries = {};
    geoCache.forEach((hit, key) => {
      if (!hit.place) return; // 只落盘找到的坐标，找不到的结论不持久化
      entries[key] = hit.place;
    });
    await fsp.writeFile(GEO_CACHE_FILE, JSON.stringify({ v: 1, entries }), 'utf8');
  } catch (err) {
    log(`写入天气地理缓存失败：${err.message}`);
  } finally {
    geoCacheWriting = false;
  }
}

/** 启动时装载上次落盘的地理编码结果；文件缺失或损坏都不影响启动。 */
async function loadGeoCacheFile() {
  try {
    const raw = await fsp.readFile(GEO_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const entries = parsed && isPlainObject(parsed.entries) ? parsed.entries : null;
    if (!entries) return;
    const now = Date.now();
    Object.keys(entries).forEach((key) => {
      const place = entries[key];
      if (!isPlainObject(place) || !Number.isFinite(Number(place.latitude))) return;
      geoCache.set(key, { at: now, place });
    });
    log(`已装载 ${geoCache.size} 条天气城市坐标缓存`);
  } catch (err) {
    if (err && err.code !== 'ENOENT') log(`读取天气地理缓存失败：${err.message}`);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { 'User-Agent': BILI_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs || UPSTREAM_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`上游返回 HTTP ${response.status}`);
  return response.json();
}

/**
 * 查城市坐标，命中缓存直接返回。
 * 未命中时用较短超时重试 GEO_ATTEMPTS 次：首次 TLS 握手偶发卡住十几秒，
 * 与其等一个 12s 的超时，不如掐断重试一次（第二次通常只剩几百毫秒）。
 */
async function resolvePlace(city, key) {
  const cached = geoCacheGet(key);
  if (cached) return cached.place;

  const geoUrl =
    'https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=' +
    encodeURIComponent(city);

  let lastError = null;
  for (let attempt = 0; attempt < GEO_ATTEMPTS; attempt += 1) {
    try {
      const geo = await fetchJsonWithTimeout(geoUrl, GEO_TIMEOUT_MS);
      const place = geo && Array.isArray(geo.results) ? geo.results[0] : null;
      geoCacheSet(key, place || null);
      return place;
    } catch (err) {
      lastError = err;
      if (attempt < GEO_ATTEMPTS - 1) await delay(300 * (attempt + 1));
    }
  }
  throw lastError || new Error('城市查询失败');
}

/** 组装对外 error 文案：区分「查不到城市」（配置问题）与「上游抖动」（网络问题）。 */
function weatherGeoError(city, err) {
  const reason = err && err.name === 'TimeoutError' ? '上游超时' : (err && err.message) || '网络异常';
  return `查询城市「${city}」失败：${reason}`;
}

async function buildWeather(city, key) {
  let place;
  try {
    place = await resolvePlace(city, key);
  } catch (err) {
    return { ok: false, error: weatherGeoError(city, err) };
  }

  if (!place) {
    return { ok: false, error: `找不到城市「${city}」，换个写法试试（如 北京 / Shanghai）` };
  }

  const forecastUrl =
    'https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(place.latitude) +
    '&longitude=' + encodeURIComponent(place.longitude) +
    '&current=temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,' +
      'wind_speed_10m,wind_direction_10m,visibility' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    // v8：单城市卡片要展示未来 3~4 天，拿满 5 天（含今天）再顺手截断
    // v25：再往前多取 7 天，供「过去–今日–未来」趋势折线图对比
    '&timezone=auto&past_days=' + WEATHER_PAST_DAYS + '&forecast_days=' + WEATHER_FORECAST_DAYS;

  let forecast;
  try {
    // 预报接口也偶发慢握手：8s 超时先掐断重试一次，比干等 12s 更稳
    try {
      forecast = await fetchJsonWithTimeout(forecastUrl, 8000);
    } catch (firstErr) {
      await delay(300);
      forecast = await fetchJsonWithTimeout(forecastUrl, 8000);
    }
  } catch (err) {
    return { ok: false, error: `获取天气失败：${err.message}` };
  }

  const current = isPlainObject(forecast) && isPlainObject(forecast.current) ? forecast.current : null;
  if (!current) return { ok: false, error: '天气接口返回结构异常' };

  const code = Number(current.weather_code);
  const detail = describeWeather(code);
  const daily = isPlainObject(forecast) && isPlainObject(forecast.daily) ? forecast.daily : null;
  const days = [];

  /** v25：把 daily 的第 index 天整理成统一结构，历史段与预报段共用。 */
  const readDay = (index) => {
    const dayCode = Number(Array.isArray(daily.weather_code) ? daily.weather_code[index] : NaN);
    const dayDetail = describeWeather(dayCode);
    const popRaw = Array.isArray(daily.precipitation_probability_max)
      ? Number(daily.precipitation_probability_max[index])
      : NaN;
    const maxRaw = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[index] : null;
    const minRaw = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[index] : null;
    return {
      date: String(daily.time[index]),
      code: dayCode,
      text: dayDetail.text,
      icon: dayDetail.icon,
      max: maxRaw === null || maxRaw === undefined ? null : Number(maxRaw),
      min: minRaw === null || minRaw === undefined ? null : Number(minRaw),
      pop: Number.isFinite(popRaw) ? popRaw : null
    };
  };

  // v25：past_days 把过去 N 天排在数组最前面，因此今天的下标就是 WEATHER_PAST_DAYS。
  // 取不到这个下标（上游结构变化 / 只返回预报）时按 0 兜底，行为退化成旧版。
  let todayIndex = WEATHER_PAST_DAYS;
  if (daily && Array.isArray(daily.time)) {
    if (todayIndex >= daily.time.length) todayIndex = 0;
  } else {
    todayIndex = 0;
  }

  if (daily && Array.isArray(daily.time)) {
    // 今日起 5 天（今天 + 未来 4 天），前端单城市卡片展示未来 3~4 天
    daily.time.slice(todayIndex, todayIndex + 5).forEach((date, offset) => {
      days.push(readDay(todayIndex + offset));
    });
  }

  // 今日高低温：daily 的「今天」项（forecast_days 含当天）
  const today = days.length ? days[0] : null;

  /**
   * v25：趋势对比数据。past 为过去最多 7 天（升序、不含今天），
   * forecast 为今天起最多 8 天（升序、第 0 项是今天）。
   * 任何一段缺失都留空数组，前端据此优雅降级为不画折线图。
   */
  const trend = { past: [], forecast: [] };
  if (daily && Array.isArray(daily.time) && daily.time.length) {
    for (let i = 0; i < todayIndex; i += 1) {
      const entry = readDay(i);
      if (Number.isFinite(entry.max) || Number.isFinite(entry.min)) trend.past.push(entry);
    }
    // 只留最近 7 天，避免上游 past_days 变多时把图撑爆
    trend.past = trend.past.slice(-7);
    const futureEnd = Math.min(daily.time.length, todayIndex + 8);
    for (let i = todayIndex; i < futureEnd; i += 1) {
      const entry = readDay(i);
      if (Number.isFinite(entry.max) || Number.isFinite(entry.min)) trend.forecast.push(entry);
    }
  }

  return {
    ok: true,
    city: place.name || city,
    region: [place.admin1, place.country].filter(Boolean).join(' · '),
    latitude: place.latitude,
    longitude: place.longitude,
    temperature: Number(current.temperature_2m),
    apparent: Number(current.apparent_temperature),
    humidity: Number(current.relative_humidity_2m),
    wind: Number(current.wind_speed_10m),
    windDir: Number.isFinite(Number(current.wind_direction_10m)) ? Number(current.wind_direction_10m) : null,
    // Open-Meteo 的能见度单位是米，前端按公里展示
    visibility: Number.isFinite(Number(current.visibility)) ? Number(current.visibility) : null,
    todayMax: today && Number.isFinite(today.max) ? today.max : null,
    todayMin: today && Number.isFinite(today.min) ? today.min : null,
    todayPop: today && Number.isFinite(today.pop) ? today.pop : null,
    code,
    text: detail.text,
    icon: detail.icon,
    daily: days,
    // v25：过去–今日–未来趋势对比（旧缓存没有这个字段，前端会自动不画图）
    trend: trend,
    fetchedAt: Date.now()
  };
}

async function handleWeather(req, res, query) {
  const raw = (query.get('city') || '').trim();
  if (!raw) {
    sendJson(res, 400, { ok: false, error: '缺少 city 参数' });
    return;
  }
  if (raw.length > 40) {
    sendJson(res, 400, { ok: false, error: 'city 过长' });
    return;
  }

  const key = raw.toLowerCase();
  const force = query.get('force') === '1';
  if (!force) {
    const cached = weatherCacheGet(key);
    if (cached) {
      sendJson(res, 200, Object.assign({}, cached, { cached: true }));
      return;
    }
  }

  // 同一城市的并发请求（首屏 load + 手动刷新 + 另一台设备）合并成一次上游往返，
  // 谁都不必再排队等第二趟慢握手。
  let task = weatherInflight.get(key);
  if (!task) {
    task = buildWeather(raw, key)
      .then((payload) => {
        if (payload.ok) weatherCacheSet(key, payload);
        return payload;
      })
      .finally(() => {
        weatherInflight.delete(key);
      });
    weatherInflight.set(key, task);
  }

  const payload = await task;
  if (payload.ok) {
    sendJson(res, 200, Object.assign({ cached: false }, payload));
    return;
  }

  // 上游抖了：还有未过兜底期的旧数据就照常返回（标记 stale），
  // 让前端头部继续显示上次成功的城市 / 图标 / 温度，而不是整块变成失败文案。
  const stale = weatherCacheGetStale(key);
  if (stale) {
    log(`天气上游失败，回退旧数据：city=${raw} reason=${payload.error}`);
    sendJson(res, 200, Object.assign({}, stale, { cached: true, stale: true, staleReason: payload.error }));
    return;
  }

  sendJson(res, 200, Object.assign({ cached: false }, payload));
}

/**
 * v22：万能请求的内网判定（与壁纸代理那两处 isPrivateHost 同名不同实现，独立命名避免误改）。
 * 默认拦截全部私网 / 回环 / 链路本地地址，只有命中 global.trustedLocalHosts 才放行。
 */
function isPrivateTargetHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan')) return true;
  if (host === '::1' || host === '0.0.0.0') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  return false;
}

/** 目标主机是否命中 global.trustedLocalHosts（按 host:port 精确匹配，或只写 host 匹配任意端口）。 */
function isTrustedLocalHost(parsedUrl, config) {
  const hosts = config && config.global && Array.isArray(config.global.trustedLocalHosts)
    ? config.global.trustedLocalHosts
    : [];
  if (!hosts.length) return false;
  const hostname = String(parsedUrl.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  const port = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
  const withPort = hostname + ':' + port;
  return hosts.some((entry) => {
    const value = String(entry || '').toLowerCase();
    if (!value) return false;
    if (value === withPort) return true;
    // 只写 host 时放行该主机的任意端口
    return value === hostname;
  });
}

/**
 * v22：把 {{SECRET_KEY}} 占位符替换成 global.secrets 里的真实值。
 * 只为「通用请求」服务：值只进上游请求，永远不会下发给前端。
 */
function expandSecretPlaceholders(text, config) {
  const value = typeof text === 'string' ? text : '';
  if (!value || value.indexOf('{{') === -1) return value;
  const secrets = config && config.global && isPlainObject(config.global.secrets)
    ? config.global.secrets
    : {};
  return value.replace(/\{\{\s*([A-Za-z0-9_]{1,64})\s*\}\}/g, (match, key) => {
    const secret = secrets[key];
    return typeof secret === 'string' ? secret : match;
  });
}

async function handleProxy(req, res) {
  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { ok: false, error: err.message || '读取请求体失败' });
    return;
  }

  let payload;
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    sendJson(res, 400, { ok: false, error: `JSON 解析失败：${err.message}` });
    return;
  }

  const targetUrl = isPlainObject(payload) ? payload.targetUrl : '';
  if (!isHttpUrl(targetUrl)) {
    sendJson(res, 400, { ok: false, error: 'targetUrl 必须是合法的 http(s) 地址' });
    return;
  }

  // v22：读取配置，用于「信任主机白名单」与「占位符密钥」；读不到就按最严格策略走
  let proxyConfig = null;
  try {
    proxyConfig = await loadConfigFile();
  } catch (err) {
    log(`读取配置失败（万能请求按无白名单处理）：${err.message}`);
  }

  // 内网地址默认继续全拦，只有用户在 global.trustedLocalHosts 显式登记才放行
  try {
    const parsedTarget = new URL(targetUrl);
    if (isPrivateTargetHost(parsedTarget.hostname) && !isTrustedLocalHost(parsedTarget, proxyConfig)) {
      sendJson(res, 403, {
        ok: false,
        error: '不允许访问本机或私网地址；如确需访问，请在设置 → 全局 → 信任主机里登记该地址'
      });
      return;
    }
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'targetUrl 解析失败' });
    return;
  }

  // 方法白名单：万能请求组件需要 POST/PUT 触发脚本，仍限制在常见动词内
  const rawMethod = isPlainObject(payload) && typeof payload.method === 'string'
    ? payload.method.trim().toUpperCase()
    : 'GET';
  const method = PROXY_METHODS.has(rawMethod) ? rawMethod : 'GET';

  const headers = {
    'User-Agent': BILI_UA,
    Accept: 'application/json, text/plain, */*'
  };
  const extraHeaders = isPlainObject(payload) && isPlainObject(payload.headers) ? payload.headers : null;
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach((key) => {
      const value = extraHeaders[key];
      if (typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(key)) {
        headers[key] = value.slice(0, 1024);
      }
    });
  }

  // 请求体：字符串原样发送，对象/数组序列化成 JSON
  let bodyText = '';
  if (method !== 'GET' && method !== 'HEAD' && isPlainObject(payload)) {
    const rawBody = payload.body;
    if (typeof rawBody === 'string') {
      bodyText = rawBody;
    } else if (rawBody !== undefined && rawBody !== null) {
      try {
        bodyText = JSON.stringify(rawBody);
      } catch (err) {
        bodyText = '';
      }
    }
    if (bodyText) {
      const hasType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
      if (!hasType) headers['Content-Type'] = 'application/json; charset=utf-8';
    }
  }

  // v22：占位符密钥只在服务端展开——{{SECRET_KEY}} → global.secrets 真实值。
  // 前端/浏览器永远只看到占位符，真实密钥不会被下发。
  Object.keys(headers).forEach((key) => {
    if (typeof headers[key] === 'string' && headers[key].indexOf('{{') !== -1) {
      headers[key] = expandSecretPlaceholders(headers[key], proxyConfig);
    }
  });
  if (bodyText && bodyText.indexOf('{{') !== -1) {
    bodyText = expandSecretPlaceholders(bodyText, proxyConfig);
  }

  let response;
  try {
    response = await fetch(targetUrl, {
      method,
      headers,
      body: bodyText || undefined,
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (err) {
    const reason = err && err.name === 'TimeoutError' ? '上游请求超时' : `上游请求失败：${err.message}`;
    sendJson(res, 200, { ok: false, error: reason });
    return;
  }

  let text;
  try {
    text = await response.text();
  } catch (err) {
    sendJson(res, 200, { ok: false, error: `读取上游响应失败：${err.message}` });
    return;
  }

  if (Buffer.byteLength(text, 'utf8') > PROXY_MAX_BYTES) {
    sendJson(res, 200, { ok: false, error: '上游响应超过 2 MB 上限' });
    return;
  }

  const contentType = String(response.headers.get('content-type') || '');
  let data = text;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = text;
    }
  }

  sendJson(res, 200, {
    ok: response.ok,
    status: response.status,
    method,
    contentType,
    data
  });
}

/* ------------------------------------------------------------------ */
/* 网页嵌入穿墙代理：GET /api/embed?url=<encodedUrl>                    */
/* 目标：让「拒绝被 iframe 嵌入」的站点也能放进卡片。                    */
/*   - 后端代取页面，剥掉 x-frame-options / content-security-policy 等   */
/*     会触发浏览器拒绝嵌入的响应头；                                    */
/*   - text/html 自动注入 <base>，让相对路径的 CSS/JS/图片仍能命中原站； */
/*   - 兼容 gzip / deflate / br 解压与非 UTF-8 charset 解码。            */
/* ------------------------------------------------------------------ */

const EMBED_MAX_BYTES = 6 * 1024 * 1024;
const EMBED_TIMEOUT_MS = 15000;
/** 明确禁止透传的响应头（与下面的白名单双保险）。 */
const EMBED_STRIP_HEADERS = new Set([
  'x-frame-options',
  'frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'set-cookie',
  'set-cookie2',
  'strict-transport-security',
  'clear-site-data',
  'report-to',
  'reporting-endpoints',
  'nel'
]);

/** HTML 属性转义，避免注入的 base 地址破坏标签结构。 */
function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 按上游 content-encoding 解压；已被 fetch 自动解压时原样返回。 */
function decompressBody(buffer, encodingHeader) {
  const encoding = String(encodingHeader || '').toLowerCase().trim();
  if (!buffer || !buffer.length) return buffer;
  if (!encoding || encoding === 'identity') return buffer;

  const attempts = [];
  if (encoding.indexOf('br') !== -1) attempts.push(() => zlib.brotliDecompressSync(buffer));
  if (encoding.indexOf('gzip') !== -1) attempts.push(() => zlib.gunzipSync(buffer));
  if (encoding.indexOf('deflate') !== -1) {
    attempts.push(() => zlib.inflateSync(buffer));
    attempts.push(() => zlib.inflateRawSync(buffer));
  }
  // undici 默认会自动解压并保留 content-encoding 头，这里解压失败即视为明文
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      return attempts[i]();
    } catch (err) {
      /* 换下一种算法继续尝试 */
    }
  }
  return buffer;
}

/** 依据 content-type 的 charset 解码，兼容 GBK/GB2312 等老站点。 */
function decodeBodyText(buffer, contentType) {
  const match = /charset\s*=\s*["']?([\w-]+)/i.exec(String(contentType || ''));
  const declared = match ? match[1].trim().toLowerCase() : '';
  const candidates = [];
  if (declared === 'gb2312' || declared === 'gb_2312') candidates.push('gbk');
  if (declared) candidates.push(declared);
  candidates.push('utf-8');

  for (let i = 0; i < candidates.length; i += 1) {
    try {
      return new TextDecoder(candidates[i], { fatal: false }).decode(buffer);
    } catch (err) {
      /* 当前运行时没有该编码，换下一个 */
    }
  }
  return buffer.toString('utf8');
}

/** 取目标 URL 所在目录，作为注入 <base> 的 href。 */
function embedBaseHref(finalUrl) {
  try {
    const parsed = new URL(finalUrl);
    const dir = parsed.pathname.replace(/[^/]*$/, '');
    return parsed.origin + (dir || '/');
  } catch (err) {
    return finalUrl;
  }
}

/**
 * 往 HTML 里注入 <base>。
 * 已存在的 <base> 必须先移除：HTML 规范只认第一个 base，旧 base 会抢先命中。
 * 同时清掉 meta 形式的 CSP，它会以同样的理由拦下嵌入。
 */
function injectEmbedBase(html, baseHref) {
  const baseTag = '<base href="' + escapeHtmlAttr(baseHref) + '">';
  let out = String(html);
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');

  const headMatch = /<head\b[^>]*>/i.exec(out);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return out.slice(0, at) + baseTag + out.slice(at);
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(out);
  if (htmlMatch) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return out.slice(0, at) + '<head>' + baseTag + '</head>' + out.slice(at);
  }
  // 既无 <head> 也无 <html>：<base> 必须排在 doctype 之后，否则整段文档结构失效
  const doctypeMatch = /^\s*<!doctype\b[^>]*>/i.exec(out);
  if (doctypeMatch) {
    const at = doctypeMatch.index + doctypeMatch[0].length;
    return out.slice(0, at) + baseTag + out.slice(at);
  }
  return baseTag + out;
}

/** 没有 content-type 时，靠前 1KB 内容判断是不是 HTML。 */
function looksLikeHtml(buffer) {
  const head = buffer.slice(0, 1024).toString('latin1').toLowerCase();
  return head.indexOf('<html') !== -1 || head.indexOf('<!doctype html') !== -1;
}

/** 代理自身的错误页：直接渲染在 iframe 里，比 JSON 更直观。 */
function sendEmbedError(res, status, message) {
  const body = Buffer.from(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<title>嵌入失败</title><style>' +
      'html,body{height:100%;margin:0;font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;}' +
      'body{display:flex;align-items:center;justify-content:center;padding:16px;background:#0f1115;color:#e6e8ee;}' +
      'div{max-width:100%;text-align:center;}b{display:block;margin-bottom:6px;font-size:15px;color:#ff8f8f;}' +
      'span{color:#9aa3b2;word-break:break-all;}</style></head><body><div>' +
      '<b>嵌墙代理未能取回页面</b><span>' + escapeHtmlAttr(message) + '</span>' +
      '</div></body></html>',
    'utf8'
  );
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Embed-Proxy': 'error'
  });
  res.end(body);
}

async function handleEmbed(req, res, searchParams) {
  const target = String(searchParams.get('url') || '').trim();
  if (!isHttpUrl(target)) {
    sendEmbedError(res, 400, 'url 参数必须是合法的 http(s) 地址');
    return;
  }

  let upstream;
  try {
    upstream = await fetch(target, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': BILI_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br'
      },
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
    });
  } catch (err) {
    const reason = err && err.name === 'TimeoutError' ? '目标站点响应超时' : `目标站点请求失败：${err.message}`;
    sendEmbedError(res, 502, reason);
    return;
  }

  let rawBuffer;
  try {
    rawBuffer = Buffer.from(await upstream.arrayBuffer());
  } catch (err) {
    sendEmbedError(res, 502, '读取目标页面失败：' + err.message);
    return;
  }

  if (rawBuffer.length > EMBED_MAX_BYTES) {
    sendEmbedError(res, 502, '目标页面超过 6 MB 上限，已放弃注入');
    return;
  }

  const upstreamType = String(upstream.headers.get('content-type') || '');
  const bodyBuffer = decompressBody(rawBuffer, upstream.headers.get('content-encoding'));
  const isHtml =
    /text\/html|application\/xhtml\+xml/i.test(upstreamType) ||
    (!upstreamType && looksLikeHtml(bodyBuffer));

  let payload;
  if (isHtml) {
    const decoded = decodeBodyText(bodyBuffer, upstreamType);
    // 用重定向后的最终地址算目录，否则 JS 跳转过的站点相对路径会指错
    const baseHref = embedBaseHref(upstream.url || target);
    payload = Buffer.from(injectEmbedBase(decoded, baseHref), 'utf8');
  } else {
    payload = bodyBuffer;
  }

  // 响应头走白名单，天然不会漏出 x-frame-options / CSP 之类
  const headers = {
    'Content-Type': isHtml ? 'text/html; charset=utf-8' : upstreamType || 'application/octet-stream',
    'Content-Length': String(payload.length),
    'Cache-Control': 'no-store',
    'X-Embed-Proxy': '1',
    'Referrer-Policy': 'no-referrer'
  };
  EMBED_STRIP_HEADERS.forEach((name) => {
    delete headers[name];
  });

  res.writeHead(upstream.status >= 200 && upstream.status < 300 ? 200 : upstream.status, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

/* ------------------------------------------------------------------ */
/* RSS / Atom 订阅聚合：原生正则解析，内存缓存 15 分钟                   */
/* ------------------------------------------------------------------ */

const RSS_TTL_MS = 15 * 60 * 1000;
const RSS_CACHE_MAX = 50;
const RSS_MAX_BYTES = 4 * 1024 * 1024;
const rssCache = new Map();

/** 把 XML 实体还原成普通文本。 */
function xmlUnescape(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, code) => {
    if (code === 'amp') return '&';
    if (code === 'lt') return '<';
    if (code === 'gt') return '>';
    if (code === 'quot') return '"';
    if (code === 'apos') return "'";
    if (code.charCodeAt(0) === 35) {
      const hex = code[1] === 'x' || code[1] === 'X';
      const num = hex ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (Number.isFinite(num)) {
        try {
          return String.fromCodePoint(num);
        } catch (err) {
          return match;
        }
      }
    }
    return match;
  });
}

/** 去掉 CDATA 包装与标签，压平空白。 */
function xmlClean(raw) {
  if (raw === undefined || raw === null) return '';
  const text = String(raw)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return xmlUnescape(text).trim();
}

/** 在单条<item>/<entry>里按候选标签名取文本，容忍命名空间前缀。 */
function xmlPick(block, names) {
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    const re = new RegExp(
      '<(?:[\\w.-]+:)?' + name + '\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?' + name + '>',
      'i'
    );
    const match = re.exec(block);
    if (match) {
      const value = xmlClean(match[1]);
      if (value) return value;
    }
  }
  return '';
}

/** Atom 的跳转地址放在 <link href="...">，优先 rel="alternate"。 */
function xmlPickLink(block) {
  const re = /<(?:[\w.-]+:)?link\b([^>]*)>/gi;
  let fallback = '';
  let match = re.exec(block);
  while (match) {
    const attrs = match[1] || '';
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (href) {
      const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const relValue = rel ? rel[1].toLowerCase() : '';
      if (!relValue || relValue === 'alternate') {
        if (relValue === 'alternate') return xmlUnescape(href[1]).trim();
        if (!fallback) fallback = xmlUnescape(href[1]).trim();
      }
    }
    match = re.exec(block);
  }
  return fallback;
}

/**
 * 频道级跳转地址：先剥掉所有 item/entry，只在「频道骨架」里找。
 * 这样 RSS 2.0 的 <channel><link> 与 Atom 的 feed 级 <link href> 都不会被
 * 第一条 item 里同名的标签抢先命中；找不到时返回空串。
 */
function feedChannelLink(xml, isAtom) {
  const skeleton = String(xml || '').replace(/<(item|entry)\b[\s\S]*?<\/\1>/gi, ' ');
  const raw = isAtom ? xmlPickLink(skeleton) : xmlPick(skeleton, ['link']);
  const value = String(raw || '').trim();
  return /^https?:\/\//i.test(value) ? value.slice(0, 2048) : '';
}

/** 把 pubDate / updated 归一成 ISO 字符串，解析失败时原样保留。 */
function normalizeFeedDate(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) return value.slice(0, 80);
  return new Date(ts).toISOString();
}

function parseFeedXml(xml, limit) {
  const isAtom = /<feed\b/i.test(xml);
  const feedTitle = xmlPick(xml, ['title']) || '';
  const blockRe = isAtom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi;
  const blocks = xml.match(blockRe) || [];
  const items = [];
  // 频道级兜底：条目自身没给跳转地址时（feed-craft 等只发标题的渠道），
  // 退回订阅源首页，避免卡片上出现点不动的死条目。
  const channelLink = feedChannelLink(xml, isAtom);

  for (let i = 0; i < blocks.length && items.length < limit; i += 1) {
    const block = blocks[i];
    const title = xmlPick(block, ['title']);
    let link = isAtom ? xmlPickLink(block) : xmlPick(block, ['link']);
    if (!link) link = xmlPick(block, ['guid', 'id']);
    if (link && !/^https?:\/\//i.test(String(link).trim())) link = '';
    if (!link) link = channelLink;

    const dateText = xmlPick(block, isAtom ? ['updated', 'published'] : ['pubDate', 'dc:date', 'date']);
    const summary = xmlPick(block, isAtom ? ['summary', 'content'] : ['description', 'summary', 'content:encoded']);
    const source = xmlPick(block, ['source']) || feedTitle;

    const cleanLink = /^https?:\/\//i.test(link) ? link.slice(0, 2048) : '';
    if (!title && !cleanLink) continue;

    items.push({
      title: title.slice(0, 300) || '(无标题)',
      link: cleanLink,
      date: normalizeFeedDate(dateText),
      source: source.slice(0, 120),
      summary: summary.slice(0, 400)
    });
  }

  return { feedTitle: feedTitle.slice(0, 160), items };
}

function rssCacheGet(key) {
  const entry = rssCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > RSS_TTL_MS) {
    rssCache.delete(key);
    return null;
  }
  return entry;
}

function rssCacheSet(key, value) {
  if (rssCache.size >= RSS_CACHE_MAX) {
    const oldest = rssCache.keys().next();
    if (!oldest.done) rssCache.delete(oldest.value);
  }
  rssCache.set(key, value);
}

async function handleRss(req, res, query) {
  // 不能用 absoluteUrl()：它会把 http 强行改成 https，内网明文订阅源（feed-craft 等）
  // 会因此 TLS 握手失败，前端只看到 "fetch failed"。订阅地址保持用户填写的原协议。
  const target = typeof query.get('url') === 'string' ? query.get('url').trim() : '';
  if (!isHttpUrl(target)) {
    sendJson(res, 400, { ok: false, error: 'url 必须是合法的 http(s) 订阅地址' });
    return;
  }

  const limitRaw = Number(query.get('limit'));
  const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.round(limitRaw))) : 20;
  const force = query.get('force') === '1';
  const key = `${target}|${limit}`;

  if (!force) {
    const cached = rssCacheGet(key);
    if (cached) {
      sendJson(res, 200, Object.assign({}, cached, { cached: true }));
      return;
    }
  }

  let response;
  try {
    response = await fetch(target, {
      method: 'GET',
      headers: {
        'User-Agent': BILI_UA,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (err) {
    sendJson(res, 200, { ok: false, error: `拉取订阅失败：${err.message}`, url: target });
    return;
  }

  if (!response.ok) {
    sendJson(res, 200, { ok: false, error: `订阅源返回 HTTP ${response.status}`, url: target });
    return;
  }

  let xml;
  try {
    xml = await response.text();
  } catch (err) {
    sendJson(res, 200, { ok: false, error: `读取订阅内容失败：${err.message}`, url: target });
    return;
  }

  if (Buffer.byteLength(xml, 'utf8') > RSS_MAX_BYTES) {
    sendJson(res, 200, { ok: false, error: '订阅内容超过 4 MB 上限', url: target });
    return;
  }

  if (!/<(rss|feed|rdf:RDF)\b/i.test(xml)) {
    sendJson(res, 200, { ok: false, error: '该地址返回的不是 RSS/Atom 文档', url: target });
    return;
  }

  const parsed = parseFeedXml(xml, limit);
  const payload = {
    ok: true,
    url: target,
    title: parsed.feedTitle || new URL(target).hostname,
    items: parsed.items,
    fetchedAt: Date.now()
  };
  if (parsed.items.length) rssCacheSet(key, payload);
  sendJson(res, 200, Object.assign({ cached: false }, payload));
}

/* ------------------------------------------------------------------ */
/* 随机壁纸代理：Bing 每日图库 + picsum 兜底                            */
/* ------------------------------------------------------------------ */

const WALLPAPER_TTL_MS = 10 * 60 * 1000;
let wallpaperPool = { urls: [], fetchedAt: 0 };

/** 拒绝访问本机与私网地址，避免图片代理被当成内网探测工具。 */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '[::1]' || host === '0.0.0.0') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  const m = /^172\.(\d{1,3})\./.exec(host);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

async function fetchBingWallpapers() {
  const listUrl =
    'https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN';
  const payload = await fetchJsonWithTimeout(listUrl);
  const images = isPlainObject(payload) && Array.isArray(payload.images) ? payload.images : [];
  const urls = [];
  images.forEach((image) => {
    if (!isPlainObject(image) || typeof image.urlbase !== 'string') return;
    const base = image.urlbase.startsWith('http') ? image.urlbase : `https://www.bing.com${image.urlbase}`;
    urls.push({
      url: `${base}_1920x1080.jpg`,
      title: typeof image.title === 'string' ? image.title.slice(0, 120) : '',
      copyright: typeof image.copyright === 'string' ? image.copyright.slice(0, 200) : ''
    });
  });
  return urls;
}

/** 从任意 JSON 结构里找第一个像图片地址的字段，兼容常见壁纸 API。 */
function pickImageUrlFromJson(value, depth) {
  if (depth > 4 || value === null || value === undefined) return '';
  if (typeof value === 'string') {
    // 绝对图片地址，或上游 JSON 返回的相对图片路径（如 /path/to.jpg、//cdn.example/a.png）。
    // 相对路径由 handleWallpaperRandom 基于上游 API 的 origin 补全为完整 http(s) URL。
    const raw = value.trim();
    if (/^https?:\/\/.+\.(jpe?g|png|webp|avif)(\?.*)?$/i.test(raw)) return raw;
    if (/^\/\/[^\s]+$/.test(raw)) return raw;
    if (/^\/(?!\/)[^\s]+$/.test(raw)) return raw;
    return '';
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = pickImageUrlFromJson(value[i], depth + 1);
      if (found) return found;
    }
    return '';
  }
  if (typeof value === 'object') {
    const prefer = ['url', 'img', 'image', 'images', 'href', 'src', 'regular', 'full', 'raw', 'data'];
    for (let i = 0; i < prefer.length; i += 1) {
      if (value[prefer[i]] !== undefined) {
        const found = pickImageUrlFromJson(value[prefer[i]], depth + 1);
        if (found) return found;
      }
    }
  }
  return '';
}

async function handleWallpaperRandom(req, res, query) {
  const custom = absoluteUrl(query.get('api') || '');
  if (custom) {
    if (!isHttpUrl(custom)) {
      sendJson(res, 400, { ok: false, error: '自定义壁纸 API 必须是 http(s) 地址' });
      return;
    }
    let parsed;
    try {
      parsed = new URL(custom);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: '自定义壁纸 API 地址非法' });
      return;
    }
    if (isPrivateHost(parsed.hostname)) {
      sendJson(res, 403, { ok: false, error: '不允许访问本机或私网地址' });
      return;
    }

    // 若本身就是图片地址，直接交给前端
    if (/\.(jpe?g|png|webp|avif)$/i.test(parsed.pathname)) {
      sendJson(res, 200, { ok: true, url: parsed.href, title: '', source: 'custom' });
      return;
    }

    let response;
    try {
      response = await fetch(custom, {
        method: 'GET',
        headers: { 'User-Agent': BILI_UA, Accept: 'application/json, text/plain, */*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
      });
    } catch (err) {
      sendJson(res, 200, { ok: false, error: `自定义壁纸 API 请求失败：${err.message}` });
      return;
    }

    const contentType = String(response.headers.get('content-type') || '');
    // v29：直接返回图片流的 API（如 picsum.photos）：按 content-type 提前判定，
    // 用跟随重定向后的最终地址作为壁纸地址，不再读取正文也不按 JSON 解析。
    if (/^image\//i.test(contentType)) {
      const finalUrl = response.url || custom;
      try {
        if (response.body && typeof response.body.cancel === 'function') await response.body.cancel();
      } catch (ignored) { /* 丢弃正文失败不影响返回地址 */ }
      sendJson(res, 200, { ok: true, url: finalUrl, title: '', source: 'custom' });
      return;
    }
    let text = '';
    try {
      text = await response.text();
    } catch (err) {
      sendJson(res, 200, { ok: false, error: `读取自定义壁纸响应失败：${err.message}` });
      return;
    }

    let json = null;
    try {
      json = JSON.parse(text);
    } catch (err) {
      json = null;
    }
    const found = pickImageUrlFromJson(json, 0);
    if (!found) {
      sendJson(res, 200, { ok: false, error: '自定义壁纸 API 没能解析出图片地址' });
      return;
    }
    // v29：JSON 里的相对路径按上游 API 的 origin 补全为完整 http(s) URL
    let resolved = found;
    if (!/^https?:\/\//i.test(found)) {
      try {
        const upstreamBase = new URL(response.url || custom);
        if (found.startsWith('//')) {
          resolved = `${upstreamBase.protocol}${found}`;
        } else if (found.startsWith('/')) {
          resolved = `${upstreamBase.origin}${found}`;
        } else {
          resolved = new URL(found, upstreamBase).href;
        }
      } catch (err) {
        resolved = '';
      }
    }
    if (!isHttpUrl(resolved)) {
      sendJson(res, 200, { ok: false, error: '自定义壁纸 API 解析出的图片地址非法' });
      return;
    }
    sendJson(res, 200, { ok: true, url: resolved, title: '', source: 'custom' });
    return;
  }

  // 默认：Bing 每日壁纸池，10 分钟内复用同一批
  if (!wallpaperPool.urls.length || Date.now() - wallpaperPool.fetchedAt > WALLPAPER_TTL_MS) {
    try {
      const urls = await fetchBingWallpapers();
      if (urls.length) {
        wallpaperPool = { urls, fetchedAt: Date.now() };
      }
    } catch (err) {
      log(`获取 Bing 壁纸失败：${err.message}`);
    }
  }

  if (wallpaperPool.urls.length) {
    const pick = wallpaperPool.urls[Math.floor(Math.random() * wallpaperPool.urls.length)];
    sendJson(res, 200, {
      ok: true,
      url: pick.url,
      title: pick.title,
      copyright: pick.copyright,
      source: 'bing'
    });
    return;
  }

  // 兜底：picsum 随机图
  sendJson(res, 200, {
    ok: true,
    url: `https://picsum.photos/1920/1080?random=${Date.now()}`,
    title: '',
    source: 'picsum'
  });
}

/** 壁纸图片转发：同源加载，前端才能用 Canvas 取色而不污染。 */
const WALLPAPER_MAX_BYTES = 8 * 1024 * 1024;

async function handleWallpaperImage(req, res, query) {
  const target = absoluteUrl(query.get('url') || '');
  if (!isHttpUrl(target)) {
    sendJson(res, 400, { ok: false, error: 'url 必须是合法的 http(s) 图片地址' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'url 不是合法地址' });
    return;
  }

  if (isPrivateHost(parsed.hostname)) {
    sendJson(res, 403, { ok: false, error: '不允许访问本机或私网地址' });
    return;
  }

  let response;
  try {
    response = await fetch(parsed.href, {
      method: 'GET',
      headers: {
        'User-Agent': BILI_UA,
        Referer: `${parsed.protocol}//${parsed.host}/`,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (err) {
    sendJson(res, 502, { ok: false, error: `拉取壁纸失败：${err.message}` });
    return;
  }

  if (!response.ok) {
    sendJson(res, 502, { ok: false, error: `上游返回 HTTP ${response.status}` });
    return;
  }

  let buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (err) {
    sendJson(res, 502, { ok: false, error: `读取壁纸数据失败：${err.message}` });
    return;
  }

  if (buffer.length > WALLPAPER_MAX_BYTES) {
    sendJson(res, 502, { ok: false, error: '壁纸体积超过 8 MB 上限' });
    return;
  }

  const contentType = String(response.headers.get('content-type') || '');
  if (!/^image\//i.test(contentType)) {
    sendJson(res, 502, { ok: false, error: `上游返回的不是图片（${contentType || '未知类型'}）` });
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(buffer.length),
    'Cache-Control': 'public, max-age=86400'
  });
  res.end(buffer);
}

/* ------------------------------------------------------------------ */
/* v10：Chrome 书签桥接（扩展推送书签树 → 本地落盘 → 任意设备可读）     */
/* ------------------------------------------------------------------ */

/** 只保留 http(s) 链接，javascript:/data: 之类一律丢弃。 */
function sanitizeBookmarkUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^(javascript|data|vbscript|file):/i.test(text)) return '';
  if (!/^https?:\/\//i.test(text)) return '';
  return text.slice(0, 2048);
}

/**
 * 递归清洗 Chrome 书签树。
 * 输出结构（前端与扩展共用）：
 *   { id, title, url?, children?: [...], dateAdded? }
 * 文件夹（没有 url 且有 children）保留层级；超过深度/节点上限直接截断，
 * 避免恶意或异常请求把内存与磁盘撑爆。
 */
function sanitizeBookmarkTree(nodes, depth, budget) {
  if (!Array.isArray(nodes) || depth > BOOKMARKS_MAX_DEPTH) return [];
  const out = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (budget.left <= 0) break;
    const node = nodes[i];
    if (!isPlainObject(node)) continue;

    const title = String(node.title || '').trim().slice(0, 200);
    const rawUrl = String(node.url || '').trim();
    const url = sanitizeBookmarkUrl(rawUrl);

    // 原始带 url 但清洗后被拒（javascript:/data:/非 http 等）：整条丢弃，
    // 不能退化成空文件夹，否则书签栏会冒出一堆幽灵目录
    if (rawUrl && !url) continue;

    if (url) {
      budget.left -= 1;
      const item = {
        id: typeof node.id === 'string' ? node.id.slice(0, 80) : `bm_${depth}_${i}`,
        title: title || url,
        url
      };
      const added = Number(node.dateAdded);
      if (Number.isFinite(added) && added > 0) item.dateAdded = Math.round(added);
      out.push(item);
      continue;
    }

    const children = sanitizeBookmarkTree(node.children, depth + 1, budget);
    if (!children.length && !title) continue;
    budget.left -= 1;
    out.push({
      id: typeof node.id === 'string' ? node.id.slice(0, 80) : `fd_${depth}_${i}`,
      title: title || '未命名文件夹',
      children
    });
  }
  return out;
}

/**
 * 规范化整个书签载荷。
 * 兼容两种入参：{ tree: [...] }（扩展推送）与直接数组。
 */
function normalizeBookmarksPayload(input) {
  const root = isPlainObject(input) && Array.isArray(input.tree) ? input.tree : input;
  if (!Array.isArray(root)) return null;
  const tree = sanitizeBookmarkTree(root, 0, { left: BOOKMARKS_MAX_NODES });
  const stats = { folders: 0, links: 0 };
  (function walk(list) {
    list.forEach((node) => {
      if (node.url) stats.links += 1;
      else {
        stats.folders += 1;
        if (Array.isArray(node.children)) walk(node.children);
      }
    });
  })(tree);
  return {
    tree,
    stats,
    updatedAt: new Date().toISOString(),
    source: isPlainObject(input) && typeof input.source === 'string'
      ? input.source.trim().slice(0, 40)
      : 'chrome-extension'
  };
}

/** 读取磁盘上的书签缓存；没有就返回空树（前端据此展示「等待同步」提示）。 */
async function loadBookmarksCache() {
  try {
    const raw = await fsp.readFile(BOOKMARKS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed) || !Array.isArray(parsed.tree)) return null;
    return parsed;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    log(`读取书签缓存失败：${err.message}`);
    return null;
  }
}

/** 原子写入书签缓存（临时文件 + rename），避免半截 JSON 落盘。 */
async function saveBookmarksCache(payload) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmpFile = path.join(
    DATA_DIR,
    `.bookmarks.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  let handle = null;
  try {
    handle = await fsp.open(tmpFile, 'w');
    await handle.writeFile(body, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tmpFile, BOOKMARKS_FILE);
  } catch (err) {
    if (handle) {
      try { await handle.close(); } catch (closeErr) { /* 忽略 */ }
    }
    await fsp.unlink(tmpFile).catch(function () {});
    throw err;
  }
}

/** GET /api/bookmarks —— 返回缓存的书签树；POST —— 接收扩展推送的书签树。 */
async function handleBookmarks(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const cached = await loadBookmarksCache();
    if (!cached) {
      sendJson(res, 200, { ok: true, empty: true, tree: [], stats: { folders: 0, links: 0 }, updatedAt: '' });
      return;
    }
    sendJson(res, 200, Object.assign({ ok: true, empty: false }, cached));
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'GET, HEAD, POST', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { ok: false, error: err.message || '读取请求体失败' });
    return;
  }
  if (!raw.trim()) {
    sendJson(res, 400, { ok: false, error: '请求体为空' });
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: `JSON 解析失败：${err.message}` });
    return;
  }

  const normalized = normalizeBookmarksPayload(parsed);
  if (!normalized) {
    sendJson(res, 400, { ok: false, error: '书签树必须是数组，或 { tree: [...] } 结构' });
    return;
  }

  try {
    await saveBookmarksCache(normalized);
  } catch (err) {
    log(`写入书签缓存失败：${err.message}`);
    sendJson(res, 500, { ok: false, error: `写入书签缓存失败：${err.message}` });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    stats: normalized.stats,
    updatedAt: normalized.updatedAt
  });
}

/* ------------------------------------------------------------------ */
/* v21：统一消息收件箱                                                  */
/*   Bark / ntfy / 通用 Webhook 都 POST 到这里，落 data/messages.json，   */
/*   滚动保留最近 MESSAGES_MAX 条；前端 notification_inbox 卡片轮询读取。 */
/* ------------------------------------------------------------------ */

const MESSAGE_LEVELS = new Set(['info', 'success', 'warning', 'error']);
/** 写盘串行链：并发推送时保证「读-改-写」不互相覆盖。 */
let messagesWriteChain = Promise.resolve();

/** 把 Bark 的 level、ntfy 的 priority 等各家口径收敛到四档。 */
function normalizeMessageLevel(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!value) return 'info';
  if (MESSAGE_LEVELS.has(value)) return value;
  if (/^(success|ok|done)$/.test(value)) return 'success';
  if (/^(4|high|time.?sensitive|warn|warning|important)$/.test(value)) return 'warning';
  if (/^(5|urgent|max|critical|error|alert|danger|fatal)$/.test(value)) return 'error';
  return 'info';
}

/** 统一裁剪：去空白、压长度，保留可读性。 */
function clipText(value, max) {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  return text.length > max ? text.slice(0, max) : text;
}

function sanitizeStoredMessage(raw) {
  if (!isPlainObject(raw)) return null;
  const body = clipText(raw.body, MESSAGE_BODY_MAX);
  const title = clipText(raw.title, MESSAGE_TITLE_MAX);
  if (!title && !body) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 64) : crypto.randomUUID(),
    topic: clipText(raw.topic, MESSAGE_TOPIC_MAX) || 'default',
    title,
    body,
    url: isHttpUrl(raw.url) ? raw.url.slice(0, 2048) : '',
    level: normalizeMessageLevel(raw.level),
    read: raw.read === true,
    createdAt: typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt))
      ? new Date(raw.createdAt).toISOString()
      : new Date().toISOString()
  };
}

/** 原子写 JSON（临时文件 + fsync + rename），供收件箱使用。 */
async function writeJsonAtomic(file, payload) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmpFile = path.join(
    DATA_DIR,
    `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  let handle = null;
  try {
    handle = await fsp.open(tmpFile, 'w');
    await handle.writeFile(text, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tmpFile, file);
  } catch (err) {
    if (handle) {
      try { await handle.close(); } catch (closeErr) { /* 忽略 */ }
    }
    await fsp.unlink(tmpFile).catch(function () {});
    throw err;
  }
}

async function loadMessages() {
  let raw;
  try {
    raw = await fsp.readFile(MESSAGES_FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') log(`读取消息收件箱失败：${err.message}`);
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    log(`消息收件箱 JSON 损坏，按空收件箱处理：${err.message}`);
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : (isPlainObject(parsed) && Array.isArray(parsed.items) ? parsed.items : []);
  return list.map(sanitizeStoredMessage).filter(Boolean).slice(0, MESSAGES_MAX);
}

/**
 * v25：消息自动过期（global.messageTtlHours，小时）。0 / 未配置 = 永不过期。
 * 返回毫秒；非法值按 0 处理，保证旧 config.json 行为完全不变。
 */
function messageTtlMs(config) {
  const hours = config && config.global ? Number(config.global.messageTtlHours) : 0;
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.min(24 * 365, Math.round(hours)) * 60 * 60 * 1000;
}

/** 单条消息是否已过期（createdAt 不可解析时视为不过期，避免误删）。 */
function isExpiredMessage(item, ttlMs, now) {
  if (!ttlMs || !item) return false;
  const at = Date.parse(item.createdAt);
  if (Number.isNaN(at)) return false;
  return now - at >= ttlMs;
}

/**
 * v25：清理过期消息。只在确实有消息被清掉时才落盘，
 * 因此每次 GET 顺手调用也不会产生无意义的写放大。
 */
async function purgeExpiredMessages(ttlMs) {
  if (!ttlMs) return null;
  return queueMessagesTask(async () => {
    const list = await loadMessages();
    const now = Date.now();
    const kept = list.filter((item) => !isExpiredMessage(item, ttlMs, now));
    if (kept.length !== list.length) {
      await writeJsonAtomic(MESSAGES_FILE, { items: kept, updatedAt: new Date().toISOString() });
      log(`消息收件箱清理过期消息：${list.length - kept.length} 条`);
    }
    return kept;
  });
}

/** 串行执行收件箱的「读-改-写」，避免并发推送互相覆盖。 */
function queueMessagesTask(task) {
  const run = () => task();
  messagesWriteChain = messagesWriteChain.then(run, run);
  return messagesWriteChain;
}

/** 追加一条消息（最新在前），超出 MESSAGES_MAX 时滚动丢弃最旧的。 */
async function appendMessage(message) {
  return queueMessagesTask(async () => {
    const list = await loadMessages();
    list.unshift(message);
    const next = list.slice(0, MESSAGES_MAX);
    await writeJsonAtomic(MESSAGES_FILE, { items: next, updatedAt: new Date().toISOString() });
    return next;
  });
}

/** 标记已读：ids 精确命中，或 topic 全量，或 all=全部。 */
async function markMessagesRead(options) {
  const ids = new Set(Array.isArray(options.ids) ? options.ids : []);
  const topic = options.topic || '';
  const all = options.all === true;
  return queueMessagesTask(async () => {
    const list = await loadMessages();
    let changed = false;
    list.forEach((item) => {
      if (item.read) return;
      if (all || (topic && item.topic === topic) || ids.has(item.id)) {
        item.read = true;
        changed = true;
      }
    });
    if (changed) {
      await writeJsonAtomic(MESSAGES_FILE, { items: list, updatedAt: new Date().toISOString() });
    }
    return list;
  });
}

/** 清空：给 topic 就只清该频道，否则整箱清空。 */
async function clearMessages(topic) {
  return queueMessagesTask(async () => {
    if (!topic) {
      await writeJsonAtomic(MESSAGES_FILE, { items: [], updatedAt: new Date().toISOString() });
      return [];
    }
    const list = (await loadMessages()).filter((item) => item.topic !== topic);
    await writeJsonAtomic(MESSAGES_FILE, { items: list, updatedAt: new Date().toISOString() });
    return list;
  });
}

/** 从任一对象里按候选键取第一个非空字符串。 */
function pickFirstString(source, keys) {
  if (!isPlainObject(source)) return '';
  for (let i = 0; i < keys.length; i += 1) {
    const value = source[keys[i]];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

/**
 * 全协议自适应解析：Bark 路径传参 / ntfy 纯文本 + 请求头 / 通用 JSON 与表单。
 * 优先级：路径段 > JSON 字段 > 表单/纯文本 > 请求头 > query 参数。
 */
function parseNotifyRequest(req, rawBody, pathSegments, searchParams) {
  const headers = req.headers || {};
  const contentType = String(headers['content-type'] || '');
  const bodyText = typeof rawBody === 'string' ? rawBody.trim() : '';

  let json = null;
  let form = null;
  let plain = '';
  if (bodyText) {
    if (!contentType || /json/i.test(contentType) || /^\s*[{[]/.test(bodyText)) {
      try {
        const parsed = JSON.parse(bodyText);
        if (isPlainObject(parsed)) json = parsed;
        else if (Array.isArray(parsed) && isPlainObject(parsed[0])) json = parsed[0];
        else if (typeof parsed === 'string') plain = parsed;
      } catch (err) {
        plain = bodyText;
      }
    }
    if (!json && /x-www-form-urlencoded/i.test(contentType)) {
      try {
        const params = new URLSearchParams(bodyText);
        const obj = {};
        params.forEach((value, key) => { obj[key] = value; });
        form = obj;
      } catch (err) {
        plain = bodyText;
      }
    }
    if (!json && !form && !plain && !/json/i.test(contentType)) plain = bodyText;
  }

  const topicFromPath = pathSegments.length ? pathSegments[0] : '';
  const titleFromPath = pathSegments.length > 1 ? pathSegments[1] : '';
  const bodyFromPath = pathSegments.length > 2 ? pathSegments.slice(2).join('/') : '';

  const sources = [json, form].filter(Boolean);
  const fromSources = (keys) => {
    for (let i = 0; i < sources.length; i += 1) {
      const value = pickFirstString(sources[i], keys);
      if (value) return value;
    }
    return '';
  };

  const topic = topicFromPath
    || fromSources(['topic', 'channel', 'group', 'tag'])
    || (searchParams.get('topic') || '').trim()
    || 'default';

  const title = titleFromPath
    || fromSources(['title', 'subject', 'header', 'name'])
    || (typeof headers.title === 'string' ? headers.title : '')
    || (searchParams.get('title') || '')
    || (searchParams.get('subject') || '');

  // ntfy 的纯文本正文；Bark JSON 的 body；通用 webhook 的 message/content/text/desp
  const body = bodyFromPath
    || fromSources(['message', 'body', 'content', 'text', 'desp', 'description'])
    || plain
    || (searchParams.get('body') || '')
    || (searchParams.get('message') || '')
    || (searchParams.get('text') || '')
    || (searchParams.get('content') || '');

  const url = fromSources(['url', 'link'])
    || (typeof headers.url === 'string' ? headers.url : '')
    || (searchParams.get('url') || '')
    || (searchParams.get('link') || '');

  const level = fromSources(['level', 'priority'])
    || (typeof headers.priority === 'string' ? headers.priority : '')
    || (searchParams.get('level') || '')
    || (searchParams.get('priority') || '');

  return sanitizeStoredMessage({ topic, title, body, url, level });
}

/** 鉴权：可选 global.notifyToken，兼容 ?token= 与 Authorization: Bearer。 */
function notifyAuthorized(req, searchParams, config) {
  const expected = config && config.global && typeof config.global.notifyToken === 'string'
    ? config.global.notifyToken.trim()
    : '';
  if (!expected) return true;
  const header = String(req.headers.authorization || '');
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim());
  const provided = (searchParams.get('token') || '').trim()
    || (bearer ? bearer[1].trim() : '')
    || (typeof req.headers['x-notify-token'] === 'string' ? req.headers['x-notify-token'].trim() : '');
  return provided && provided === expected;
}

/** 可选：收到消息后异步转发到用户配置的 Bark 地址（失败只记日志）。 */
function forwardNotifyToBark(config, message) {
  const target = config && config.global && typeof config.global.notifyForwardBarkUrl === 'string'
    ? config.global.notifyForwardBarkUrl.trim()
    : '';
  if (!target || !isHttpUrl(target)) return;
  const payload = {
    title: message.title || message.topic,
    body: message.body,
    level: message.level,
    url: message.url,
    topic: message.topic
  };
  fetch(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000)
  }).then((response) => {
    if (!response.ok) log(`消息转发 Bark 失败：HTTP ${response.status}`);
  }).catch((err) => {
    log(`消息转发 Bark 失败：${err.message}`);
  });
}

function messagesSummary(list, topic) {
  const scoped = topic ? list.filter((item) => item.topic === topic) : list;
  return {
    ok: true,
    total: scoped.length,
    unread: scoped.filter((item) => !item.read).length,
    items: scoped
  };
}

/**
 * /api/notify 与 /api/notify/:topic
 *   GET    → 列表（可按 topic / unread 过滤）
 *   POST   → 写消息；POST /api/notify/read 标记已读
 *   DELETE → 清空（带 topic 只清该频道）
 */
async function handleNotify(req, res, pathSegments, searchParams) {
  const action = req.method === 'POST' && pathSegments.length === 1 && pathSegments[0] === 'read'
    ? 'read'
    : '';
  const topic = action ? '' : (pathSegments.length ? pathSegments[0] : '');

  let config = null;
  try {
    config = await loadConfigFile();
  } catch (err) {
    log(`读取配置失败（消息接口继续按无鉴权处理）：${err.message}`);
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    // v25：读取前先按配置的 TTL 清理过期消息（TTL=0 时直接返回，不触发任何写盘）
    const ttl = messageTtlMs(config);
    let list;
    if (ttl) {
      try {
        list = await purgeExpiredMessages(ttl);
      } catch (err) {
        log(`清理过期消息失败（继续返回现有列表）：${err.message}`);
        list = null;
      }
    }
    if (!list) list = await loadMessages();
    const filterTopic = (searchParams.get('topic') || topic || '').trim();
    const onlyUnread = searchParams.get('unread') === '1';
    let scoped = filterTopic ? list.filter((item) => item.topic === filterTopic) : list;
    if (onlyUnread) scoped = scoped.filter((item) => !item.read);
    // 注意 Number(null) === 0：缺省 limit 必须显式判断，否则会被截成 1 条
    const limitParam = searchParams.get('limit');
    const limitNum = limitParam === null ? NaN : Number(limitParam);
    const limit = Number.isFinite(limitNum)
      ? Math.min(MESSAGES_MAX, Math.max(1, Math.round(limitNum)))
      : MESSAGES_MAX;
    sendJson(res, 200, messagesSummary(scoped.slice(0, limit), ''));
    return;
  }

  if (req.method === 'DELETE') {
    try {
      const list = await clearMessages(topic);
      sendJson(res, 200, messagesSummary(list, ''));
    } catch (err) {
      log(`清空消息收件箱失败：${err.message}`);
      sendJson(res, 500, { ok: false, error: `清空消息失败：${err.message}` });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'GET, HEAD, POST, DELETE', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { ok: false, error: err.message || '读取请求体失败' });
    return;
  }

  if (action === 'read') {
    let options = { all: true };
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed)) {
          options = {
            all: parsed.all === true || (!parsed.topic && !Array.isArray(parsed.ids)),
            topic: typeof parsed.topic === 'string' ? parsed.topic : '',
            ids: Array.isArray(parsed.ids) ? parsed.ids.filter((id) => typeof id === 'string') : []
          };
        }
      } catch (err) {
        sendJson(res, 400, { ok: false, error: '标记已读的请求体必须是 JSON 对象' });
        return;
      }
    }
    try {
      const list = await markMessagesRead(options);
      sendJson(res, 200, messagesSummary(list, ''));
    } catch (err) {
      log(`标记消息已读失败：${err.message}`);
      sendJson(res, 500, { ok: false, error: `标记已读失败：${err.message}` });
    }
    return;
  }

  // 写入是唯一对外的入口：配置了 notifyToken 就必须带上
  if (!notifyAuthorized(req, searchParams, config)) {
    sendJson(res, 401, { ok: false, error: 'notifyToken 校验失败' });
    return;
  }

  const message = parseNotifyRequest(req, raw, pathSegments, searchParams);
  if (!message) {
    sendJson(res, 400, { ok: false, error: '消息至少需要标题或正文' });
    return;
  }

  try {
    const list = await appendMessage(message);
    forwardNotifyToBark(config, message);
    sendJson(res, 200, { ok: true, id: message.id, total: list.length });
  } catch (err) {
    log(`写入消息收件箱失败：${err.message}`);
    sendJson(res, 500, { ok: false, error: `写入消息失败：${err.message}` });
  }
}

/* ------------------------------------------------------------------ */
/* v23：宿主机与服务在线探针（只读）                                    */
/*   - 主机指标全部来自原生 node:os / fs.statfs，不引入任何系统信息库；   */
/*   - 服务探针的探测目标只来自配置里 system_monitor 卡片的 services，    */
/*     因此「内网监控地址」是用户显式登记的白名单，不构成通用内网探测器； */
/*   - 结果短时缓存 + 并发合并，多卡片 / 多标签同时轮询也只打一轮上游。   */
/* ------------------------------------------------------------------ */

/** 上一次 CPU 时间采样，用于差分算出实时占用率（loadavg 只有 1/5/15 分钟均值）。 */
let cpuTimeSample = null;
let systemMonitorCache = { at: 0, payload: null };
let systemMonitorInflight = null;

function sampleCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  cpus.forEach((cpu) => {
    const times = (cpu && cpu.times) || {};
    ['user', 'nice', 'sys', 'idle', 'irq'].forEach((key) => {
      total += Number(times[key]) || 0;
    });
    idle += Number(times.idle) || 0;
  });
  return { idle, total, cores: cpus.length };
}

/**
 * 实时 CPU 占用百分比：两次采样的 idle/total 差值。
 * 首次调用没有基线，先睡一小段再采第二次，避免首屏永远拿不到数值。
 */
async function readCpuUsage() {
  let now = sampleCpuTimes();
  if (!cpuTimeSample) {
    cpuTimeSample = now;
    await delay(220);
    now = sampleCpuTimes();
  }
  const prev = cpuTimeSample;
  cpuTimeSample = now;
  if (!prev || now.total <= prev.total) return null;
  const totalDelta = now.total - prev.total;
  const idleDelta = now.idle - prev.idle;
  if (totalDelta <= 0) return null;
  const used = (1 - idleDelta / totalDelta) * 100;
  return Math.min(100, Math.max(0, Math.round(used * 10) / 10));
}

/** 磁盘容量：优先数据盘（data/ 所在分区），失败再退回根分区。 */
async function readDiskUsage() {
  const candidates = [DATA_DIR, APP_ROOT, path.sep];
  for (let i = 0; i < candidates.length; i += 1) {
    const dir = candidates[i];
    try {
      const stat = await fsp.statfs(dir);
      const blockSize = Number(stat.bsize) || 0;
      const total = Number(stat.blocks) * blockSize;
      const availBlocks = stat.bavail !== undefined ? stat.bavail : stat.bfree;
      const free = Number(availBlocks) * blockSize;
      if (!Number.isFinite(total) || total <= 0) continue;
      const used = Math.max(0, total - free);
      return {
        mount: dir,
        total,
        used,
        free: Math.max(0, free),
        usedPercent: Math.min(100, Math.round((used / total) * 1000) / 10)
      };
    } catch (err) {
      // statfs 在个别平台/文件系统上不可用：安静换下一个候选
    }
  }
  return null;
}

/** 卡片配置里的服务列表：支持字符串数组或 {name,url} 对象数组。 */
function normalizeProbeServices(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((item) => {
    if (out.length >= SYSTEM_PROBE_MAX) return;
    let name = '';
    let url = '';
    if (typeof item === 'string') {
      url = item.trim();
    } else if (isPlainObject(item)) {
      url = typeof item.url === 'string' ? item.url.trim() : '';
      name = typeof item.name === 'string' ? item.name.trim() : '';
    }
    if (!url || !isHttpUrl(url)) return;
    out.push({ name: name.slice(0, 40) || url, url });
  });
  return out;
}

/** 汇总配置中所有 system_monitor 卡片登记的服务（去重、限量）。 */
function collectProbeServices(config) {
  const widgets = config && Array.isArray(config.widgets) ? config.widgets : [];
  const seen = new Set();
  const out = [];
  widgets.forEach((widget) => {
    if (!widget || widget.type !== 'system_monitor' || widget.hidden === true) return;
    const services = normalizeProbeServices(widget.config && widget.config.services);
    services.forEach((service) => {
      if (seen.has(service.url) || out.length >= SYSTEM_PROBE_MAX) return;
      seen.add(service.url);
      out.push(service);
    });
  });
  return out;
}

/** 单个服务探针：只关心「能不能连上 + 状态码 + 耗时」，正文立刻丢弃。 */
async function probeService(service) {
  const startedAt = Date.now();
  let response = null;
  try {
    response = await fetch(service.url, {
      method: 'GET',
      headers: { 'User-Agent': BILI_UA, Accept: '*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(SYSTEM_PROBE_TIMEOUT_MS)
    });
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      name: service.name,
      url: service.url,
      online: false,
      status: 0,
      latencyMs: Date.now() - startedAt,
      error: timedOut ? '请求超时' : '无法连接'
    };
  }
  const latencyMs = Date.now() - startedAt;
  // 立刻释放响应体，避免 keep-alive 连接把探测结果挂住
  try {
    await response.arrayBuffer();
  } catch (err) {
    // 丢弃正文失败不影响在线判断
  }
  return {
    name: service.name,
    url: service.url,
    online: response.status < 400,
    status: response.status,
    latencyMs,
    error: ''
  };
}

/** 组装一次完整探针结果（不读缓存）。 */
async function collectSystemMonitor() {
  let config = null;
  try {
    config = await loadConfigFile();
  } catch (err) {
    log(`读取配置失败（服务探针按空列表处理）：${err.message}`);
  }

  const [cpuUsage, disk] = await Promise.all([readCpuUsage(), readDiskUsage()]);
  const cores = (os.cpus() || []).length || 1;
  const loadavg = os.loadavg();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);

  const services = collectProbeServices(config);
  const probed = await Promise.all(services.map((service) => probeService(service)));

  return {
    ok: true,
    at: new Date().toISOString(),
    host: {
      platform: process.platform,
      release: os.release(),
      uptimeSec: Math.round(os.uptime()),
      cores,
      loadavg: {
        one: Math.round((Number(loadavg[0]) || 0) * 100) / 100,
        five: Math.round((Number(loadavg[1]) || 0) * 100) / 100,
        fifteen: Math.round((Number(loadavg[2]) || 0) * 100) / 100,
        perCore: Math.round(((Number(loadavg[0]) || 0) / cores) * 100) / 100
      },
      cpuUsage,
      memory: {
        total: totalMem,
        used: usedMem,
        free: freeMem,
        usedPercent: totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0
      },
      disk
    },
    services: probed
  };
}

/** 带 TTL 与并发合并的入口：高频轮询只消耗一次真实采集。 */
async function buildSystemMonitor() {
  const now = Date.now();
  if (systemMonitorCache.payload && now - systemMonitorCache.at < SYSTEM_MONITOR_TTL_MS) {
    return Object.assign({}, systemMonitorCache.payload, { cached: true });
  }
  if (systemMonitorInflight) return systemMonitorInflight;
  systemMonitorInflight = (async () => {
    try {
      const payload = await collectSystemMonitor();
      systemMonitorCache = { at: Date.now(), payload };
      return Object.assign({}, payload, { cached: false });
    } finally {
      systemMonitorInflight = null;
    }
  })();
  return systemMonitorInflight;
}

async function handleSystemMonitor(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }
  try {
    const payload = await buildSystemMonitor();
    sendJson(res, 200, payload);
  } catch (err) {
    log(`采集宿主指标失败：${err.stack || err.message}`);
    sendJson(res, 500, { ok: false, error: `采集宿主指标失败：${err.message}` });
  }
}

/* ------------------------------------------------------------------ */
/* 路由处理                                                            */
/* ------------------------------------------------------------------ */

async function handleGetConfig(req, res) {
  try {
    const config = await loadConfigFile();
    sendJson(res, 200, publicConfig(config));
  } catch (err) {
    log(`读取配置失败：${err.stack || err.message}`);
    sendJson(res, 500, { error: `读取配置失败：${err.message}` });
  }
}

async function handlePostConfig(req, res) {
  const contentType = String(req.headers['content-type'] || '');
  if (contentType && !/application\/json/i.test(contentType)) {
    sendJson(res, 415, { error: 'Content-Type 必须是 application/json' });
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { error: err.message || '读取请求体失败' });
    return;
  }

  if (!raw.trim()) {
    sendJson(res, 400, { error: '请求体为空' });
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    sendJson(res, 400, { error: `JSON 解析失败：${err.message}` });
    return;
  }

  const normalized = normalizeConfig(parsed);
  if (!normalized.config) {
    sendJson(res, 400, { error: '配置校验失败', problems: normalized.problems });
    return;
  }

  // 掩码回传视为「不修改」，沿用磁盘上的真实 Cookie
  let previousCookie = '';
  try {
    const stored = await loadConfigFile();
    previousCookie = stored && stored.global && typeof stored.global.bilibiliCookie === 'string'
      ? stored.global.bilibiliCookie
      : '';
    restoreMaskedCookie(normalized.config, stored);
    // v21/v22：notifyToken 与 secrets 同样按「掩码 = 不修改」回填
    restoreMaskedSecrets(normalized.config, stored);
  } catch (err) {
    log(`读取旧配置失败（将继续以提交内容保存）：${err.message}`);
  }

  // Cookie 变更后清空直播缓存，避免继续返回旧账号的数据
  const nextCookie = normalized.config.global && typeof normalized.config.global.bilibiliCookie === 'string'
    ? normalized.config.global.bilibiliCookie
    : '';
  if (nextCookie !== previousCookie) {
    biliLiveCache.payload = null;
    biliLiveCache.fetchedAt = 0;
  }

  try {
    // v10：写入前先给磁盘上的现有配置存一份快照（内容未变则跳过），供「撤销上一步」回退
    const archived = await archiveConfigIfChanged(normalized.config);
    if (archived) log(`已存档配置快照：${archived}`);
  } catch (err) {
    // 存档失败不阻断保存：用户的数据写入优先
    log(`配置快照失败（继续保存）：${err.message}`);
  }

  try {
    await queueWrite(normalized.config);
  } catch (err) {
    log(`写入配置失败：${err.stack || err.message}`);
    sendJson(res, 500, { error: `配置写入失败：${err.message}` });
    return;
  }

  sendJson(res, 200, publicConfig(normalized.config));
}

async function sendFile(req, res, filePath, stat) {
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    res.end();
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Last-Modified': stat.mtime.toUTCString(),
    ETag: etag,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    log(`静态文件读取失败：${err.message}`);
    res.destroy();
  });
  stream.pipe(res);
}

async function serveStatic(req, res, pathname) {
  let relative = pathname.replace(/^\/+/, '');
  if (!relative || relative.endsWith('/')) {
    relative += 'index.html';
  }

  const staticRoot = path.resolve(STATIC_DIR);
  const filePath = path.resolve(STATIC_DIR, relative);
  if (filePath !== staticRoot && !filePath.startsWith(`${staticRoot}${path.sep}`)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      sendText(res, 404, 'Not Found');
      return;
    }
    log(`静态文件访问失败：${err.message}`);
    sendText(res, 500, 'Internal Server Error');
    return;
  }

  if (stat.isDirectory()) {
    const indexPath = path.join(filePath, 'index.html');
    try {
      const indexStat = await fsp.stat(indexPath);
      await sendFile(req, res, indexPath, indexStat);
    } catch (err) {
      sendText(res, 404, 'Not Found');
    }
    return;
  }

  await sendFile(req, res, filePath, stat);
}

async function handleRequest(req, res) {
  const startedAt = Date.now();
  res.on('finish', () => {
    log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - startedAt}ms`);
  });

  let requestUrl;
  let pathname;
  try {
    requestUrl = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(requestUrl.pathname);
  } catch (err) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  // 拦截 favicon，避免每次访问都产生 404 日志
  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
    res.end();
    return;
  }

  if (pathname === '/api/config/undo') {
    await handleConfigUndo(req, res);
    return;
  }

  if (pathname === '/api/bookmarks') {
    await handleBookmarks(req, res);
    return;
  }

  // v21：/api/notify 与 /api/notify/<topic>（兼容 Bark 的 /topic/title/body 路径传参）
  if (pathname === '/api/notify' || pathname.startsWith('/api/notify/')) {
    // pathname 在上面已被 decodeURIComponent 解码过，这里直接切分，避免二次解码
    const rest = pathname.slice('/api/notify'.length).replace(/^\/+/, '').replace(/\/+$/, '');
    const segments = rest ? rest.split('/') : [];
    await handleNotify(req, res, segments, requestUrl.searchParams);
    return;
  }

  // v23：宿主指标与服务在线探针（只读，带 5 秒缓存）
  if (pathname === '/api/system-monitor') {
    await handleSystemMonitor(req, res);
    return;
  }

  if (pathname === '/api/config') {
    if (req.method === 'GET') {
      await handleGetConfig(req, res);
      return;
    }
    if (req.method === 'POST') {
      await handlePostConfig(req, res);
      return;
    }
    res.writeHead(405, { Allow: 'GET, POST', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  if (pathname === '/api/bilibili/live') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleBiliLive(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/bilibili/avatar') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleBiliAvatar(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/favicon') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleFavicon(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/weather') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleWeather(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/rss') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleRss(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/wallpaper/random') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleWallpaperRandom(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/wallpaper/image') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleWallpaperImage(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname === '/api/proxy') {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleProxy(req, res);
    return;
  }

  if (pathname === '/api/embed') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await handleEmbed(req, res, requestUrl.searchParams);
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: `接口不存在：${pathname}` });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  await serveStatic(req, res, pathname);
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  const options = parseArgs(process.argv);

  await fsp.mkdir(DATA_DIR, { recursive: true });
  await loadConfigFile();
  await loadGeoCacheFile();

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      log(`处理请求异常：${err.stack || err.message}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: '服务器内部错误' });
      } else {
        res.destroy();
      }
    });
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log(`启动失败：${options.host}:${options.port} 已被占用，请换一个端口`);
    } else {
      log(`启动失败：${err.message}`);
    }
    process.exit(1);
  });

  server.on('listening', () => {
    const address = server.address();
    const host = address && address.family === 'IPv6' ? `[${address.address}]` : address.address;
    log('personal-startpage 已启动');
    log(`  访问地址：http://${host}:${address.port}`);
    log(`  静态目录：${STATIC_DIR}`);
    log(`  配置文件：${CONFIG_FILE}`);
  });

  server.listen(options.port, options.host);

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    log(`收到 ${signal}，正在关闭服务…`);
    server.close(() => {
      log('服务已停止');
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    log(`未处理的 Promise 拒绝：${reason && reason.stack ? reason.stack : reason}`);
  });
  process.on('uncaughtException', (err) => {
    log(`未捕获异常：${err.stack || err.message}`);
  });
}

main().catch((err) => {
  console.error(`启动失败：${err.message}`);
  process.exit(1);
});