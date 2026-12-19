// ==UserScript==
// @name         Info's LST Toolkit
// @version      1.0.5
// @description  LST.gg toolbox: IMDb specs and ratings, streaming links, encode checks, release-term tooltips, list filters, upload and request helpers, seeding duties.
// @author       Kat, lsr, dantayy, Audionut, daylight, MiM, infomaniac (merged & rewritten for LST.gg)
// @license      MIT
// @match        *://lst.gg/*
// @match        *://www.lst.gg/*
// @icon         https://lst.gg/favicon.ico
// @downloadURL  https://raw.githubusercontent.com/flowerey/infos-lst-toolkit/main/infos-lst-toolkit.user.js
// @updateURL    https://raw.githubusercontent.com/flowerey/infos-lst-toolkit/main/infos-lst-toolkit.user.js
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @connect      lst.gg
// @connect      www.lst.gg
// @connect      caching.graphql.imdb.com
// @connect      letterboxd.com
// @connect      www.omdbapi.com
// @connect      api.themoviedb.org
// @connect      query.wikidata.org
// @connect      apis.justwatch.com
// @connect      www.blu-ray.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * LST Toolkit - a toolbox for LST.gg only.
 *
 * Every module is independent and idempotent, and each one tolerates a missing
 * page element: a miss simply disables that module. Feature toggles and API
 * keys live in the "LST Toolkit settings" button (bottom left) or in the
 * userscript manager menu.
 *
 * Network use: the script asks only the hosts in the @connect list above
 * (IMDb GraphQL, Letterboxd, OMDb, TMDb, Wikidata, JustWatch, Blu-ray.com).
 * Settings, bookmarks and the seeding duty list stay in the userscript
 * manager storage on this computer.
 *
 * Credits: builds on earlier LST.gg scripts by Kat, lsr, dantayy, Audionut,
 * daylight, MiM and infomaniac, merged and rewritten into one file.
 * License: MIT.
 */


(() => {
  'use strict';

  const NS = 'u3dtk';
  const SETTINGS_KEY = `${NS}:settings:v1`;
  const IMDB_TTL = 14 * 24 * 60 * 60 * 1000;
  const LB_TTL = 7 * 24 * 60 * 60 * 1000;
  const WD_TTL = 7 * 24 * 60 * 60 * 1000;
  const JW_TTL = 24 * 60 * 60 * 1000;
  const BR_TTL = 24 * 60 * 60 * 1000;
  const warn = (...a) => console.warn(`[${NS}]`, ...a);

  /* ------------------------------------------------------------------ *
   * Storage, settings, cache
   * ------------------------------------------------------------------ */

  const store = {
    get(key, fallback) {
      try {
        if (typeof GM_getValue === 'function') {
          const raw = GM_getValue(key, null);
          if (raw != null) return typeof raw === 'string' ? JSON.parse(raw) : raw;
        }
      } catch { /* fall through */ }
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(key, raw); return; }
      } catch { /* ignore */ }
      try { localStorage.setItem(key, raw); } catch { /* quota */ }
    },
    del(key) {
      try { if (typeof GM_deleteValue === 'function') GM_deleteValue(key); } catch { /* ignore */ }
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    }
  };

  const DEFAULTS = {
    linkNewTab: true,
    copyTitle: true,
    imdbPanel: true,
    ratings: true,
    wikidata: true,
    streaming: true,
    encodeInfo: true,
    blurayLink: true,
    keybinds: true,
    seedtime: true,
    torrentFilters: true,
    quickFilter: true,
    randomTorrent: true,
    highlighter: true,
    hlFreeleech: true,
    hlInternal: true,
    hlHighspeed: true,
    hlDead: true,
    hlSeeding: true,
    hlDouble: true,
    hlLowSeed: true,
    lowSeedMax: 2,
    searchByLinks: true,
    resolutionFilters: true,
    posterZoom: true,
    autofillIds: true,
    botHider: true,
    forumBookmarks: true,
    timeAdjuster: false,
    glossary: true,
    requestSearch: true,
    similarLinks: true,
    seedDuties: true,
    mediaInfoBox: true,
    omdbKey: '',
    tmdbKey: '',
    botNames: 'SystemBot'
  };

  // A damaged or foreign stored value must not leak keys into settings
  // (Object.assign would copy the characters of a string into the object).
  const storedSettings = store.get(SETTINGS_KEY, null);
  const settings = Object.assign({}, DEFAULTS,
    storedSettings && typeof storedSettings === 'object' && !Array.isArray(storedSettings) ? storedSettings : {});
  const saveSettings = () => store.set(SETTINGS_KEY, settings);

  function cacheGet(key, ttl) {
    const entry = store.get(key, null);
    if (!entry || typeof entry !== 'object' || !entry.t) return null;
    if (Date.now() - entry.t > ttl) { store.del(key); return null; }
    return entry.v == null ? null : entry.v;
  }

  const cacheSet = (key, value) => store.set(key, { t: Date.now(), v: value });

  function clearCache() {
    const keys = new Set();
    try {
      if (typeof GM_listValues === 'function') GM_listValues().forEach((k) => keys.add(k));
    } catch { /* ignore */ }
    try {
      for (let i = 0; i < localStorage.length; i += 1) keys.add(localStorage.key(i));
    } catch { /* ignore */ }
    // Bookmarks and seeding duties are user data, not a cache: keep them.
    const keep = new Set([SETTINGS_KEY, `${NS}:bookmarks`, `${NS}:seed-duties`]);
    keys.forEach((k) => {
      if (k && k.startsWith(`${NS}:`) && !keep.has(k)) store.del(k);
    });
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, String(v));
    }
    for (const child of children.flat()) if (child != null) node.append(child);
    return node;
  }

  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  const gmRequest = (opts) => new Promise((resolve, reject) => {
    const gmApi = (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function')
      ? GM.xmlHttpRequest.bind(GM)
      : (typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null);

    if (!gmApi) {
      fetch(opts.url, {
        method: opts.method || 'GET',
        headers: opts.headers || {},
        body: opts.data,
        credentials: 'omit'
      })
        .then(async (r) => resolve({ status: r.status, responseText: await r.text(), finalUrl: r.url }))
        .catch(reject);
      return;
    }

    try {
      gmApi({
        method: opts.method || 'GET',
        url: opts.url,
        headers: opts.headers || {},
        data: opts.data,
        timeout: opts.timeout || 20000,
        onload: (res) => resolve(res),
        onerror: () => reject(new Error('network error')),
        ontimeout: () => reject(new Error('timeout')),
        onabort: () => reject(new Error('aborted'))
      });
    } catch (e) {
      reject(e);
    }
  });

  const parseJson = (text, fallback = null) => {
    try { return JSON.parse(text); } catch { return fallback; }
  };

  // External services supply these URLs. Only http(s) may become an href:
  // a "javascript:" value would run script when the link is clicked.
  const safeHttpUrl = (raw) => {
    if (!raw) return '';
    try {
      const url = new URL(String(raw), location.href);
      return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : '';
    } catch {
      return '';
    }
  };

  const safeLstUrl = (raw) => {
    if (!raw) return '';
    try {
      const url = new URL(String(raw), location.href);
      const host = url.hostname.toLowerCase();
      if (!['http:', 'https:'].includes(url.protocol) || !['lst.gg', 'www.lst.gg'].includes(host)) return '';
      return url.href;
    } catch {
      return '';
    }
  };

  let toastNode = null;
  let toastTimer = null;
  function toast(message) {
    if (!document.body) return;
    if (!toastNode) {
      toastNode = el('div', { class: `${NS}-toast` });
      document.body.append(toastNode);
    }
    toastNode.textContent = message;
    requestAnimationFrame(() => toastNode && toastNode.classList.add(`${NS}-show`));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNode && toastNode.classList.remove(`${NS}-show`), 1800);
  }

  // Single fixed stack in the bottom-right corner: separate fixed buttons used
  // to sit on top of each other and of the toast.
  function dock() {
    let node = document.getElementById(`${NS}-dock`);
    if (!node) {
      node = el('div', { class: `${NS}-dock`, id: `${NS}-dock` });
      document.body.append(node);
    }
    return node;
  }

  // One guarded run per key per page, so the MutationObserver and the delayed
  // refreshes cannot start the same network request twice.
  const once = new Set();
  const runOnce = (key, fn) => {
    if (once.has(key)) return;
    once.add(key);
    fn();
  };

  // Cache-first GET for the metadata endpoints. The parser returns null when a
  // payload is unusable, which also keeps it out of the cache.
  async function cachedGet(key, ttl, request, parse) {
    const cached = cacheGet(key, ttl);
    if (cached) return cached;
    try {
      const res = await gmRequest(request);
      if (res.status && res.status !== 200) return null;
      const value = parse(res.responseText || '');
      if (value == null) return null;
      cacheSet(key, value);
      return value;
    } catch (e) {
      warn(`${key} request failed`, e?.message || e);
      return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Page detection
   * ------------------------------------------------------------------ */

  const path = () => location.pathname;
  // LST runs on every page (home chat is embedded), so detect by markup.
  const isLstPage = () => location.hostname === 'lst.gg' || location.hostname === 'www.lst.gg';
  const isDetailPage = () => /^\/(torrents|requests)\/\d+/.test(path())
    || !!document.querySelector('.torrent-meta__title');
  const isSimilarPage = () => /^\/torrents\/similar\//.test(path());
  const isListPage = () => !!document.querySelector(
    '.torrent-results__list, .torrent-search-row, .similar-torrents-list, .similar-torrent-row'
  );
  const isUploadPage = () => /^\/(torrents\/create|requests\/create)/.test(path())
    || !!document.getElementById('auto_tmdb_movie');
  const isChatPage = () => !!document.querySelector('.chatV2');
  const isForumPage = () => /^\/forums\//.test(path());

  const titleText = () => {
    const node = document.querySelector('.torrent-meta__title');
    return node ? (node.textContent || '').replace(/\s+/g, ' ').trim() : '';
  };

  const cleanTitle = () => titleText()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((19|20)\d{2}\)/g, ' ')
    .replace(/\./g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const releaseYear = () => {
    const node = document.querySelector('.torrent-meta__year');
    const fromTitle = titleText().match(/\((19|20)\d{2}\)/);
    const digits = node ? (node.textContent || '').replace(/\D/g, '') : '';
    if (digits.length === 4) return digits;
    return fromTitle ? fromTitle[0].replace(/\D/g, '') : '';
  };

  // Prefer the ids row: another IMDb link elsewhere on the page (a similar
  // title, a chat message) must not decide which title we load.
  const imdbId = () => {
    const link = document.querySelector('.torrent-meta__external-ids a[href*="imdb.com/title/tt"]')
      || document.querySelector('a[href*="imdb.com/title/tt"]');
    return link ? (link.href.match(/tt\d{6,}/)?.[0] || null) : null;
  };
  // The inner *-content block is collapsed behind "Show Details", so use
  // the outer block and never a hidden one.
  const isVisible = (node) => !!node && (node.getClientRects().length > 0 || node.offsetParent !== null);
  const detailsMount = () => {
    const outer = document.querySelector('.torrent-meta__details');
    const inner = document.querySelector('.torrent-meta__details-content');
    const candidates = [outer, inner].filter(Boolean);
    return candidates.find(isVisible)
      || document.querySelector('.torrent-meta__content')
      || candidates[0]
      || null;
  };
  const idsHost = () => document.querySelector('.torrent-meta__external-ids');

  /* ------------------------------------------------------------------ *
   * Styles
   * ------------------------------------------------------------------ */

  const CSS = `
    .${NS}-row { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; line-height: 1.4; }
    .${NS}-row > strong { flex: 0 0 125px; font-weight: 600; opacity: .85; font-size: .92em; }
    .${NS}-row > span { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
    .${NS}-muted { opacity: .6; font-size: .92em; }
    .${NS}-hidden { display: none !important; }
    .${NS}-rating { margin-left: 6px; font-weight: 700; font-size: .9em; white-space: nowrap; }
    .${NS}-copy { cursor: pointer; margin-left: 10px; vertical-align: middle; user-select: none; display: inline-block; opacity: .75; transition: opacity .15s, transform .15s; }
    .${NS}-copy:hover, .${NS}-copy:focus-visible { opacity: 1; transform: scale(1.12); outline: none; }
    .${NS}-toast { position: fixed; left: 50%; bottom: 18px; z-index: 2147483647; padding: 10px 14px; border-radius: 6px; background: rgba(18,18,18,.94); color: #fff; font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,.45); opacity: 0; transform: translate(-50%, 8px); transition: opacity .2s, transform .2s; pointer-events: none; max-width: 50vw; }
    .${NS}-toast.${NS}-show { opacity: 1; transform: translate(-50%, 0); }
    .${NS}-dock { position: fixed; right: 16px; bottom: 16px; z-index: 25000; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
    details.${NS}-pg { margin: 4px 0; }
    details.${NS}-pg > summary { cursor: pointer; list-style: none; padding: 5px 0; display: flex; gap: 8px; align-items: center; }
    details.${NS}-pg > summary::-webkit-details-marker { display: none; }
    details.${NS}-pg > summary::before { content: '\\25B8'; opacity: .55; width: 12px; display: inline-block; transition: transform .15s; }
    details.${NS}-pg[open] > summary::before { transform: rotate(90deg); }
    .${NS}-pg-list { margin: 0 0 8px 20px; padding: 0; }
    .${NS}-pg-list li { margin: 3px 0; line-height: 1.4; }
    .${NS}-sev { display: inline-block; width: 9px; height: 9px; border-radius: 50%; flex: none; }
    .${NS}-spoiler { filter: blur(4px); cursor: pointer; user-select: none; transition: filter .15s; }
    .${NS}-spoiler.${NS}-revealed { filter: none; }
    .${NS}-links { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; }
    .${NS}-links a { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border: 1px solid rgba(127,127,127,.45); border-radius: 4px; font-size: .82em; text-decoration: none; color: inherit; opacity: .8; }
    .${NS}-links a:hover { opacity: 1; border-color: currentColor; }
    .${NS}-provider { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 4px; border: 1px solid rgba(127,127,127,.4); font-size: .82em; text-decoration: none; color: inherit; }
    .${NS}-provider img { height: 16px; width: auto; border-radius: 3px; }
    .${NS}-provider .${NS}-price { opacity: .7; }
    .u3dtk-resbar, .u3dtk-toolbar { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; margin: 10px 0 6px; }
    .u3dtk-toolbar { padding: 8px 10px; border: 1px solid rgba(127,127,127,.2); border-radius: 10px; background: rgba(20,24,31,.45); }
    .u3dtk-reslabel { font-size: .85em; opacity: .72; margin-right: 2px; }
    .u3dtk-resbar button, .u3dtk-toolbar button { cursor: pointer; border: 1px solid rgba(127,166,218,.38); background: rgba(54,82,118,.2); color: inherit; border-radius: 7px; padding: 5px 10px; font-size: .85em; opacity: .9; transition: color .16s, border-color .16s, background .16s, transform .16s; }
    .u3dtk-resbar button:hover, .u3dtk-toolbar button:hover { opacity: 1; border-color: rgba(127,166,218,.8); background: rgba(65,104,157,.34); transform: translateY(-1px); }
    .u3dtk-resbar button:focus-visible, .u3dtk-toolbar button:focus-visible, .u3dtk-toolbar input:focus-visible { outline: 2px solid #83b8ff; outline-offset: 2px; }
    .u3dtk-resbar button[aria-pressed="true"], .u3dtk-toolbar button[aria-pressed="true"] { background: rgba(80,132,201,.3); border-color: #79aee9; opacity: 1; font-weight: 600; }
    .u3dtk-toolbar input[type="search"] { padding: 6px 10px; border-radius: 7px; border: 1px solid rgba(127,127,127,.4); background: rgba(10,12,16,.62); color: inherit; font-size: .88em; min-width: 170px; }
    .${NS}-count { font-size: .78em; opacity: .65; }
    .u3dtk-hl-hint { margin-left: auto; color: #aeb8c6; font-size: .76em; }
    /* Hover or focus a stripe to read its colour and tag. */
    .u3dtk-hl-rail { position: absolute; inset: 0 auto 0 0; width: 1px; z-index: 4; pointer-events: none; }
    .u3dtk-hl-rail-item { position: absolute; top: 0; bottom: 0; display: block; width: 5px; box-sizing: border-box; overflow: visible; background: transparent; pointer-events: auto; cursor: help; transition: filter .18s; }
    .u3dtk-hl-rail-item::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: var(--u3dtk-hl-color); transition: width .24s cubic-bezier(.2,.75,.25,1), opacity .16s ease; pointer-events: none; }
    .u3dtk-hl-rail-item::after { content: attr(data-label); position: absolute; left: 12px; top: 50%; max-width: calc(70vw - 36px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transform: translateY(-50%) translateX(-4px); opacity: 0; padding: 5px 9px; border: 1px solid rgba(255,255,255,.16); border-radius: 999px; background: rgba(13,17,24,.94); color: #f5f7fa; font: 600 11px/1.2 system-ui, sans-serif; letter-spacing: .01em; box-shadow: 0 4px 14px rgba(0,0,0,.32); transition: opacity .14s ease, transform .18s ease; pointer-events: none; }
    .u3dtk-hl-rail-item:hover, .u3dtk-hl-rail-item:focus-visible { z-index: 8; filter: brightness(1.12); outline: none; }
    .u3dtk-hl-rail-item:hover::before, .u3dtk-hl-rail-item:focus-visible::before { width: min(230px, 70vw); opacity: .38; }
    .u3dtk-hl-rail-item:hover::after, .u3dtk-hl-rail-item:focus-visible::after { opacity: 1; transform: translateY(-50%) translateX(0); }
    .${NS}-zoom { position: fixed; width: 300px; height: 450px; border-radius: 6px; background-size: cover; background-position: center; background-repeat: no-repeat; box-shadow: 0 10px 30px rgba(0,0,0,.55); pointer-events: none; z-index: 99998; display: none; }
    .${NS}-seed { font-size: 22px; line-height: 1; cursor: help; user-select: none; }
    .${NS}-seed-tip { position: absolute; right: 0; bottom: 100%; margin-bottom: 8px; z-index: 1; padding: 6px 10px; border-radius: 6px; background: rgba(0,0,0,.82); color: #fff; font-size: 13px; white-space: nowrap; display: none; }
    .u3dtk-overlay { position: fixed; inset: 0; overflow: auto; background: rgba(4,8,14,.72); z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 22px; backdrop-filter: blur(6px); }
    .u3dtk-settings { box-sizing: border-box; position: relative; background: linear-gradient(145deg, #1b2029, #15181f 72%); color: #e9edf4; border: 1px solid rgba(155,177,207,.26); border-radius: 18px; padding: 22px; width: min(820px, 100%); max-height: 88vh; overflow: auto; font: 13px/1.45 system-ui, sans-serif; box-shadow: 0 24px 72px rgba(0,0,0,.62); scrollbar-color: #515d6f transparent; animation: u3dtk-panel-in .2s ease-out both; }
    @keyframes u3dtk-panel-in { from { opacity: 0; transform: translateY(8px) scale(.99); } to { opacity: 1; transform: translateY(0) scale(1); } }
    .u3dtk-settings-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding-bottom: 16px; margin-bottom: 16px; border-bottom: 1px solid rgba(155,177,207,.2); }
    .u3dtk-settings-kicker { display: block; margin-bottom: 3px; color: #8fbaff; font-size: 10px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
    .u3dtk-settings h2 { margin: 0; color: #f3f6fb; font-size: 22px; line-height: 1.2; letter-spacing: -.02em; }
    .u3dtk-settings-intro { margin: 6px 0 0; max-width: 58ch; color: #aeb8c6; font-size: 12px; }
    .u3dtk-settings-close { flex: 0 0 34px; width: 34px; height: 34px; border: 1px solid rgba(155,177,207,.25); border-radius: 10px; background: rgba(255,255,255,.04); color: #dce5f1; cursor: pointer; font: 20px/1 system-ui, sans-serif; transition: background .16s, border-color .16s; }
    .u3dtk-settings-close:hover { background: rgba(255,255,255,.1); border-color: rgba(155,177,207,.55); }
    .u3dtk-settings-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .u3dtk-settings-search-wrap { display: flex; align-items: center; gap: 10px; margin: 0 0 13px; color: #c5cfdd; font-size: 11px; font-weight: 600; }
    .u3dtk-settings-search { flex: 1 1 auto; min-width: 0; padding: 8px 10px; border: 1px solid rgba(155,177,207,.27); border-radius: 8px; background: rgba(6,9,14,.55); color: #e9edf4; font: 12px system-ui, sans-serif; outline: none; }
    .u3dtk-settings-search:focus { border-color: #7fb1f1; box-shadow: 0 0 0 3px rgba(100,158,225,.15); }
    .u3dtk-settings-group--wide { grid-column: 1 / -1; }
    .u3dtk-settings-empty { margin: 4px 0 12px; color: #aeb8c6; font-size: 12px; }
    .u3dtk-settings [hidden] { display: none !important; }
    .u3dtk-settings-group { min-width: 0; padding: 13px; border: 1px solid rgba(155,177,207,.16); border-radius: 13px; background: rgba(255,255,255,.025); }
    .u3dtk-settings-group h3 { margin: 0; color: #e9edf4; font-size: 13px; font-weight: 700; }
    .u3dtk-settings-group > p { margin: 3px 0 10px; color: #99a5b5; font-size: 11px; }
    .u3dtk-settings-list { display: grid; grid-template-columns: 1fr; gap: 5px; }
    .u3dtk-settings-row { box-sizing: border-box; display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 8px; align-items: center; min-height: 40px; padding: 6px 8px; border: 1px solid transparent; border-radius: 9px; background: rgba(255,255,255,.026); cursor: pointer; transition: background .14s, border-color .14s, opacity .14s; }
    .u3dtk-settings-row--color { grid-template-columns: 16px 9px minmax(0, 1fr); margin-left: 18px; min-height: 36px; background: rgba(0,0,0,.12); }
    .u3dtk-settings-row:hover { border-color: rgba(135,174,224,.24); background: rgba(102,151,211,.09); }
    .u3dtk-settings-row:focus-within { outline: 2px solid rgba(131,184,255,.8); outline-offset: 1px; }
    .u3dtk-settings-row--disabled { opacity: .42; cursor: default; }
    .u3dtk-settings-row input { width: 15px; height: 15px; margin: 0; accent-color: #78adf4; cursor: pointer; }
    .u3dtk-settings-row input:disabled { cursor: default; }
    .u3dtk-settings-swatch { width: 9px; height: 22px; border-radius: 5px; box-shadow: 0 0 0 1px rgba(255,255,255,.14); }
    .u3dtk-settings-labels { min-width: 0; display: block; }
    .u3dtk-settings-labels strong { display: block; color: #e7ebf2; font-size: 11.5px; font-weight: 600; line-height: 1.25; }
    .u3dtk-settings-labels small { display: block; overflow: hidden; color: #9ba7b7; font-size: 10px; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
    .u3dtk-settings-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
    .u3dtk-settings-field { display: block; min-width: 0; margin: 0; padding: 11px; border: 1px solid rgba(155,177,207,.16); border-radius: 12px; background: rgba(255,255,255,.025); }
    .u3dtk-settings-field > span { display: block; margin-bottom: 6px; color: #e3e9f1; font-size: 11px; font-weight: 650; }
    .u3dtk-settings-field small { display: block; min-height: 28px; margin: -2px 0 7px; color: #99a5b5; font-size: 10px; line-height: 1.4; }
    .u3dtk-settings-field input { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(155,177,207,.27); background: rgba(6,9,14,.55); color: inherit; font: inherit; outline: none; }
    .u3dtk-settings-field input:focus { border-color: #7fb1f1; box-shadow: 0 0 0 3px rgba(100,158,225,.15); }
    .u3dtk-settings-actions { position: sticky; bottom: -22px; display: flex; align-items: center; gap: 8px; justify-content: flex-end; margin: 18px -22px -22px; padding: 12px 22px 18px; border-top: 1px solid rgba(155,177,207,.18); background: linear-gradient(180deg, rgba(24,29,38,.94), #171b23 42%); backdrop-filter: blur(12px); }
    .u3dtk-settings-actions small { margin-right: auto; color: #9ba7b7; font-size: 10px; }
    .u3dtk-settings-actions button { min-height: 36px; padding: 7px 14px; border-radius: 8px; border: 1px solid rgba(155,177,207,.3); background: rgba(255,255,255,.04); color: inherit; cursor: pointer; font: 600 12px system-ui, sans-serif; transition: background .15s, transform .15s; }
    .u3dtk-settings-actions button:first-of-type { border-color: #78a9e5; background: #487ebd; color: #fff; }
    .u3dtk-settings-actions button:hover { background: rgba(255,255,255,.12); transform: translateY(-1px); }
    .u3dtk-settings-actions button:first-of-type:hover { background: #5790d1; }
    .u3dtk-settings-btn { position: fixed; left: 16px; bottom: 16px; z-index: 25000; padding: 9px 14px; border-radius: 999px; border: 1px solid rgba(141,177,220,.4); background: rgba(24,31,42,.96); color: #e8eef7; font: 600 12px system-ui, sans-serif; cursor: pointer; box-shadow: 0 7px 22px rgba(0,0,0,.4); transition: background .16s, border-color .16s, transform .16s; backdrop-filter: blur(10px); }
    .u3dtk-settings-btn:hover { background: #2c3e55; border-color: rgba(141,177,220,.75); transform: translateY(-2px); }
    .u3dtk-settings-btn:focus-visible, .u3dtk-settings-close:focus-visible, .u3dtk-settings-actions button:focus-visible { outline: 2px solid #83b8ff; outline-offset: 2px; }
    .u3dtk-fb-panel, .u3dtk-duties { border-color: rgba(155,177,207,.24); border-radius: 14px; background: rgba(18,23,31,.97); color: #e5eaf1; box-shadow: 0 16px 42px rgba(0,0,0,.48); backdrop-filter: blur(12px); }
    .u3dtk-fb-toggle { padding: 7px 12px; border-radius: 8px; border-color: rgba(127,166,218,.4); background: rgba(24,31,42,.92); transition: background .15s, border-color .15s; }
    .u3dtk-fb-toggle:hover { border-color: rgba(127,166,218,.8); background: rgba(54,82,118,.38); }
    .u3dtk-fb-item { align-items: center; border-color: rgba(155,177,207,.14); }
    .u3dtk-fb-item a, .u3dtk-duty a { color: #91bdf0; }
    .u3dtk-fb-item button { color: #c8d2df; }
    .u3dtk-duties h4 { color: #eef2f7; }
    .u3dtk-duties button { border-radius: 6px; }
    .u3dtk-duties button:hover { background: rgba(255,255,255,.08); }
    .u3dtk-duty { border-color: rgba(155,177,207,.14); }
    .u3dtk-duties, .u3dtk-fb-panel { box-sizing: border-box; }
    @media (max-width: 640px) {
      .u3dtk-overlay { align-items: flex-start; padding: 10px; }
      .u3dtk-settings { width: 100%; max-height: calc(100vh - 20px); padding: 16px; border-radius: 14px; }
      .u3dtk-settings-grid, .u3dtk-settings-fields { grid-template-columns: 1fr; }
      .u3dtk-settings-actions { bottom: -16px; margin: 16px -16px -16px; padding: 10px 16px 14px; }
      .u3dtk-settings-actions small { display: none; }
      .u3dtk-settings-btn { left: 10px; bottom: 10px; }
      .u3dtk-hl-hint { flex-basis: 100%; margin-left: 0; }
      .u3dtk-duties, .u3dtk-fb-panel { right: 10px; bottom: 58px; width: min(360px, calc(100vw - 20px)); }
    }
    @media (prefers-reduced-motion: reduce) {
      .u3dtk-settings, .u3dtk-settings-btn, .u3dtk-settings-row, .u3dtk-settings-actions button, .u3dtk-hl-rail-item, .u3dtk-hl-rail-item::before, .u3dtk-hl-rail-item::after { animation-duration: .01ms !important; transition-duration: .01ms !important; }
    }
    .${NS}-fb-toggle { padding: 6px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.6); background: rgba(20,20,24,.92); color: inherit; cursor: pointer; font: 12px system-ui, sans-serif; }
    .${NS}-fb-panel { position: fixed; right: 16px; bottom: 64px; z-index: 25001; width: 340px; max-height: 60vh; overflow: auto; padding: 12px; border-radius: 8px; border: 1px solid rgba(127,127,127,.5); background: rgba(20,20,24,.97); color: #ddd; font: 12px system-ui, sans-serif; box-shadow: 0 12px 32px rgba(0,0,0,.5); display: none; }
    .${NS}-fb-item { display: flex; gap: 8px; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid rgba(127,127,127,.18); }
    .${NS}-fb-item a { color: #6fb3ff; text-decoration: none; }
    .${NS}-fb-item button { background: none; border: 0; color: #e26; cursor: pointer; font: inherit; }
    .${NS}-fb-btn { margin-left: 6px; padding: 3px 9px; border-radius: 4px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; font: 11px system-ui, sans-serif; }
    .${NS}-bh-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; margin: 0 8px; cursor: pointer; }
    .${NS}-gloss { position: fixed; z-index: 2147483600; max-width: 330px; padding: 8px 11px; border-radius: 6px; background: rgba(16,16,20,.97); color: #e9e9ef; border: 1px solid rgba(127,127,127,.45); font: 12px/1.45 system-ui, sans-serif; box-shadow: 0 8px 24px rgba(0,0,0,.5); pointer-events: none; display: none; }
    .${NS}-gloss strong { display: block; margin-top: 6px; color: #9fd0ff; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
    .${NS}-gloss strong:first-child { margin-top: 0; }
    .${NS}-gloss span { display: block; opacity: .9; }
    .${NS}-req-results { display: flex; flex-direction: column; gap: 4px; margin: 6px 0 4px; flex-basis: 100%; }
    .${NS}-req-item { text-align: left; cursor: pointer; border: 1px solid rgba(127,127,127,.45); background: transparent; color: inherit; border-radius: 4px; padding: 4px 9px; font-size: .85em; }
    .${NS}-req-item:hover { background: rgba(127,127,127,.18); }
    .${NS}-req-item small { opacity: .65; margin-left: 6px; }
    .${NS}-duties { position: fixed; right: 16px; bottom: 110px; z-index: 25001; width: 360px; max-height: 60vh; overflow: auto; padding: 12px; border-radius: 8px; border: 1px solid rgba(127,127,127,.5); background: rgba(20,20,24,.97); color: #ddd; font: 12px system-ui, sans-serif; box-shadow: 0 12px 32px rgba(0,0,0,.5); display: none; }
    .${NS}-duties h4 { margin: 0; font-size: 13px; }
    .${NS}-duties button { background: none; border: 0; color: inherit; opacity: .75; cursor: pointer; font: inherit; }
    .${NS}-duties button:hover { opacity: 1; }
    .${NS}-duty { display: flex; gap: 8px; justify-content: space-between; align-items: baseline; padding: 5px 0; border-bottom: 1px solid rgba(127,127,127,.18); }
    .${NS}-duty a { color: #6fb3ff; text-decoration: none; }
    .${NS}-duty small { display: block; opacity: .7; }
    .${NS}-duty--soon small { color: #e0913f; opacity: 1; }
    .${NS}-mi-box { margin: 8px 0; padding: 8px 10px; border: 1px solid rgba(127,127,127,.4); border-radius: 6px; }
    .${NS}-mi-box summary { cursor: pointer; font-weight: 600; }
    .${NS}-mi-box textarea { width: 100%; box-sizing: border-box; min-height: 110px; margin-top: 6px; font: 12px/1.4 ui-monospace, monospace; }
    .${NS}-mi-out { margin-top: 8px; white-space: pre-wrap; font: 12px/1.45 ui-monospace, monospace; opacity: .9; }
    .u3dtk-fb-toggle { padding: 7px 12px; border: 1px solid rgba(127,166,218,.4); border-radius: 8px; background: rgba(24,31,42,.92); transition: background .15s, border-color .15s; }
    .u3dtk-fb-toggle:hover { border-color: rgba(127,166,218,.8); background: rgba(54,82,118,.38); }
    .u3dtk-fb-panel, .u3dtk-duties { border: 1px solid rgba(155,177,207,.24); border-radius: 14px; background: rgba(18,23,31,.97); color: #e5eaf1; box-shadow: 0 16px 42px rgba(0,0,0,.48); backdrop-filter: blur(12px); box-sizing: border-box; }
    .u3dtk-fb-item { align-items: center; border-color: rgba(155,177,207,.14); }
    .u3dtk-fb-item a, .u3dtk-duty a { color: #91bdf0; }
    .u3dtk-fb-item button { color: #c8d2df; }
    .u3dtk-duties h4 { color: #eef2f7; }
    .u3dtk-duties button { border-radius: 6px; }
    .u3dtk-duties button:hover { background: rgba(255,255,255,.08); }
    .u3dtk-duty { border-color: rgba(155,177,207,.14); }
  `;

  function injectCss() {
    if (document.getElementById(`${NS}-style`)) return;
    if (typeof GM_addStyle === 'function') {
      try {
        const node = GM_addStyle(CSS);
        if (node && node.id == null) node.id = `${NS}-style`;
        if (node) return;
      } catch { /* fall through */ }
    }
    document.head.append(el('style', { id: `${NS}-style`, text: CSS }));
  }

  /* ------------------------------------------------------------------ *
   * External links in a new tab
   * ------------------------------------------------------------------ */

  const baseDomain = (host) => host.replace(/^www\./i, '').toLowerCase().split('.').slice(-2).join('.');

  function isExternalUrl(href) {
    try {
      const url = new URL(href, location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (!url.hostname || url.hostname === location.hostname) return false;
      return baseDomain(url.hostname) !== baseDomain(location.hostname);
    } catch {
      return false;
    }
  }

  function linkifyExternalLinks() {
    const anchors = document.querySelectorAll('a[href^="http"]:not([target]):not([data-u3dtk-link])');
    for (const anchor of anchors) {
      anchor.dataset.u3dtkLink = '1';
      if (!isExternalUrl(anchor.href)) continue;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }
  }

  /* ------------------------------------------------------------------ *
   * Copy title
   * ------------------------------------------------------------------ */

  const COPY_ICON = '\u{1F4CB}';

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const area = el('textarea', { readonly: '', style: 'position:fixed;top:-1000px;left:-1000px;opacity:0;' });
      area.value = text;
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  function fullTitleText() {
    const node = document.querySelector('h1.torrent-meta__title');
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll(`.${NS}-copy, .torrent-meta__year`)
      .forEach((child) => child.remove());
    const title = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    const year = releaseYear();
    return year ? `${title} (${year})` : title;
  }

  function mountCopyButton() {
    const node = document.querySelector('h1.torrent-meta__title');
    if (!node || document.getElementById(`${NS}-copy`)) return;

    const button = el('span', {
      id: `${NS}-copy`,
      class: `${NS}-copy`,
      role: 'button',
      tabindex: '0',
      title: 'Copy title (with year)',
      'aria-label': 'Copy title',
      text: COPY_ICON
    });

    const flash = (glyph) => {
      button.textContent = glyph;
      setTimeout(() => { button.textContent = COPY_ICON; }, 1500);
    };

    const activate = (event) => {
      if (event) { event.preventDefault(); event.stopPropagation(); }
      const text = fullTitleText();
      if (!text) return;
      copyText(text)
        .then(() => { flash('\u2714'); toast(`Copied: ${text}`); })
        .catch(() => { flash('\u2716'); toast('Copy failed \u2014 select the title manually'); });
    };

    button.addEventListener('click', activate);
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });

    // Must stay inside the h1: the header is a flex row that would push a
    // sibling of the title link to the far right. The click handler stops the
    // event, so the surrounding title link never fires.
    node.append(button);
  }

  /* ------------------------------------------------------------------ *
   * IMDb: technical specs, parental guide, rating
   * ------------------------------------------------------------------ */

  const TECH_FIELDS = `
    runtimes(first: 10) {
      edges { node { seconds attributes { text } displayableProperty { value { plainText } } } }
    }
    technicalSpecifications {
      aspectRatios { items { aspectRatio attributes { text } } }
      cameras { items { camera attributes { text } } }
      colorations { items { text attributes { text } } }
      laboratories { items { laboratory attributes { text } } }
      negativeFormats { items { negativeFormat attributes { text } } }
      printedFormats { items { printedFormat attributes { text } } }
      processes { items { process attributes { text } } }
      soundMixes { items { text attributes { text } } }
      filmLengths { items { filmLength countries { text } numReels } }
    }`;

  const PARENTAL_FIELDS = `
    parentsGuide {
      categories {
        category { text }
        severity { text }
        guideItems(first: 100) {
          edges { node { ... on ParentsGuideItem { isSpoiler text { plainText } } } }
        }
      }
    }`;

  const buildImdbQuery = (id, extended) => `query {
    title(id: "${id}") {
      id
      ${extended ? 'titleText { text } releaseYear { year } ratingsSummary { aggregateRating voteCount }' : ''}
      ${TECH_FIELDS}
      ${PARENTAL_FIELDS}
    }
  }`;

  async function fetchImdbData(id) {
    const key = `${NS}:imdb:${id}`;
    const cached = cacheGet(key, IMDB_TTL);
    if (cached) return cached;

    for (const extended of [true, false]) {
      try {
        const res = await gmRequest({
          method: 'POST',
          url: 'https://caching.graphql.imdb.com',
          // IMDb blocks requests without an x-imdb-client-name header
          // (verified live 2026-12-10: without it 403, with it 200).
          // Origin and Referer are not needed, and browsers refuse to send
          // them from page fetch, so only the one header IMDb checks is used.
          // GM_xmlhttpRequest (Violentmonkey/Tampermonkey) sends it as-is.
          headers: {
            'Content-Type': 'application/json',
            'x-imdb-client-name': 'imdb-web-next'
          },
          data: JSON.stringify({ query: buildImdbQuery(id, extended) }),
          timeout: 15000
        });
        if (res.status && res.status >= 400) throw new Error(`HTTP ${res.status}`);
        const json = parseJson(res.responseText);
        if (json?.data?.title) {
          cacheSet(key, json.data.title);
          return json.data.title;
        }
        if (json?.errors) warn('IMDb GraphQL errors', json.errors.map((e) => e.message).slice(0, 3));
      } catch (e) {
        warn('IMDb request failed', e?.message || e);
      }
    }
    return null;
  }

  function formatSpec(items, key, attrKey) {
    if (!Array.isArray(items) || !items.length) return '';
    return items
      .map((item) => {
        let value = item?.[key] ?? '';
        const attrs = item?.[attrKey];
        if (Array.isArray(attrs) && attrs.length) {
          const labels = attrs.map((a) => a?.text).filter(Boolean);
          if (labels.length) value += ` (${labels.join(', ')})`;
        }
        return value;
      })
      .filter(Boolean)
      .join(', ');
  }

  function formatFilmLengths(items) {
    if (!Array.isArray(items) || !items.length) return '';
    return items
      .map((item) => {
        let value = item?.filmLength ? `${item.filmLength} m` : '';
        if (Array.isArray(item?.countries) && item.countries.length) {
          value += ` (${item.countries.map((c) => c?.text).filter(Boolean).join(', ')})`;
        }
        if (item?.numReels) value += ` (${item.numReels} reels)`;
        return value.trim();
      })
      .filter(Boolean)
      .join(', ');
  }

  const createSection = (id, iconClass, title) => el(
    'div',
    { class: `torrent-meta__section ${NS}-section`, id },
    el('h3', { class: 'torrent-meta__section-title' },
      el('i', { class: `fas ${iconClass}` }),
      document.createTextNode(` ${title}`)),
    el('div', { class: `${NS}-body` })
  );

  const sectionBody = (section) => section.querySelector(`.${NS}-body`);

  function renderTech(body, data) {
    body.textContent = '';
    const specs = data.technicalSpecifications || {};

    const runtime = (data.runtimes?.edges || [])
      .map(({ node }) => {
        const time = node?.displayableProperty?.value?.plainText || '';
        const attrs = (node?.attributes || []).map((a) => a?.text).filter(Boolean);
        if (!time && !attrs.length) return '';
        return attrs.length ? `${time} (${attrs.join(', ')})` : time;
      })
      .filter(Boolean)
      .join(', ');

    const rows = [
      ['Runtime', runtime],
      ['Sound Mix', formatSpec(specs.soundMixes?.items, 'text', 'attributes')],
      ['Color', formatSpec(specs.colorations?.items, 'text', 'attributes')],
      ['Aspect Ratio', formatSpec(specs.aspectRatios?.items, 'aspectRatio', 'attributes')],
      ['Camera', formatSpec(specs.cameras?.items, 'camera', 'attributes')],
      ['Laboratory', formatSpec(specs.laboratories?.items, 'laboratory', 'attributes')],
      ['Film Length', formatFilmLengths(specs.filmLengths?.items)],
      ['Negative Format', formatSpec(specs.negativeFormats?.items, 'negativeFormat', 'attributes')],
      ['Process', formatSpec(specs.processes?.items, 'process', 'attributes')],
      ['Printed Format', formatSpec(specs.printedFormats?.items, 'printedFormat', 'attributes')]
    ].filter(([, value]) => value);

    if (!rows.length) {
      body.append(el('div', { class: `${NS}-muted`, text: 'No technical data available.' }));
      return;
    }
    for (const [label, value] of rows) {
      body.append(el('div', { class: `${NS}-row` },
        el('strong', { text: `${label}:` }),
        el('span', { text: value })));
    }
  }

  const SEVERITY_COLORS = { none: '#F2DB83', mild: '#c5e197', moderate: '#fbca8c', severe: '#ffb3ad' };

  function renderParental(body, data) {
    body.textContent = '';
    const categories = data.parentsGuide?.categories;

    if (!Array.isArray(categories) || !categories.length) {
      body.append(el('div', { class: `${NS}-muted`, text: 'No parental guide available.' }));
      return;
    }

    for (const category of categories) {
      const name = category?.category?.text || 'Unknown';
      const severity = category?.severity?.text || 'Unknown';
      const items = (category?.guideItems?.edges || [])
        .map((edge) => edge?.node)
        .filter((node) => node?.text?.plainText);
      const color = SEVERITY_COLORS[String(severity).toLowerCase()] || '#bbb';

      const details = el('details', { class: `${NS}-pg` });
      details.append(el('summary', {},
        el('span', { class: `${NS}-sev`, style: `background:${color}` }),
        el('span', { text: `${name} \u2014 ${severity}` }),
        el('span', { class: `${NS}-muted`, text: `\u00A0(${items.length})` })));

      if (!items.length) {
        details.append(el('div', { class: `${NS}-muted`, text: 'No details.' }));
        body.append(details);
        continue;
      }

      const list = el('ul', { class: `${NS}-pg-list` });
      for (const node of items) {
        const item = el('li', { text: node.text.plainText });
        if (node.isSpoiler) {
          item.classList.add(`${NS}-spoiler`);
          item.title = 'Spoiler \u2014 click to reveal';
          item.addEventListener('click', () => item.classList.toggle(`${NS}-revealed`));
        }
        list.append(item);
      }
      details.append(list);
      body.append(details);
    }
  }

  // Only the ids row carries these chips, and the host name is not the domain
  // (rotten -> rottentomatoes.com, tmdb -> themoviedb.org), so list selectors.
  const CHIP_SELECTORS = {
    imdb: ['a.torrent-meta__external-id[href*="imdb.com"]'],
    letterboxd: ['a.torrent-meta__external-id[href*="letterboxd.com"]'],
    rotten: ['a.torrent-meta__external-id[href*="rottentomatoes.com"]'],
    tmdb: ['a.torrent-meta__external-id[href*="themoviedb.org"]']
  };


  function chipFor(host) {
    for (const selector of CHIP_SELECTORS[host] || []) {
      const found = document.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  // LST prints the score inside the chip already ("6.1/10"), so a second badge
  // would read "6.1/10★6.1".
  const hasNativeRating = (chip) => !!chip.querySelector('.torrent-meta__external-rating');

  function addRating(chip, text, title) {
    if (!chip || chip.querySelector(`.${NS}-rating`) || hasNativeRating(chip)) return false;
    chip.append(el('span', { class: `${NS}-rating`, text, title }));
    return true;
  }

  const ratingColor = (value10) => {
    if (!Number.isFinite(value10)) return 'inherit';
    if (value10 < 5) return '#ff6b6b';
    if (value10 < 7) return '#f5c451';
    if (value10 < 9) return '#8fdc7a';
    return '#69d8d0';
  };

  const collected = { imdb: null, rt: null, mc: null, lb: null };
  let collectedFor = null;

  function renderImdbRating(data) {
    const rating = data?.ratingsSummary?.aggregateRating;
    if (!rating) return;
    const votes = data.ratingsSummary.voteCount;
    const value = Number(rating);
    collected.imdb = value;
    const chip = chipFor('imdb');
    if (!chip || hasNativeRating(chip)) return;
    const badge = el('span', {
      class: `${NS}-rating`,
      text: `\u2605 ${value.toFixed(1)}`,
      title: votes ? `${Number(votes).toLocaleString()} IMDb votes` : 'IMDb rating',
      style: `color:${ratingColor(value)}`
    });
    if (!chip.querySelector(`.${NS}-rating`)) chip.append(badge);
  }

  const fetchLetterboxd = (id) => cachedGet(`${NS}:lb:${id}`, LB_TTL,
    { url: `https://letterboxd.com/imdb/${id}/`, timeout: 15000 },
    (text) => {
      const rating = text.match(/"ratingValue":\s*"?([0-9.]+)"?/);
      if (!rating) return null;
      const votes = text.match(/"ratingCount":\s*"?(\d+)"?/);
      return Number.isFinite(Number(rating[1]))
        ? { rating: Number(rating[1]), votes: votes ? Number(votes[1]) : null }
        : null;
    });

  function renderLetterboxd(payload) {
    if (!payload || !payload.rating) return;
    collected.lb = payload.rating * 2;
    const chip = chipFor('letterboxd');
    if (!chip) return;
    addRating(chip, `\u2605 ${payload.rating.toFixed(1)}`,
      payload.votes ? `${payload.votes.toLocaleString()} Letterboxd ratings` : 'Letterboxd rating');
    chip.querySelector(`.${NS}-rating`)?.setAttribute('style', `color:${ratingColor(collected.lb)}`);
  }

  function fetchOmdb(id) {
    if (!settings.omdbKey) return Promise.resolve(null);
    return cachedGet(`${NS}:omdb:${id}`, IMDB_TTL,
      { url: `https://www.omdbapi.com/?apikey=${encodeURIComponent(settings.omdbKey)}&tomatoes=true&i=${id}`, timeout: 15000 },
      (text) => {
        const json = parseJson(text);
        if (!json || json.Response === 'False') return null;
        const payload = {};
        const rt = (json.Ratings || []).find((r) => r.Source === 'Rotten Tomatoes');
        if (rt?.Value) payload.rt = parseInt(rt.Value.replace('%', ''), 10);
        const mc = (json.Ratings || []).find((r) => r.Source === 'Metacritic');
        if (mc?.Value) payload.mc = parseInt(mc.Value.replace('/100', ''), 10);
        if (json.tomatoURL && json.tomatoURL !== 'N/A') payload.rtUrl = json.tomatoURL;
        return Object.keys(payload).length ? payload : null;
      });
  }

  function renderOmdb(payload) {
    if (!payload) return;
    if (Number.isFinite(payload.rt)) {
      collected.rt = payload.rt / 10;
      const chip = chipFor('rotten');
      if (chip) {
        addRating(chip, `${payload.rt}%`, 'Rotten Tomatoes');
        chip.querySelector(`.${NS}-rating`)?.setAttribute('style', `color:${ratingColor(collected.rt)}`);
        const rtUrl = safeHttpUrl(payload.rtUrl);
        if (rtUrl) chip.href = rtUrl;
      }
    }
    if (Number.isFinite(payload.mc)) collected.mc = payload.mc / 10;
  }

  function renderAggregate() {
    if (!settings.ratings) return;
    const values = [collected.imdb, collected.rt, collected.mc, collected.lb]
      .filter((v) => Number.isFinite(v));
    if (values.length < 2) return;
    const host = idsHost();
    if (!host || host.querySelector(`.${NS}-rating-avg`)) return;
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    host.append(el('span', {
      class: `${NS}-rating ${NS}-rating-avg`,
      text: `Avg ${avg.toFixed(1)}`,
      title: `Average of ${values.length} ratings`,
      style: `color:${ratingColor(avg)};border:1px solid currentColor;border-radius:4px;padding:0 6px;`
    }));
  }

  // Always append: the details block can be a collapsible, so its first child is
  // the "Show details" toggle and our sections belong below it.
  function mountPanels(mount, data) {
    let tech = mount.querySelector(`#${NS}-tech`);
    let guide = mount.querySelector(`#${NS}-pg`);

    if (!tech) {
      tech = createSection(`${NS}-tech`, 'fa-film', 'IMDb Technical Specs');
      mount.append(tech);
    }
    if (!guide) {
      guide = createSection(`${NS}-pg`, 'fa-shield-alt', 'IMDb Parental Guide');
      tech.insertAdjacentElement('afterend', guide);
    }
    if (!data) {
      // A failed request used to leave no trace, which looked like a broken page.
      sectionBody(tech).append(el('div', { class: `${NS}-muted`, text: 'Could not load IMDb data. Reload the page to try again.' }));
      sectionBody(guide).append(el('div', { class: `${NS}-muted`, text: 'Could not load IMDb data. Reload the page to try again.' }));
      return;
    }
    renderTech(sectionBody(tech), data);
    renderParental(sectionBody(guide), data);
  }

  function startImdb() {
    const id = imdbId();
    if (!id) return;

    if (collectedFor !== id) {
      Object.assign(collected, { imdb: null, rt: null, mc: null, lb: null });
      collectedFor = id;
    }

    runOnce('imdb:' + id, () => {
      fetchImdbData(id).then((data) => {
        const mount = settings.imdbPanel ? detailsMount() : null;
        if (settings.imdbPanel && mount) mountPanels(mount, data);
        if (settings.ratings && data) renderImdbRating(data);
        if (settings.ratings) renderAggregate();
      });

      if (settings.ratings) {
        fetchLetterboxd(id).then((payload) => { renderLetterboxd(payload); renderAggregate(); });
        fetchOmdb(id).then((payload) => { renderOmdb(payload); renderAggregate(); });
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Wikidata metadata (ported from "Add Wikidata Metadata" by MiM)
   * ------------------------------------------------------------------ */

  const WD_ENDPOINT = 'https://query.wikidata.org/sparql?query=';

  const WD_QUERY = `SELECT DISTINCT *
   WHERE {
      ?subject wdt:P345 "{IMDB}".
      OPTIONAL {?Wikipedia schema:about ?subject}
      OPTIONAL {?subject wdt:P345 ?IMDb}
      OPTIONAL {?subject wdt:P1258 ?RottenTomatoes}
      OPTIONAL {?subject wdt:P8013 ?Trakt}
      OPTIONAL {?subject wdt:P4947 ?TMDbMovie}
      OPTIONAL {?subject wdt:P4983 ?TMDbTV}
      OPTIONAL {?subject wdt:P4835 ?TVDbTV}
      OPTIONAL {?subject wdt:P12196 ?TVDbMovie}
      OPTIONAL {?subject wdt:P8600 ?TVMaze}
      OPTIONAL {?subject wdt:P6127 ?Letterboxd}
      OPTIONAL {?subject wdt:P3808 ?TheNumbers}
      OPTIONAL {?subject wdt:P1874 ?Netflix}
      OPTIONAL {?subject wdt:P7595 ?DisneyPlusMovie}
      OPTIONAL {?subject wdt:P7596 ?DisneyPlusSeries}
      OPTIONAL {?subject wdt:P6467 ?Hulu}
      OPTIONAL {?subject wdt:P8055 ?AmazonPrime}
      OPTIONAL {?subject wdt:P9586 ?AppleMovie}
      OPTIONAL {?subject wdt:P9751 ?AppleTV}
      OPTIONAL {?subject wdt:P11460 ?Plex}
      OPTIONAL {?subject wdt:P1651 ?Youtube}
      OPTIONAL {?subject wdt:P2013 ?Facebook}
      OPTIONAL {?subject wdt:P2002 ?Twitter}
   }
   ORDER BY ASC(?Wikipedia)`;

  // field -> [label, url template, selector of a chip that already exists]
  const existingChip = (host) => `a.torrent-meta__external-id[href*="${host}"]`;
  const WD_SITES = {
    IMDb: ['IMDb', 'https://www.imdb.com/title/{id}', existingChip('imdb.com')],
    RottenTomatoes: ['RT', 'https://www.rottentomatoes.com/{id}', existingChip('rottentomatoes')],
    Trakt: ['Trakt', 'https://trakt.tv/{id}', existingChip('trakt')],
    Letterboxd: ['Letterboxd', 'https://letterboxd.com/film/{id}', existingChip('letterboxd')],
    TMDbMovie: ['TMDb', 'https://www.themoviedb.org/movie/{id}', existingChip('themoviedb')],
    TMDbTV: ['TMDb', 'https://www.themoviedb.org/tv/{id}', existingChip('themoviedb')],
    TVDbTV: ['TVDB', 'https://thetvdb.com/dereferrer/series/{id}', existingChip('thetvdb')],
    TVDbMovie: ['TVDB', 'https://thetvdb.com/dereferrer/movie/{id}', existingChip('thetvdb')],
    TVMaze: ['TVMaze', 'https://tvmaze.com/shows/{id}', null],
    TheNumbers: ['TheNumbers', 'https://www.the-numbers.com/{id}', null],
    Netflix: ['Netflix', 'https://www.netflix.com/title/{id}', null],
    DisneyPlusMovie: ['Disney+', 'https://www.disneyplus.com/movies/{id}', null],
    DisneyPlusSeries: ['Disney+', 'https://www.disneyplus.com/series/{id}', null],
    Hulu: ['Hulu', 'https://www.hulu.com/{id}', null],
    AmazonPrime: ['Prime', 'https://www.amazon.com/dp/{id}', null],
    AppleMovie: ['Apple TV', 'https://tv.apple.com/movie/{id}', null],
    AppleTV: ['Apple TV', 'https://tv.apple.com/show/{id}', null],
    Plex: ['Plex', 'https://app.plex.tv/desktop/#!/provider/tv.plex.provider.metadata/details?key=/library/metadata/{id}', null],
    Youtube: ['YouTube', 'https://www.youtube.com/watch?v={id}', null],
    Facebook: ['Facebook', 'https://www.facebook.com/{id}', null],
    Twitter: ['Twitter', 'https://twitter.com/{id}', null]
  };

  function linksRow() {
    const existing = document.getElementById(`${NS}-links`);
    if (existing) return existing;
    const anchor = idsHost();
    if (!anchor) return null;
    const row = el('div', { class: `${NS}-links`, id: `${NS}-links` });
    anchor.insertAdjacentElement('afterend', row);
    return row;
  }

  function fetchWikidata(id) {
    const query = encodeURIComponent(WD_QUERY.replace('{IMDB}', id));
    return cachedGet(`${NS}:wd:${id}`, WD_TTL,
      { url: WD_ENDPOINT + query, headers: { Accept: 'application/sparql-results+json' }, timeout: 20000 },
      (text) => {
        const bindings = parseJson(text)?.results?.bindings;
        if (!Array.isArray(bindings) || !bindings.length) return null;
        // A title can match several entities; the ORDER BY puts the English
        // Wikipedia article first, which is the one we want.
        const found = {};
        for (const [field, node] of Object.entries(bindings[0])) {
          if (node?.value) found[field] = node.value;
        }
        return found;
      });
  }

  function renderWikidata(found) {
    const row = linksRow();
    if (!row || !found) return;

    if (found.subject) {
      const qid = found.subject.replace('http://www.wikidata.org/entity/', '');
      row.append(el('a', {
        href: `https://www.wikidata.org/wiki/${qid}`,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `Wikidata (${qid})`,
        text: 'Wikidata'
      }));
    }

    for (const [field, value] of Object.entries(found)) {
      const site = WD_SITES[field];
      if (!site || field === 'subject' || !value) continue;
      const [label, template, existingSelector] = site;
      if (existingSelector && document.querySelector(existingSelector)) continue;
      if (row.querySelector(`[data-wd="${field}"]`)) continue;
      // Only one chip per service, even though TMDb/TVDB return both media types.
      if (row.querySelector(`[data-wd-group="${label}"]`)) continue;

      const clean = value.replace(/^.*\//, '');
      row.append(el('a', {
        href: template.replace('{id}', clean),
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `${label} (${clean})`,
        text: label,
        'data-wd': field,
        'data-wd-group': label
      }));
    }

    if (!row.children.length) row.remove();
  }

  function startWikidata() {
    const id = imdbId();
    if (!id) return;
    if (!idsHost()) return;
    runOnce(`wd:${id}`, () => fetchWikidata(id).then(renderWikidata));
  }

  /* ------------------------------------------------------------------ *
   * Streaming links (ported from "Streaming Links" by MiM)
   * ------------------------------------------------------------------ */

  // The old contentpartner endpoint with token ABCdef12 now answers 401
  // (verified live 2026-12-10). The public GraphQL endpoint still works:
  // searchTitles(source:) by IMDb id, then node(id).offers. There is no
  // IMDb-id lookup, so the search step is required, not optional.
  const JW_ENDPOINT = 'https://apis.justwatch.com/graphql';
  const JW_SEARCH_QUERY = `query($country:Country!,$types:[ObjectType!]!,$q:String!,$src:String!){ searchTitles(country:$country,filter:{searchQuery:$q,objectTypes:$types},source:$src){ edges{ node{ id objectType content(country:$country,language:"en"){ externalIds{ imdbId } } } } } }`;
  const JW_OFFERS_QUERY = `query($id:ID!,$country:Country!){ node(id:$id){ id ...on MovieOrShow{ offers(country:$country,platform:WEB){ monetizationType presentationType retailPrice(language:en) standardWebURL package{ clearName icon } } } } }`;

  // monetizationType to a short word the user understands.
  const JW_MONETIZATION = {
    FLATRATE: 'Included',
    FREE: 'Free',
    ADS: 'Free with ads',
    RENT: 'Rent',
    BUY: 'Buy',
    CINEMA: 'Cinema'
  };

  // LST shows no region chip, so offers always use the US catalogue.
  const jwCountry = () => 'US';

  async function jwRequest(body) {
    const res = await gmRequest({
      method: 'POST',
      url: JW_ENDPOINT,
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(body),
      timeout: 20000
    });
    if (res.status && res.status >= 400) throw new Error(`HTTP ${res.status}`);
    const json = parseJson(res.responseText);
    if (json?.errors?.length) throw new Error(json.errors.map((e) => e.message).slice(0, 2).join('; '));
    return json;
  }

  async function fetchJustWatch(imdbId, country) {
    const key = `${NS}:jw:${country}:${imdbId}`;
    const cached = cacheGet(key, JW_TTL);
    if (cached) return cached;
    try {
      // Search by IMDb id first. Use an offer node only when it carries the
      // exact IMDb id and has a supported movie or show type.
      const search = await jwRequest({
        query: JW_SEARCH_QUERY,
        variables: { country, types: ['MOVIE', 'SHOW'], q: imdbId, src: 'web_search' }
      });
      const edges = search?.data?.searchTitles?.edges || [];
      let nodeId = null;
      for (const edge of edges) {
        const nid = edge?.node?.id;
        const type = edge?.node?.objectType;
        const resultImdbId = edge?.node?.content?.externalIds?.imdbId;
        if (nid && resultImdbId === imdbId && (type === 'MOVIE' || type === 'SHOW')) { nodeId = nid; break; }
      }
      if (!nodeId) return null;
      const detail = await jwRequest({
        query: JW_OFFERS_QUERY,
        variables: { id: nodeId, country }
      });
      const list = detail?.data?.node?.offers;
      if (!Array.isArray(list) || !list.length) return null;
      const slim = list.map((offer) => ({
        name: offer.package?.clearName || '',
        icon: offer.package?.icon || '',
        type: String(offer.monetizationType || '').toUpperCase(),
        url: offer.standardWebURL || '',
        priceText: offer.retailPrice || ''
      })).filter((offer) => offer.name && offer.url);
      if (!slim.length) return null;
      cacheSet(key, slim);
      return slim;
    } catch (e) {
      warn('JustWatch request failed', e?.message || e);
      return null;
    }
  }

  function streamingHost() {
    const existing = document.getElementById(`${NS}-streaming`);
    if (existing) return existing;
    const mount = detailsMount();
    if (!mount) return null;
    const host = el('div', { class: `torrent-meta__section ${NS}-section`, id: `${NS}-streaming` },
      el('h3', { class: 'torrent-meta__section-title' },
        el('i', { class: 'fas fa-tv' }),
        document.createTextNode(' Streaming')),
      el('div', { class: `${NS}-body ${NS}-links` }));
    mount.append(host);
    return host;
  }

  function renderStreaming(offers) {
    const host = streamingHost();
    if (!host) return;
    const body = host.querySelector(`.${NS}-body`);
    if (!body || body.children.length) return;

    const seen = new Set();
    for (const offer of offers) {
      const slug = `${offer.name}|${offer.type}`;
      if (seen.has(slug)) continue;
      seen.add(slug);

      const href = safeHttpUrl(offer.url);
      if (!href) continue;
      const label = JW_MONETIZATION[offer.type] || offer.type || '';
      const price = offer.priceText ? ` ${offer.priceText}` : '';

      const chip = el('a', {
        class: `${NS}-provider`,
        href,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: `${offer.name} \u2014 ${label}${price}`
      });
      if (offer.icon) chip.append(el('img', { src: `https://apis.justwatch.com${offer.icon.replace('{profile}', 's100').replace('{format}', 'png')}`, alt: '' }));
      chip.append(el('span', { text: offer.name }));
      if (label) chip.append(el('span', { class: `${NS}-price`, text: label + price }));
      body.append(chip);
    }
  }

  function startStreaming() {
    const id = imdbId();
    if (!id) return;
    runOnce(`jw:${id}`, async () => {
      const country = jwCountry();
      const offers = await fetchJustWatch(id, country);
      if (offers) renderStreaming(offers);
    });
  }
  /* ------------------------------------------------------------------ *
   * Encode analysis (ported from "Encode type" by MiM)
   * ------------------------------------------------------------------ */

  function readPairs(dl) {
    const out = {};
    const kids = [...dl.children];
    for (let i = 0; i < kids.length - 1; i += 1) {
      if (kids[i].tagName === 'DT') out[kids[i].textContent.trim()] = kids[i + 1].textContent.trim();
    }
    return out;
  }

  function encodeSummary() {
    const mediainfo = document.querySelector('.mediainfo');
    if (!mediainfo || mediainfo.dataset[NS + 'Encode'] === '1') return;

    const encodeSettings = mediainfo.querySelector('.mediainfo__encode-settings code');
    const settingsText = (encodeSettings?.textContent || '').trim();
    const generalDl = mediainfo.querySelector('.mediainfo__general dl');
    const videoDl = mediainfo.querySelector('.mediainfo__video dl');
    if (!generalDl || !videoDl) return;

    const spec = {};
    for (const chunk of settingsText.split(' / ')) {
      const at = chunk.indexOf('=');
      if (at > 0) spec[chunk.slice(0, at).trim().toLowerCase()] = chunk.slice(at + 1).trim();
    }

    const general = readPairs(generalDl);
    const video = readPairs(videoDl);
    const container = general.Format || '';
    const hdr = video['HDR format'] || video.HDR || 'SDR';
    const formatLine = video.Format || '';
    const isAvc = /^(?:AVC|H\.264)/i.test(formatLine);
    const isHevc = /^(?:HEVC|H\.265)/i.test(formatLine);
    const isAv1 = /^AV1\b/i.test(formatLine);
    const hasSupportedCodec = isAvc || isHevc || isAv1;
    const bitDepthText = (formatLine + ' ' + (video['Bit depth'] || '')).match(/\b(\d+)\s*bits\b/i)?.[1];
    const bits = bitDepthText ? Number(bitDepthText) : null;
    const dims = (video.Resolution || '').split(/[\u00d7x]/i)
      .map((side) => parseInt(String(side).replace(/\D/g, ''), 10) || 0);
    const width = dims.length === 2 ? dims[0] : 0;
    const height = dims.length === 2 ? dims[1] : 0;
    const pixels = width * height;
    const resolution = width >= 3000 ? '2160p'
      : width >= 2400 ? '1440p'
        : width >= 1800 ? '1080p'
          : width >= 1200 ? '720p'
            : width ? 'SD' : '';

    const rc = String(spec.rc || '').toLowerCase();
    let encType = 'Unknown';
    if (rc === 'crf') encType = 'Constant Rate Factor (' + (spec.crf || '?') + ')';
    else if (rc === '2pass' || rc === '2-pass') encType = 'Two-pass ABR (' + (spec.bitrate || '?') + ' kbps)';
    else if (spec.bitrate) encType = 'Single-pass (' + spec.bitrate + ' kbps)';

    const formatDd = [...videoDl.querySelectorAll('dd')]
      .find((dd) => /^(?:AVC|HEVC|H\.264|H\.265)/i.test(dd.textContent.trim()));
    if (formatDd && encType !== 'Unknown' && !formatDd.dataset[NS + 'Enc']) {
      formatDd.dataset[NS + 'Enc'] = '1';
      formatDd.textContent = formatDd.textContent.trim() + ' - ' + encType;
    }

    // Legacy H.264 Level 4.1 hardware-decoding profile (DXVA-era devices).
    // It is not an LST upload rule.
    const dxva = [];
    if (!isAvc) dxva.push('This profile needs 8-bit AVC video.');
    else if (bits !== 8) dxva.push(bits == null ? 'MediaInfo does not list the bit depth.' : 'This profile needs 8-bit video.');
    if (pixels > 1920 * 1088) dxva.push('Resolution is above 1920x1088.');
    const ref = parseInt(spec.ref, 10);
    if (Number.isFinite(ref)) {
      const limits = [[1920 * 864, 4], [1920 * 720, 5], [1280 * 720, 6], [1280 * 648, 9], [1280 * 588, 10], [1280 * 540, 11], [0, 12]];
      for (const [minPixels, maxRef] of limits) {
        if (pixels > minPixels) {
          if (ref > maxRef) dxva.push('Reference frames: ' + ref + ' (max ' + maxRef + ').');
          break;
        }
      }
    }
    const analyse = (spec.analyse || '').trim();
    if (analyse && analyse !== '0x3:0x113' && analyse !== '0x3:0x133') {
      dxva.push('The analyse setting is outside this playback profile.');
    }
    const vbv = parseInt(spec.vbv_maxrate, 10);
    if (Number.isFinite(vbv) && vbv > 62500) dxva.push('VBV max rate is above 62500 kbps.');

    const metaText = [titleText(),
      document.querySelector('.torrent-header__title')?.textContent || '',
      ...[...document.querySelectorAll('.torrent-meta__type, .torrent-badges__item')]
        .map((node) => node.textContent || '')].join(' ');
    const isWebRip = /\bWEB[ ._-]?RIP\b/i.test(metaText);
    const isWebDl = /\bWEB[ ._-]?DL\b/i.test(metaText);
    const isRemux = /\bREMUX\b/i.test(metaText);
    const isFullDisc = /\bFULL[ ._-]?DISC\b/i.test(metaText);
    const isBroadcast = /\b(?:UHDTV|HDTV|SDTV)\b/i.test(metaText);
    const isXvidDivx = /\b(?:XviD|DivX)\b/i.test(metaText);
    const explicitEncode = /\bENCODE\b/i.test(metaText);
    const knownOtherType = isWebRip || isWebDl || isRemux || isFullDisc || isBroadcast;
    const isEncode = explicitEncode || (!!settingsText && !knownOtherType);
    const isNonDisc = isEncode || isWebRip || isWebDl || isRemux || isBroadcast || isXvidDivx;
    const lstIssues = [];
    const lstNotes = [];

    if (isNonDisc && !container) lstNotes.push('MediaInfo does not list the container format.');
    if (isNonDisc && container && !/^(?:Matroska|MKV)$/i.test(container)) {
      const isTransportStream = /MPEG[ ._-]?TS|MPEG-2 Transport/i.test(container);
      const isMp4 = /^(?:MPEG-4|ISO Base Media)$/i.test(container);
      if (isBroadcast && isTransportStream) {
        // LST allows raw transport streams for TV broadcasts.
      } else if (isWebDl && isMp4) {
        const dvP5 = /\bDV\b/i.test(metaText) && /\b(?:P5|Profile\s*5)\b/i.test(metaText);
        const dvP20 = /\b3D\b/i.test(metaText) && /\bDV\b/i.test(metaText)
          && /\b(?:P20|Profile\s*20)\b/i.test(metaText);
        if (!dvP5 && !dvP20) lstIssues.push('WEB-DL MP4 is allowed only for DV Profile 5 or 3D DV Profile 20.');
      } else if (isXvidDivx && /^AVI$/i.test(container)) {
        // LST allows AVI for XviD/DivX with additional upload conditions.
      } else {
        lstIssues.push('LST requires MKV for this upload unless a listed exception applies.');
      }
    }

    if (isXvidDivx) {
      lstNotes.push('XviD/DivX uploads must be the only available version, include an upload note, and use the moderation queue.');
    }
    if (isWebRip) {
      if (!settingsText) lstIssues.push('LST requires encode settings for WEBRips.');
      lstNotes.push('Confirm the WEBRip source is stated.');
    }

    if (isEncode) {
      if (!settingsText) {
        lstIssues.push('Add encode settings to MediaInfo.');
      } else {
        const usesCrf = /\brc\s*=\s*crf\b/i.test(settingsText) || /\bcrf\s*=\s*[\d.]+/i.test(settingsText);
        const usesTwoPass = /\brc\s*=\s*2[- ]?pass\b/i.test(settingsText)
          || /\bpass(?:es)?\s*=\s*2\b/i.test(settingsText)
          || /\bstats-read\s*=\s*[1-9]\d*\b/i.test(settingsText);
        if (!usesCrf && !usesTwoPass) lstIssues.push('LST requires CRF or two-pass ABR.');
      }

      if (!hasSupportedCodec) {
        lstIssues.push('LST encodes must use x264, x265, or AV1 for anime.');
      } else {
        const encodedBy = [titleText(),
          document.querySelector('.torrent-header__title')?.textContent || '',
          settingsText, video['Encoded library'] || '', video['Encoded library name'] || ''].join(' ');
        // A dump can prove the encoder by itself: ctu/tu/rdoq params only exist
        // in x265 dumps, analyse/cabac/trellis only in x264 dumps.
        const hasX264 = /\bx264\b/i.test(encodedBy) || /(?:^|[\s/])(?:analyse|cabac|trellis|mbtree)=/.test(settingsText);
        const hasX265 = /\bx265\b/i.test(encodedBy) || /(?:^|[\s/])(?:ctu|min-cu-size|max-tu-size|tu-intra-depth|tu-inter-depth|rdoq-level|limit-tu)=/.test(settingsText);
        const is720OrLower = width > 0 && height > 0 && width <= 1280 && height <= 720;
        const hasHdr = hdr && !/^(?:no|sdr)$/i.test(hdr);

        if (is720OrLower) {
          if (!isAvc) lstIssues.push('LST requires x264 at 720p or lower.');
          else if (!hasX264) lstNotes.push('Confirm the AVC video was encoded with x264.');
        } else if (resolution === '1080p' && hasHdr && isAvc) {
          lstIssues.push('LST 1080p HDR encodes must use x265. Anime AV1 may also be allowed.');
        } else if (resolution === '2160p' && isAvc) {
          lstIssues.push('LST 2160p encodes must use x265, or AV1 for anime.');
        }

        if (isAvc && !hasX264 && !is720OrLower && !(resolution === '1080p' && hasHdr) && resolution !== '2160p') {
          lstNotes.push('Confirm the AVC video was encoded with x264.');
        }
        if (isHevc && !hasX265) {
          lstNotes.push('Confirm the HEVC video was encoded with x265.');
        }
        if (isAv1) {
          lstNotes.push('LST allows AV1 encodes for anime only. This script cannot check the title type.');
        }
      }

      if (width > 0 && width < 1280) {
        lstNotes.push('Below-HD encodes are allowed only when the source is below HD.');
      }
    }

    const addCheck = (label, issues, notes, scope) => {
      const messages = [...issues, ...notes];
      const status = issues.length ? 'Review (' + issues.length + ' points)'
        : notes.length ? 'Check (' + notes.length + ' points)' : 'No listed issues';
      const dd = el('dd', { text: status, title: scope + (messages.length ? '\n' + messages.join('\n') : '') });
      generalDl.append(el('dt', { text: label }), dd);
    };
    addCheck('Older device playback', dxva, [], 'Legacy H.264 Level 4.1 hardware-decoding profile (DXVA-era devices), not an LST rule.');
    if (isNonDisc) {
      addCheck('LST upload rules', lstIssues, lstNotes,
        'This checks only visible MediaInfo fields. It cannot check every LST rule.');
    }
    mediainfo.dataset[NS + 'Encode'] = '1';
  }

  /* ------------------------------------------------------------------ *
   * Blu-ray.com link (rebuild of "show / update Blu-ray.com link")
   * ------------------------------------------------------------------ */

  async function resolveBluray(id) {
    const key = `${NS}:br:${id}`;
    const cached = cacheGet(key, BR_TTL);
    if (cached) return cached;
    const searchUrl = `https://www.blu-ray.com/search/?quicksearch=1&quicksearch_keyword=${id}&section=theatrical`;
    try {
      const res = await gmRequest({ method: 'GET', url: searchUrl, timeout: 20000 });
      if (res.status && res.status !== 200) return searchUrl;
      const doc = new DOMParser().parseFromString(res.responseText || '', 'text/html');
      const first = doc.querySelector('.figure a[href*="/movies/"]') || doc.querySelector('.figure a');
      const href = first?.getAttribute('href');
      if (!href) return searchUrl;
      const url = href.startsWith('http') ? href : `https://www.blu-ray.com${href}`;
      cacheSet(key, url);
      return url;
    } catch {
      return searchUrl;
    }
  }

  async function mountBluray() {
    const id = imdbId();
    if (!id) return;
    if (!linksRow()) return;

    const url = await resolveBluray(id);

    // Another module may have rebuilt the links row while the request ran, so
    // re-read it instead of writing into a node that is no longer on the page.
    const row = linksRow();
    if (!row) return;

    const existing = row.querySelector('a[href*="blu-ray.com"]');
    if (existing) {
      // "update": replace a search URL with the resolved product page.
      if (existing.href.includes('/search/') && !url.includes('/search/')) existing.href = url;
      return;
    }
    if (row.querySelector('[data-wd="bluray"]')) return;
    row.append(el('a', {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: 'Blu-ray.com',
      text: 'Blu-ray',
      'data-wd': 'bluray'
    }));
  }

  /* ------------------------------------------------------------------ *
   * Requests / forum links on similar pages (rebuild of
   * "Requests on Similar" and "Comparison Forums on Similar")
   * ------------------------------------------------------------------ */

  function mountSimilarLinks() {
    if (document.getElementById(`${NS}-similar`)) return;
    const heading = document.querySelector('.torrent-meta__title, h1');
    if (!heading) return;
    // Never mount inside the title link (LST wraps h1 in one): the whole row
    // would become a link to the torrent.
    const after = heading.closest('.torrent-meta__header')
      || heading.closest('a')?.parentElement
      || heading;

    const tmdb = path().match(/\/torrents\/similar\/\d+\.(\d+)/)?.[1];
    const query = cleanTitle();
    const links = [];

    if (tmdb) {
      links.push(
        [`/requests?tmdbId=${tmdb}`, 'Requests', `Requests for TMDb ${tmdb}`],
        [`/requests?tmdbId=${tmdb}&unfilled=1`, 'Unfilled', `Unfilled requests for TMDb ${tmdb}`]
      );
    }
    if (query) {
      links.push([`/torrents?name=${encodeURIComponent(query)}`, 'Torrents', 'Torrents for this title']);
    }
    if (!links.length) return;

    const box = el('div', { class: `${NS}-links`, id: `${NS}-similar` });
    for (const [href, text, title] of links) {
      box.append(el('a', {
        href: `${location.origin}${href}`,
        target: '_blank',
        rel: 'noopener noreferrer',
        title,
        text
      }));
    }
    after.insertAdjacentElement('afterend', box);
  }

  /* ------------------------------------------------------------------ *
   * Keybinds
   * ------------------------------------------------------------------ */

  const nzbSearch = () => {
    const query = [cleanTitle(), releaseYear()].filter(Boolean).join(' ');
    window.open(`https://nzbgeek.info/geekseek.php?browseincludewords=${encodeURIComponent(query)}`, '_blank', 'noopener');
  };

  const youtubeSearch = () => {
    const query = [cleanTitle(), releaseYear(), 'trailer'].filter(Boolean).join(' ');
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, '_blank', 'noopener');
  };

  function openChip(host) {
    const chip = chipFor(host);
    if (!chip) { toast(`${host} link not found on this page`); return; }
    window.open(chip.href, '_blank', 'noopener');
  }

  const KEYBINDS = {
    s: () => openChip('imdb'),
    l: () => openChip('letterboxd'),
    m: () => openChip('tmdb'),
    x: () => {
      const link = document.querySelector('a[href*="blu-ray.com"]');
      if (link) window.open(link.href, '_blank', 'noopener');
      else toast('Blu-ray.com link not found on this page');
    },
    d: () => nzbSearch(),
    t: () => youtubeSearch(),
    e: () => {
      const currentPath = path().replace(/\/+$/, '');
      const editPath = currentPath.endsWith('/edit')
        ? currentPath.slice(0, -5) : currentPath + '/edit';
      location.href = location.origin + editPath;
    },
    b: () => { location.href = `${location.origin}/torrents`; }
  };

  let keybindsBound = false;

  function mountKeybinds() {
    if (keybindsBound) return;
    keybindsBound = true;

    document.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'
        || active.tagName === 'SELECT' || active.isContentEditable)) return;
      if (document.getElementById(`${NS}-settings-overlay`)) return;

      const key = (event.key || '').toLowerCase();
      if (!/^[a-z]$/.test(key) || !KEYBINDS[key]) return;
      event.preventDefault();
      KEYBINDS[key]();
    });
  }

  /* ------------------------------------------------------------------ *
   * Seeding time indicator
   * ------------------------------------------------------------------ */

  const SEED_TIMES = { 'lst.gg': '3 days if you download more than 10%' };


  function mountSeedtime() {
    if (document.getElementById(`${NS}-seed`)) return;
    if (!document.body) return;
    const text = SEED_TIMES['lst.gg'];
    if (!text) return;

    const tip = el('div', { class: `${NS}-seed-tip`, text: `Seed for at least ${text}.` });
    const icon = el('div', { class: `${NS}-seed`, id: `${NS}-seed`, text: '\u{1F331}', title: `Seed for at least ${text}.` });
    // The dock is position:fixed, which is already a positioned ancestor, so the
    // absolute tooltip anchors to it. Setting "relative" here would override
    // that and drop the whole dock into the page flow.
    icon.addEventListener('mouseenter', () => { tip.style.display = 'block'; });
    icon.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    dock().append(tip, icon);
  }
  /* ------------------------------------------------------------------ *
   * Torrent list: toolbar (filters, quick filter, random)
   * ------------------------------------------------------------------ */

  const ROW_CARDS = 'article.torrent-search-row, .torrent-search-row, article.similar-torrent-row';

  const listRows = () => [...document.querySelectorAll(ROW_CARDS)];

  function seederCount(row) {
    const cell = row.querySelector(
      '.torrent-search-row__stat--seeders, .similar-torrent-row__stat--seeders'
    );
    if (!cell) return null;
    // Keep commas and a K/M suffix, so "1,234" and "1.2K" do not read as 12.
    const text = (cell.textContent || '').trim();
    const match = text.match(/([\d.,]+)\s*([kKmM])?/);
    if (!match) return null;
    const base = parseFloat(match[1].replace(/,/g, ''));
    if (!Number.isFinite(base)) return null;
    const suffix = (match[2] || '').toLowerCase();
    const scale = suffix === 'k' ? 1e3 : suffix === 'm' ? 1e6 : 1;
    return Math.round(base * scale);
  }

  const BADGES = {
    freeleech: '.torrent-badges__item--freeleech',
    internal: '.torrent-badges__item--internal',
    highspeed: '.torrent-badges__item--highspeed',
    doubleupload: '.torrent-badges__item--double-upload',
    seeding: '.torrent-badges__item--seeding'
  };
  const rowHas = (row, kind) => !!row.querySelector(BADGES[kind]);

  const ROW_FILTERS = [
    { key: 'dead', label: '\u2620 Dead', test: (row) => seederCount(row) === 0 },
    { key: 'alive', label: '\u2618 Alive', test: (row) => (seederCount(row) ?? 0) > 0 },
    { key: 'freeleech', label: '\u2B50 Freeleech', test: (row) => rowHas(row, 'freeleech') },
    { key: 'internal', label: '\u2605 Internal', test: (row) => rowHas(row, 'internal') }
  ];

  let activeRowFilter = null;
  let quickFilterText = '';

  function applyRowVisibility() {
    const rows = listRows();
    if (!rows.length) return;
    const filter = ROW_FILTERS.find((f) => f.key === activeRowFilter);
    let shown = 0;
    for (const row of rows) {
      let visible = true;
      if (filter && !filter.test(row)) visible = false;
      if (visible && quickFilterText) {
        visible = (row.textContent || '').toLowerCase().includes(quickFilterText);
      }
      const filtering = !!(activeRowFilter || quickFilterText);
      const savedFlag = NS + 'DisplaySaved';
      const savedDisplay = NS + 'OriginalDisplay';
      if (filtering) {
        if (!row.dataset[savedFlag]) {
          row.dataset[savedDisplay] = row.style.display;
          row.dataset[savedFlag] = '1';
        }
        row.style.display = visible ? row.dataset[savedDisplay] : 'none';
      } else if (row.dataset[savedFlag]) {
        row.style.display = row.dataset[savedDisplay];
        delete row.dataset[savedFlag];
        delete row.dataset[savedDisplay];
      }
      if (visible) shown += 1;
    }
    const counter = document.querySelector(`#${NS}-toolbar .${NS}-count`);
    if (counter) counter.textContent = (activeRowFilter || quickFilterText) ? `${shown}/${rows.length} shown` : '';
  }

  function mountToolbar() {
    if (document.getElementById(`${NS}-toolbar`)) return;
    const rows = listRows();
    if (!rows.length) return;

    const listEl = document.querySelector('.torrent-results__list');
    const mount = listEl || document.querySelector('.similar-torrents-list') || rows[0];
    if (!mount) return;

    const bar = el('div', { class: `${NS}-toolbar`, id: `${NS}-toolbar` });

    if (settings.quickFilter) {
      const input = el('input', { type: 'search', placeholder: 'Filter torrents\u2026', 'aria-label': 'Filter torrents' });
      input.addEventListener('input', () => {
        quickFilterText = input.value.trim().toLowerCase();
        applyRowVisibility();
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { input.value = ''; quickFilterText = ''; applyRowVisibility(); }
      });
      bar.append(input);
    }

    if (settings.torrentFilters) {
      for (const filter of ROW_FILTERS) {
        const button = el('button', { type: 'button', 'aria-pressed': 'false', text: filter.label, title: filter.label });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          activeRowFilter = activeRowFilter === filter.key ? null : filter.key;
          bar.querySelectorAll('button[aria-pressed]').forEach((btn) => {
            btn.setAttribute('aria-pressed', String(btn === button && activeRowFilter === filter.key));
          });
          applyRowVisibility();
        });
        bar.append(button);
      }
    }

    if (settings.randomTorrent) {
      // Pick from the rows on screen: ids are not contiguous.
      // Take the canonical detail link wherever it sits in the row.
      const linkSet = new Set();
      for (const row of rows) {
        const link = [...row.querySelectorAll('a[href*="/torrents/"]')]
          .find((a) => /^\/torrents\/\d+\/?$/.test(new URL(a.href, location.href).pathname));
        if (link) linkSet.add(link);
      }
      const links = [...linkSet];
      if (links.length) {
        const button = el('button', { type: 'button', text: '\u{1F3B2} Random', title: 'Open a random torrent from this page' });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          location.href = links[Math.floor(Math.random() * links.length)].href;
        });
        bar.append(button);
      }
    }

    if (settings.highlighter) {
      bar.append(el('span', {
        class: NS + '-hl-hint',
        text: 'Hover a stripe to see its colour and tag.'
      }));
    }
    bar.append(el('span', { class: `${NS}-count` }));
    if (listEl) listEl.insertAdjacentElement('beforebegin', bar);
    else if (mount === rows[0]) mount.insertAdjacentElement('beforebegin', bar);
    else mount.prepend(bar);
  }

  /* ------------------------------------------------------------------ *
   * Row highlighting
   * ------------------------------------------------------------------ */

  // Row highlights use no red. A tinted row must never read as "something is wrong".
  // Order is both priority and bar order. Each matching attribute adds one 5px
  // bar, and the row is washed with the first attribute's tint.
  const HL_KINDS = [
    { on: 'hlFreeleech', label: 'Freeleech', colorName: 'Amber', color: '#e3b341', wash: 'rgba(227,179,65,.18)', tag: 'Freeleech', test: (row) => rowHas(row, 'freeleech') },
    { on: 'hlDouble', label: 'Double upload', colorName: 'Blue', color: '#4d8dff', wash: 'rgba(77,141,255,.16)', tag: 'Double upload', test: (row) => rowHas(row, 'doubleupload') },
    { on: 'hlSeeding', label: 'You are seeding', colorName: 'Teal', color: '#2fb3a3', wash: 'rgba(47,179,163,.17)', tag: 'Seeding', test: (row) => rowHas(row, 'seeding') },
    { on: 'hlDead', label: 'Dead', colorName: 'Grey', color: '#7b8494', wash: 'rgba(123,132,148,.20)', tag: '0 seeders', test: (row, seeders) => seeders === 0 },
    { on: 'hlHighspeed', label: 'High speed', colorName: 'Green', color: '#5bbf6a', wash: 'rgba(91,191,106,.16)', tag: 'High speed', test: (row) => rowHas(row, 'highspeed') },
    { on: 'hlInternal', label: 'Internal', colorName: 'Violet', color: '#9d7cf4', wash: 'rgba(157,124,244,.16)', tag: 'Internal', test: (row) => rowHas(row, 'internal') },
    { on: 'hlLowSeed', label: 'Low seeders', colorName: 'Orange', color: '#e0913f', wash: 'rgba(224,145,63,.16)', tag: 'Low seeders', test: (row, seeders, lowMax) => seeders != null && seeders > 0 && seeders <= lowMax }
  ];

  // A missing key (settings saved before that toggle existed) counts as on.
  const hlOn = (key) => settings[key] !== false;

  function rowHighlights(row, seeders, lowMax) {
    return HL_KINDS.filter((kind) => hlOn(kind.on) && kind.test(row, seeders, lowMax));
  }

  function paintHighlight(row, kinds, lowMax) {
    const flag = NS + 'Painted';
    const originalShadow = NS + 'OriginalShadow';
    const originalPosition = NS + 'OriginalPosition';
    const railSignature = NS + 'HighlightSignature';
    row.classList.toggle(NS + '-hl', kinds.length > 0);

    let rail = [...row.children].find((child) => child.classList.contains(NS + '-hl-rail'));
    if (!kinds.length) {
      if (rail) rail.remove();
      delete row.dataset[railSignature];
      if (row.dataset[flag]) {
        row.style.boxShadow = row.dataset[originalShadow];
        if (row.dataset[NS + 'PositionChanged']) {
          row.style.position = row.dataset[originalPosition];
          delete row.dataset[originalPosition];
          delete row.dataset[NS + 'PositionChanged'];
        }
        delete row.dataset[flag];
        delete row.dataset[originalShadow];
      }
      return;
    }

    if (!row.dataset[flag]) {
      row.dataset[originalShadow] = row.style.boxShadow;
      row.dataset[flag] = '1';
    }
    if (getComputedStyle(row).position === 'static') {
      row.dataset[originalPosition] = row.style.position;
      row.style.position = 'relative';
      row.dataset[NS + 'PositionChanged'] = '1';
    }

    const wash = 'inset 0 0 0 9999px ' + kinds[0].wash;
    const savedShadow = row.dataset[originalShadow];
    row.style.boxShadow = savedShadow ? wash + ', ' + savedShadow : wash;

    const signature = kinds.map((kind) => kind.on + ':' + (kind.on === 'hlLowSeed' ? lowMax : '')).join('|');
    if (!rail) {
      rail = el('div', {
        class: NS + '-hl-rail',
        'aria-label': 'Torrent row colour labels'
      });
      row.append(rail);
    }
    if (row.dataset[railSignature] !== signature) {
      rail.replaceChildren(...kinds.map((kind, index) => {
        const detail = kind.colorName + ' (' + kind.color + ') / ' + kind.tag;
        const label = kind.colorName + ' / ' + kind.tag
          + (kind.on === 'hlLowSeed' ? ' (up to ' + lowMax + ' seeders)' : '');
        return el('span', {
          class: NS + '-hl-rail-item',
          style: '--u3dtk-hl-color:' + kind.color + ';left:' + (index * 5) + 'px',
          'data-label': label,
          tabindex: '0',
          role: 'img',
          'aria-label': detail,
          title: detail
        });
      }));
      row.dataset[railSignature] = signature;
    }
    row.dataset[flag] = '1';
  }

  function highlightRows() {
    const configured = Number(settings.lowSeedMax);
    const lowMax = Number.isFinite(configured) ? configured : 2;
    for (const row of listRows()) {
      paintHighlight(row, rowHighlights(row, seederCount(row), lowMax), lowMax);
    }
  }

  /* ------------------------------------------------------------------ *
   * Resolution quick filters
   * ------------------------------------------------------------------ */

  const RES_GROUPS = [
    { key: 'uhd', label: 'Any UHD', pattern: /(2160|4320|4k|uhd)/i },
    { key: 'hd', label: 'Any HD', pattern: /(720|1080|\bhd\b)/i },
    { key: 'sd', label: 'Any SD', pattern: /(480|576|\bsd\b)/i }
  ];

  const resolutionLabel = (input) => (input.closest('label')?.textContent || input.parentElement?.textContent || '');

  function mountResolutionBar() {
    if (document.getElementById(`${NS}-res`)) return;

    const legend = [...document.querySelectorAll('legend, .form__legend')]
      .find((node) => /^resolution$/i.test((node.textContent || '').trim()));
    if (!legend) return;

    const group = legend.closest('.form__group') || legend.parentElement;
    if (!group) return;

    const fieldset = group.querySelector('.form__fieldset-checkbox-container') || group;
    const inputs = [...fieldset.querySelectorAll('input[type="checkbox"]')];
    if (inputs.length < 2) return;

    const buckets = new Map();
    for (const input of inputs) {
      const haystack = `${input.value} ${resolutionLabel(input)}`;
      const bucket = RES_GROUPS.find((candidate) => candidate.pattern.test(haystack));
      if (!bucket) continue;
      if (!buckets.has(bucket.key)) buckets.set(bucket.key, []);
      buckets.get(bucket.key).push(input);
    }
    if (!buckets.size) return;

    const bar = el('div', { class: `${NS}-resbar`, id: `${NS}-res` });
    bar.append(el('span', { class: `${NS}-reslabel`, text: 'Resolution:' }));

    for (const bucket of RES_GROUPS) {
      const targets = buckets.get(bucket.key);
      if (!targets?.length) continue;
      const button = el('button', {
        type: 'button',
        'aria-pressed': 'false',
        text: bucket.label,
        title: targets.map((input) => resolutionLabel(input).trim()).join(', ')
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', String(next));
        for (const input of targets) {
          if (input.checked === next) continue;
          input.checked = next;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      bar.append(button);
    }

    const clear = el('button', { type: 'button', text: 'Clear', title: 'Uncheck every resolution' });
    clear.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      bar.querySelectorAll('button[aria-pressed]').forEach((btn) => btn.setAttribute('aria-pressed', 'false'));
      for (const input of inputs) {
        if (!input.checked) continue;
        input.checked = false;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    bar.append(clear);
    // The checkbox column is a few dozen pixels wide inside the filter panel, so
    // a bar there wraps into a tall stack: put it under the whole search form.
    const form = legend.closest('form');
    (form || fieldset).insertAdjacentElement('afterend', bar);
  }

  /* ------------------------------------------------------------------ *
   * Poster hover zoom
   * ------------------------------------------------------------------ */

  function mountPosterZoom() {
    if (document.getElementById(`${NS}-zoom`)) return;

    const SELECTOR = '.torrent-search-row__poster-img, .torrent-search-row__poster';
    if (!document.querySelector(SELECTOR)) return;

    const overlay = el('div', { class: `${NS}-zoom`, id: `${NS}-zoom` });
    document.body.append(overlay);
    let active = null;

    const sourceFor = (node) => {
      const img = node.tagName === 'IMG' ? node : node.querySelector('img');
      if (!img) return null;
      const src = img.currentSrc || img.src || img.dataset.src || img.dataset.lazySrc;
      if (!src) return null;
      return src.replace(/\/w\d+(?:_and_h\d+_bestv2)?\//, '/w500/');
    };

    document.addEventListener('mouseover', (event) => {
      const node = event.target.closest?.(SELECTOR);
      if (!node || node === active) return;
      const src = sourceFor(node);
      if (!src) return;
      active = node;
      overlay.style.backgroundImage = `url("${src}")`;
      overlay.style.display = 'block';
    });

    document.addEventListener('mousemove', (event) => {
      if (!active) return;
      const W = 300, H = 450, PAD = 12;
      let left = event.clientX + 18;
      if (left + W + PAD > window.innerWidth) left = event.clientX - W - 18;
      left = Math.max(PAD, left);
      let top = event.clientY - H / 2;
      top = Math.max(PAD, Math.min(top, window.innerHeight - H - PAD));
      overlay.style.left = `${left}px`;
      overlay.style.top = `${top}px`;
    });

    document.addEventListener('mouseout', (event) => {
      const node = event.target.closest?.(SELECTOR);
      if (!node) return;
      const to = event.relatedTarget;
      if (to && node.contains(to)) return;
      active = null;
      overlay.style.display = 'none';
    });
  }

  /* ------------------------------------------------------------------ *
   * Search by meta link
   * ------------------------------------------------------------------ */

  const META_SITES = [
    { host: 'imdb.com', ids: ['autoimdb'], pattern: /\/title\/(tt\d{6,})(?:\/|$)/i, id: (m) => m[1] },
    { host: 'themoviedb.org', ids: ['auto_tmdb_movie', 'auto_tmdb_tv', 'tmdb_movie_id', 'tmdb_tv_id'], pattern: /\/(movie|tv)\/(\d+)(?:\/|$)/i, id: (m) => m[2], type: (m) => (m[1].toLowerCase() === 'tv' ? 'tv' : 'movie') },
    { host: 'thetvdb.com', ids: ['autotvdb'], pattern: /\/(?:series\/(\d+)|dereferrer\/(series|movie)\/(\d+))(?:\/|$)/i, id: (m) => m[1] || m[3], type: (m) => (m[2]?.toLowerCase() === 'movie' ? 'movie' : 'tv') },
    { host: 'myanimelist.net', ids: ['automal'], pattern: /\/anime\/(\d+)(?:\/|$)/i, id: (m) => m[1] }
  ];

  // Prefer an ID field for the media type in the link.
  const idBoxFor = (site, type = '') => {
    const typedIds = type ? site.ids.filter((id) => id.split('_').includes(type)) : [];
    const ids = typedIds.length ? typedIds : site.ids.filter((id) => !id.split('_').some((part) => part === 'movie' || part === 'tv'));
    return ids.map((id) => document.getElementById(id)).find(Boolean) || null;
  };
  const allIdBoxes = () => META_SITES.flatMap((site) => site.ids)
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  function setField(input, value) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setCategory(type) {
    const wanted = type === 'tv' ? '2' : '1';
    const select = document.getElementById('autocat') || document.getElementById('category_id');
    if (!select || select.tagName !== 'SELECT') return;
    if (![...select.options].some((option) => option.value === wanted)) return;
    if (select.value === wanted) return;
    select.value = wanted;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function waitForIdBox(site, type, timeout = 3000) {
    const current = idBoxFor(site, type);
    if (current) return Promise.resolve(current);
    if (!document.body || !window.MutationObserver) return Promise.resolve(null);

    return new Promise((resolve) => {
      let timer;
      const observer = new MutationObserver(() => {
        const field = idBoxFor(site, type);
        if (!field) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve(field);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      timer = setTimeout(() => {
        observer.disconnect();
        resolve(idBoxFor(site, type));
      }, timeout);
    });
  }

  let metaLinkVersion = 0;
  let metaLinkCategoryVersion = 0;

  async function fillFromMetaUrl(raw, sourceField) {
    const version = ++metaLinkVersion;
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) return false;

    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

    for (const site of META_SITES) {
      const host = parsed.hostname.toLowerCase();
      if (host !== site.host && !host.endsWith('.' + site.host)) continue;
      const match = parsed.pathname.match(site.pattern);
      if (!match) continue;
      const id = site.id(match);
      const type = site.type ? site.type(match) : '';
      const category = document.getElementById('autocat') || document.getElementById('category_id');
      const categoryBefore = category?.value;
      const wantedCategory = type === 'tv' ? '2' : '1';
      if (type) {
        setCategory(type);
        if (category && String(category.value) === wantedCategory) metaLinkCategoryVersion = version;
      }
      const target = await waitForIdBox(site, type);
      const current = version === metaLinkVersion && (!sourceField || sourceField.value.trim() === url);
      if (!target || !current) {
        const liveCategory = document.getElementById('autocat') || document.getElementById('category_id');
        if (type && metaLinkCategoryVersion === version && categoryBefore != null
          && String(categoryBefore) !== wantedCategory && String(liveCategory?.value) === wantedCategory) {
          liveCategory.value = categoryBefore;
          liveCategory.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return false;
      }

      // A pasted link replaces whatever the other id boxes held.
      for (const field of [document.getElementById('title'), sourceField, document.getElementById('name'), ...allIdBoxes()]) {
        if (field?.value) setField(field, '');
      }
      setField(target, id);
      toast('Filled ' + target.id + ' with ' + id);
      return true;
    }
    if (META_SITES.some((site) => parsed.hostname.toLowerCase() === site.host
      || parsed.hostname.toLowerCase().endsWith('.' + site.host))) {
      toast('This page has no ID fields. Paste the link on an upload or request page.');
    }
    return false;
  }

  function mountSearchByLink() {
    const searchBox = document.getElementById('title') || document.getElementById('name');
    if (!searchBox || !allIdBoxes().length || searchBox.dataset[`${NS}Bound`] === '1') return;
    searchBox.dataset[`${NS}Bound`] = '1';

    const handler = debounce(() => {
      const raw = searchBox.value.trim();
      if (raw) fillFromMetaUrl(raw, searchBox).catch(() => toast('Could not read that link'));
    }, 120);

    searchBox.addEventListener('input', handler);
    searchBox.addEventListener('paste', () => setTimeout(handler, 0));
  }

  /* ------------------------------------------------------------------ *
   * TMDB ID autofill on upload / request pages
   * ------------------------------------------------------------------ */

  const TMDB_GENRES = {
    28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
    99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
    27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction',
    10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western'
  };

  let tmdbFetchVersion = 0;

  async function fetchTmdbIds() {
    const version = ++tmdbFetchVersion;
    const titleInput = document.getElementById('title');
    const category = document.getElementById('autocat') || document.getElementById('category_id');
    if (!titleInput || !category) return;

    const raw = titleInput.value.trim();
    if (!raw) { toast('Enter a title first'); return; }

    const type = String(category.value) === '2' ? 'tv' : 'movie';
    const wantedCategory = type === 'tv' ? '2' : '1';
    const isCurrent = () => {
      const liveTitle = document.getElementById('title');
      const liveCategory = document.getElementById('autocat') || document.getElementById('category_id');
      return version === tmdbFetchVersion && liveTitle?.value.trim() === raw
        && String(liveCategory?.value) === wantedCategory;
    };
    const year = raw.match(/\b(19|20)\d{2}\b/)?.[0] || '';
    const query = raw.replace(/\b(19|20)\d{2}\b/g, '').replace(/\b\d{3,4}[pi]\b/gi, '').trim();

    const key = encodeURIComponent(settings.tmdbKey);
    const searchUrl = `https://api.themoviedb.org/3/search/${type}?api_key=${key}&language=en-US`
      + `&query=${encodeURIComponent(query)}&page=1&include_adult=false${year ? `&year=${year}` : ''}`;

    try {
      const searchRes = await gmRequest({ url: searchUrl, timeout: 20000 });
      if (!isCurrent()) return;
      if (searchRes.status === 401) { toast('TMDb API key is not valid'); return; }
      if (searchRes.status && searchRes.status !== 200) {
        toast(`TMDb request failed (HTTP ${searchRes.status})`);
        return;
      }
      const search = parseJson(searchRes.responseText);
      const hit = search?.results?.[0];
      if (!hit) { toast('No TMDb match'); return; }

      const extRes = await gmRequest({
        url: `https://api.themoviedb.org/3/${type}/${hit.id}/external_ids?api_key=${key}`,
        timeout: 20000
      });
      if (!isCurrent()) return;
      const ext = parseJson(extRes.responseText) || {};

      const set = (id, value) => {
        const field = document.getElementById(id);
        if (field && value) setField(field, String(value));
      };
      set(type === 'tv' ? 'auto_tmdb_tv' : 'auto_tmdb_movie', hit.id);
      // The request form keeps one id per media type.
      set(type === 'tv' ? 'tmdb_tv_id' : 'tmdb_movie_id', hit.id);
      set('autoimdb', (ext.imdb_id || '').replace('tt', ''));
      set('autotvdb', ext.tvdb_id);
      set('autokeywords', (hit.genre_ids || []).map((g) => TMDB_GENRES[g]).filter(Boolean).join(', '));

      toast(`TMDb: ${hit.title || hit.name} (${hit.id})`);
    } catch (e) {
      warn('TMDb request failed', e?.message || e);
      toast('TMDb lookup failed');
    }
  }

  const isRequestCreate = () => /^\/requests\/create/.test(path());

  // Request page: search TMDb by title, pick one result, and fill title, year,
  // category and all ID fields in one step.
  function mountRequestSearch(form, titleBox) {
    if (document.getElementById(`${NS}-req-search`)) return;

    const key = () => encodeURIComponent(settings.tmdbKey);
    let searchVersion = 0;
    let pickVersion = 0;
    const input = el('input', {
      type: 'search',
      id: `${NS}-req-input`,
      placeholder: 'Movie or TV title\u2026',
      'aria-label': 'Search TMDb for a title'
    });
    const button = el('button', { type: 'button', id: `${NS}-req-go`, text: 'Search TMDb' });
    const results = el('div', { class: `${NS}-req-results`, 'aria-live': 'polite' });
    const wrap = el('div', { class: `${NS}-toolbar`, id: `${NS}-req-search` }, input, button,
      el('span', { class: `${NS}-muted`, text: 'Pick a result to fill the form.' }), results);

    const fill = (id, value) => {
      const field = document.getElementById(id);
      if (field && value) setField(field, String(value));
    };

    const pick = async (hit, sourceVersion) => {
      const version = ++pickVersion;
      const isCurrent = () => version === pickVersion && sourceVersion === searchVersion;
      const currentTitleBox = document.getElementById('title') || titleBox;
      const originalTitle = currentTitleBox.value;
      const type = hit.media_type === 'tv' ? 'tv' : 'movie';
      const name = hit.title || hit.name || '';
      const date = hit.release_date || hit.first_air_date || '';
      const year = date.slice(0, 4);
      try {
        setCategory(type);
        const requestIdBox = await waitForIdBox(META_SITES[1], type);
        if (!isCurrent()) return;
        if (!requestIdBox) { toast('Could not find the TMDb ID field'); return; }

        const res = await gmRequest({
          url: `https://api.themoviedb.org/3/${type}/${hit.id}/external_ids?api_key=${key()}`,
          timeout: 20000
        });
        if (res.status === 401) { toast('TMDb API key is not valid'); return; }
        if (!isCurrent()) return;
        const ext = parseJson(res.responseText) || {};
        const category = document.getElementById('autocat') || document.getElementById('category_id');
        const wantedCategory = type === 'tv' ? '2' : '1';
        if (category && String(category.value) !== wantedCategory) {
          toast('Category changed. Pick the result again.');
          return;
        }
        const currentIdBox = idBoxFor(META_SITES[1], type);
        if (!currentIdBox) { toast('Could not find the TMDb ID field'); return; }

        if (currentTitleBox.value !== originalTitle) {
          toast('Title changed. Pick the result again.');
          return;
        }
        setField(currentTitleBox, year ? `${name} (${year})` : name);
        setField(currentIdBox, String(hit.id));
        fill(type === 'tv' ? 'auto_tmdb_tv' : 'auto_tmdb_movie', hit.id);
        fill('autoimdb', (ext.imdb_id || '').replace('tt', ''));
        fill('imdb_id', ext.imdb_id);
        fill('autotvdb', ext.tvdb_id);
        fill('autokeywords', (hit.genre_ids || []).map((g) => TMDB_GENRES[g]).filter(Boolean).join(', '));
        results.textContent = '';
        toast(`Filled: ${name}${year ? ` (${year})` : ''}`);
      } catch (e) {
        warn('TMDb lookup failed', e?.message || e);
        toast('TMDb lookup failed');
      }
    };

    const search = async () => {
      const raw = input.value.trim() || titleBox.value.trim();
      if (!raw) { toast('Enter a title first'); return; }
      const version = ++searchVersion;
      pickVersion += 1;
      const year = raw.match(/\b(19|20)\d{2}\b/)?.[0] || '';
      const query = raw.replace(/\b(19|20)\d{2}\b/g, '').trim();
      button.disabled = true;
      results.textContent = '';
      try {
        const res = await gmRequest({
          url: `https://api.themoviedb.org/3/search/multi?api_key=${key()}&language=en-US&query=${encodeURIComponent(query)}&page=1&include_adult=false`,
          timeout: 20000
        });
        if (version !== searchVersion) return;
        if (res.status === 401) { toast('TMDb API key is not valid'); return; }
        if (res.status && res.status !== 200) { toast(`TMDb request failed (HTTP ${res.status})`); return; }
        const data = parseJson(res.responseText);
        const hits = (data?.results || [])
          .filter((h) => h.media_type === 'movie' || h.media_type === 'tv')
          .filter((h) => !year || (h.release_date || h.first_air_date || '').startsWith(year))
          .slice(0, 6);
        if (!hits.length) { toast('No TMDb match'); return; }
        for (const hit of hits) {
          const name = hit.title || hit.name || '';
          const date = hit.release_date || hit.first_air_date || '';
          const item = el('button', { type: 'button', class: `${NS}-req-item` },
            el('span', { text: name }),
            el('small', { text: `${date.slice(0, 4) || '?'} \u00b7 ${hit.media_type === 'tv' ? 'TV' : 'Movie'}` }));
          item.addEventListener('click', (event) => { event.preventDefault(); pick(hit, version); });
          results.append(item);
        }
      } catch (e) {
        warn('TMDb search failed', e?.message || e);
        toast('TMDb search failed');
      } finally {
        if (version === searchVersion) button.disabled = false;
      }
    };

    input.addEventListener('input', () => {
      searchVersion += 1;
      pickVersion += 1;
      results.textContent = '';
      button.disabled = false;
    });
    button.addEventListener('click', (event) => { event.preventDefault(); search(); });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); search(); }
    });
    form.prepend(wrap);
  }

  function mountAutofill() {
    const titleBox = document.getElementById('title');
    // LST's request form has no id on the <form>, so fall back to #title.
    const form = document.querySelector('#upload-form, form.torrent-upload-form')
      || titleBox?.closest('form');
    if (!form || !titleBox || !settings.tmdbKey) return;

    if (settings.autofillIds && !document.getElementById(`${NS}-fetch`)) {
      const button = el('button', {
        type: 'button',
        id: `${NS}-fetch`,
        class: 'form__button form__button--text',
        text: 'Fetch IDs',
        title: 'Fill TMDb/IMDb/TVDB IDs from the title'
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        fetchTmdbIds();
      });
      form.prepend(el('div', { class: `${NS}-toolbar` }, button,
        el('span', { class: `${NS}-muted`, text: 'Title + year, pick a category, then fetch.' })));
    }
    if (settings.requestSearch && isRequestCreate()) mountRequestSearch(form, titleBox);
  }

  /* ------------------------------------------------------------------ *
   * Chat bot hider
   * ------------------------------------------------------------------ */

  let hideBots = true;

  function mountBotHider() {
    const container = document.querySelector('.chatV2__messages');
    if (!container) return;

    const normalName = (name) => String(name || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const names = (settings.botNames || '').split(',').map(normalName).filter(Boolean);
    const MESSAGE_SELECTOR = '.chatV2__message';

    const apply = () => {
      const nodes = [...container.querySelectorAll(MESSAGE_SELECTOR)];
      for (const node of nodes) {
        const authorLink = node.querySelector('a[href*="/users/"]');
        const match = authorLink?.pathname.match(/\/users\/([^/]+)/);
        let author = '';
        try { author = decodeURIComponent(match?.[1] || ''); } catch { author = match?.[1] || ''; }
        node.classList.toggle(`${NS}-hidden`, hideBots && names.includes(normalName(author)));
      }
    };

    apply();

    if (document.getElementById(`${NS}-bh`)) return;
    const header = document.querySelector('.chatV2__columnHeaderActions');
    if (!header) return;

    const box = el('input', { type: 'checkbox', id: `${NS}-bh` });
    box.checked = hideBots;
    box.addEventListener('change', () => { hideBots = box.checked; apply(); });
    header.append(el('label', { class: `${NS}-bh-toggle`, for: `${NS}-bh` }, box, el('span', { text: 'Hide bots' })));
  }

  /* ------------------------------------------------------------------ *
   * Forum bookmarks
   * ------------------------------------------------------------------ */

  const FB_KEY = `${NS}:bookmarks`;

  const fbLoad = () => {
    const list = store.get(FB_KEY, []);
    if (!Array.isArray(list)) return [];
    return list
      .filter((b) => b && typeof b === 'object' && /^(?:\d+|topic-\d+)$/.test(String(b.id || '')) && safeLstUrl(b.url))
      .map((b) => ({ ...b, id: String(b.id), url: safeLstUrl(b.url) }));
  };
  const fbSave = (list) => store.set(FB_KEY, list.slice(0, 200));

  function fbPostId() {
    const fromPath = path().match(/\/forums?\/topics\/\d+\/posts\/(\d+)/);
    if (fromPath) return fromPath[1];
    const fromQuery = location.search.match(/[?&]post=(\d+)/);
    if (fromQuery) return fromQuery[1];
    // LST exposes topic pages without per-post URLs.
    const topic = path().match(/\/forums?\/topics\/(\d+)/);
    return topic ? `topic-${topic[1]}` : null;
  }

  function fbRenderPanel() {
    const panel = document.getElementById(`${NS}-fb-panel`);
    if (!panel) return;
    const list = fbLoad();
    panel.textContent = '';
    panel.append(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;' },
      el('strong', { text: `Bookmarks (${list.length})` }),
      el('button', { type: 'button', text: '\u00D7', onclick: () => { panel.style.display = 'none'; } })));

    if (!list.length) {
      panel.append(el('div', { class: `${NS}-muted`, text: 'No bookmarks yet.' }));
      return;
    }
    for (const entry of list) {
      const item = el('div', { class: `${NS}-fb-item` });
      const link = el('a', { href: entry.url, text: entry.title || entry.url });
      const remove = el('button', { type: 'button', text: '\u2715', title: 'Remove' });
      remove.addEventListener('click', () => {
        fbSave(fbLoad().filter((b) => b.id !== entry.id));
        fbRenderPanel();
      });
      item.append(el('div', {}, link, el('div', { class: `${NS}-muted`, text: entry.topic || '' })), remove);
      panel.append(item);
    }
  }

  function mountForumBookmarks() {
    const id = fbPostId();
    if (!id) return;

    const post = /^\d+$/.test(id) ? document.getElementById('post-' + id) : null;
    const toolbar = post?.querySelector('.post__header-actions, .post__toolbar')
      || document.querySelector('.post__header-actions, .post__toolbar');
    if (toolbar && !document.querySelector(`#${NS}-fb-btn`)) {
      const saved = fbLoad().some((b) => b.id === id);
      const button = el('button', {
        type: 'button',
        id: `${NS}-fb-btn`,
        class: `${NS}-fb-btn`,
        text: saved ? '\u2605 Saved' : '\u2606 Bookmark'
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        const list = fbLoad();
        if (list.some((b) => b.id === id)) {
          fbSave(list.filter((b) => b.id !== id));
          button.textContent = '\u2606 Bookmark';
        } else {
          fbSave([{
            id,
            url: location.href,
            title: (document.title || '').slice(0, 160),
            topic: (document.querySelector('.topic-title, h1')?.textContent || '')
              .replace(/\s+/g, ' ').trim().slice(0, 160),
            ts: Date.now()
          }, ...list]);
          button.textContent = '\u2605 Saved';
        }
      });

      if (toolbar.classList.contains('post__toolbar')) {
        toolbar.append(el('li', { class: 'post__toolbar-item' }, button));
      } else {
        toolbar.append(button);
      }
    }

    if (document.getElementById(`${NS}-fb-toggle`)) return;
    const toggle = el('button', { type: 'button', id: `${NS}-fb-toggle`, class: `${NS}-fb-toggle`, text: '\u2605 Bookmarks' });
    const panel = el('div', { class: `${NS}-fb-panel`, id: `${NS}-fb-panel` });
    toggle.addEventListener('click', () => {
      const open = panel.style.display === 'block';
      panel.style.display = open ? 'none' : 'block';
      if (!open) fbRenderPanel();
    });
    dock().append(toggle);
    document.body.append(panel);
  }

  /* ------------------------------------------------------------------ *
   * Time adjuster
   * ------------------------------------------------------------------ */

  // LST prints the server clock as "2026-12-10 16:49:39"
  // with no zone. A bare "YYYY-MM-DD HH:MM:SS" is read as local time by the
  // browser, which is wrong: the value is UTC. Add the zone before parsing.
  function parseServerTime(raw) {
    const text = String(raw || '').trim();
    const parts = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (parts) {
      return new Date(Date.UTC(
        Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]),
        Number(parts[4]), Number(parts[5]), Number(parts[6] || 0)
      ));
    }
    return new Date(text);
  }

  function adjustTimes() {
    for (const node of document.querySelectorAll('time[datetime]')) {
      const iso = node.getAttribute('datetime');
      if (!iso) continue;
      const date = parseServerTime(iso);
      if (Number.isNaN(date.getTime())) continue;
      node.title = date.toLocaleString();
    }
  }

  /* ------------------------------------------------------------------ *
   * Seeding duty tracker
   * ------------------------------------------------------------------ */

  // Correct source: the user's own history page (/users/<name>/torrents),
  // which lists each peer's Started/Completed times, downloaded size and
  // accumulated seedtime. LST rule (Rules page): seed at least 3 days once
  // more than 10% is downloaded, seedtime starts at 100%, and the required
  // seedtime must be completed within 21 days after downloading. Rows with
  // the site's "seeding" badge are still remembered as a fallback.
  const DUTY_KEY = `${NS}:seed-duties`;
  const DUTY_DAYS = 21;
  const DUTY_NEED_SEC = 3 * 86400;
  const DAY_MS = 86400000;

  const dutyLoad = () => {
    const list = store.get(DUTY_KEY, []);
    return Array.isArray(list)
      ? list.filter((d) => d && typeof d === 'object' && /^\d+$/.test(String(d.id)) && Number.isFinite(d.first))
        .map((d) => ({ ...d, id: String(d.id), url: '/torrents/' + d.id }))
      : [];
  };
  const dutySave = (list) => store.set(DUTY_KEY, list.slice(0, 300));

  function dutyRecord() {
    const rows = listRows();
    if (!rows.length) return;
    const list = dutyLoad();
    const now = Date.now();
    let changed = false;
    for (const row of rows) {
      if (!rowHas(row, 'seeding')) continue;
      const link = [...row.querySelectorAll('a[href*="/torrents/"]')]
        .find((a) => /^\/torrents\/\d+\/?$/.test(new URL(a.href, location.href).pathname));
      if (!link) continue;
      const id = link.pathname.match(/(\d+)\/?$/)?.[1];
      if (!id) continue;
      const name = (row.querySelector('.torrent-search-row__name')?.textContent || '')
        .replace(/\s+/g, ' ').trim().slice(0, 140);
      const found = list.find((d) => d.id === id);
      if (found) {
        if (name && found.name !== name) { found.name = name; changed = true; }
        if (now - (found.last || 0) > DAY_MS) { found.last = now; changed = true; }
      } else {
        list.push({ id, name, url: `/torrents/${id}`, first: now, last: now });
        changed = true;
      }
    }
    // Keep a grace period past 21 days, then drop the row.
    const kept = list.filter((d) => now - d.first < 45 * DAY_MS);
    if (changed || kept.length !== list.length) dutySave(kept);
  }

  const dutyParseDuration = (text) => {
    let sec = 0;
    let seen = false;
    for (const m of String(text || '').matchAll(/([\d.]+)\s*([wdhms])/gi)) {
      seen = true;
      sec += parseFloat(m[1]) * { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[m[2].toLowerCase()];
    }
    return seen ? Math.round(sec) : null;
  };

  const dutyParseSize = (text) => {
    const m = String(text || '').replace(/\s+/g, ' ').match(/([\d.,]+)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)\b/i);
    if (!m) return null;
    let num = m[1].replace(/\s/g, '');
    if ((num.match(/,/g) || []).length === 1 && !num.includes('.')) num = num.replace(',', '.');
    const value = parseFloat(num.replace(/,/g, ''));
    if (!Number.isFinite(value)) return null;
    const unit = m[2].toLowerCase();
    const mult = { tib: 1024 ** 4, gib: 1024 ** 3, mib: 1024 ** 2, kib: 1024, tb: 1000 ** 4, gb: 1000 ** 3, mb: 1000 ** 2, kb: 1000, b: 1 }[unit];
    return mult == null ? null : value * mult;
  };

  function dutyUsername() {
    const link = document.querySelector('a.top-nav__username[href*="/users/"]')
      || document.querySelector('header a[href*="/users/"]');
    const seg = link?.href.match(/\/users\/([^/?#]+)/)?.[1];
    return seg ? decodeURIComponent(seg) : null;
  }

  function dutyParseHistory(doc) {
    const now = Date.now();
    const out = [];
    for (const row of doc.querySelectorAll('table.data-table tbody tr')) {
      const a = row.querySelector('a.user-torrents__name');
      const id = a?.href.match(/\/torrents\/(\d+)/)?.[1];
      if (!id) continue;
      const timeOf = (sel) => {
        const raw = row.querySelector(`${sel} time`)?.getAttribute('datetime') || '';
        const t = Date.parse(raw.replace(' ', 'T'));
        return Number.isFinite(t) ? t : null;
      };
      const created = timeOf('.user-torrents__created-at');
      const completed = timeOf('.user-torrents__completed-at');
      const first = completed || created;
      if (!first) continue;
      const seedtimeSec = dutyParseDuration(row.querySelector('.user-torrents__seedtime')?.textContent);
      const sizeBytes = dutyParseSize(row.querySelector('.user-torrents__size')?.textContent);
      const downBytes = dutyParseSize(row.querySelector('.user-torrents__download span[title="user.actual-download"]')?.textContent);
      const pct = sizeBytes > 0 && Number.isFinite(downBytes) ? (downBytes / sizeBytes) * 100 : null;
      out.push({
        id, name: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        url: `/torrents/${id}`, first, created: created || undefined,
        completed: completed || undefined, seedtimeSec: seedtimeSec ?? undefined,
        downloadedPct: pct == null ? undefined : Math.round(pct * 10) / 10, fetchedAt: now
      });
    }
    return out;
  }

  // Fetch the logged-in user's history page(s) once per page load and merge:
  // parsed peers supersede badge-seen entries for the same torrent, and only
  // still-owed duties (downloaded >10% or completed, seedtime < 3 days,
  // window started within the last 45 days) are kept from the fetch.
  async function dutyFetch() {
    if (dutyFetch.done) return;
    const me = dutyUsername();
    if (!me) return;
    dutyFetch.done = true;
    const byId = new Map();
    const seenIds = new Set();
    const visited = new Set();
    let url = `${location.origin}/users/${encodeURIComponent(me)}/torrents`;
    try {
      for (let page = 0; page < 10 && url && !visited.has(url); page += 1) {
        visited.add(url);
        const res = await gmRequest({ url, timeout: 15000 });
        if (!res || (res.status && res.status !== 200)) return;
        const doc = new DOMParser().parseFromString(res.responseText || '', 'text/html');
        const parsed = dutyParseHistory(doc);
        if (!parsed.length && page === 0) return;
        for (const rec of parsed) {
          seenIds.add(rec.id);
          if (!byId.has(rec.id)) byId.set(rec.id, rec);
        }
        const next = [...doc.querySelectorAll('a[href*="page="]')]
          .map((a) => new URL(a.getAttribute('href'), url).href)
          .find((href) => !visited.has(href));
        url = next || null;
      }
    } catch (e) {
      warn('seeding duty fetch failed', e?.message || e);
      return;
    }
    const now = Date.now();
    const owed = [...byId.values()].filter((d) =>
      (d.completed || (d.downloadedPct ?? -1) > 10)
      && !(Number.isFinite(d.seedtimeSec) && d.seedtimeSec >= DUTY_NEED_SEC)
      && now - d.first < 45 * DAY_MS);
    const kept = dutyLoad().filter((d) => !seenIds.has(d.id));
    dutySave([...owed, ...kept]);
    dutyUpdateButton();
  }

  function dutyRender(panel) {
    const now = Date.now();
    const list = dutyLoad()
      .map((d) => ({ ...d, left: Math.ceil((d.first + DUTY_DAYS * DAY_MS - now) / DAY_MS) }))
      .sort((a, b) => a.left - b.left);
    panel.textContent = '';
    panel.append(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;' },
      el('h4', { text: 'Seeding duties (' + list.length + ')' }),
      el('button', { type: 'button', text: '\u00D7', 'aria-label': 'Close', onclick: () => { panel.style.display = 'none'; } })));
    panel.append(el('div', { class: NS + '-muted', text: 'Fetched from your LST history. LST requires 3 days of seeding once you have downloaded more than 10%; seedtime starts at 100% and must be completed within 21 days after downloading. Completed requests need 10 days of seeding; this list does not track requests. Entries without history data are fallback records from seeding badges seen on torrent lists.' }));
    if (!list.length) {
      panel.append(el('div', { class: NS + '-muted', text: 'No outstanding seeding duties found in your LST history.' }));
      return;
    }
    for (const duty of list) {
      const item = el('div', { class: NS + '-duty' + (duty.left <= 3 ? ' ' + NS + '-duty--soon' : '') });
      const infoText = Number.isFinite(duty.seedtimeSec)
        ? `Seedtime ${Math.round(duty.seedtimeSec / 3600)}h of ${DUTY_NEED_SEC / 3600}h needed \u00B7 `
          + (duty.left > 0 ? 'window ends in ' + duty.left + 'd' : 'window ended')
          + ` \u00B7 from ${new Date(duty.first).toLocaleDateString()}`
        : (duty.left > 0 ? 'Est. ' + duty.left + ' days from first seen' : 'Estimated window passed')
          + ' \u00B7 seen since ' + new Date(duty.first).toLocaleDateString();
      const info = el('small', { text: infoText });
      const remove = el('button', { type: 'button', text: '\u2715', title: 'Remove from this list' });
      remove.addEventListener('click', () => {
        dutySave(dutyLoad().filter((d) => d.id !== duty.id));
        dutyRender(panel);
        dutyUpdateButton();
      });
      item.append(el('div', {}, el('a', { href: duty.url, text: duty.name || 'Torrent ' + duty.id }), info), remove);
      panel.append(item);
    }
    const clear = el('button', { type: 'button', text: 'Clear list', style: 'margin-top:8px;color:inherit;border:1px solid currentColor;border-radius:4px;padding:3px 9px;' });
    clear.addEventListener('click', () => {
      dutySave([]);
      dutyRender(panel);
      dutyUpdateButton();
    });
    panel.append(clear);
  }

  function dutyUpdateButton() {
    const btn = document.getElementById(`${NS}-duties-btn`);
    if (btn) btn.textContent = `\u{1F331} Duties (${dutyLoad().length})`;
  }

  function mountSeedDuties() {
    if (!settings.seedDuties || !document.body) return;
    dutyRecord();
    dutyFetch();

    let panel = document.getElementById(`${NS}-duties`);
    if (!panel) {
      panel = el('div', { class: `${NS}-duties`, id: `${NS}-duties` });
      document.body.append(panel);
    }
    let btn = document.getElementById(`${NS}-duties-btn`);
    if (!btn) {
      btn = el('button', { type: 'button', class: `${NS}-fb-btn`, id: `${NS}-duties-btn` });
      btn.addEventListener('click', () => {
        const open = panel.style.display === 'block';
        if (open) { panel.style.display = 'none'; return; }
        dutyRender(panel);
        panel.style.display = 'block';
      });
      dock().prepend(btn);
    }
    dutyUpdateButton();
  }

  /* ------------------------------------------------------------------ *
   * Upload page: MediaInfo paste box
   * ------------------------------------------------------------------ */

  const LANG_NAMES = {
    en: 'English', eng: 'English', ja: 'Japanese', jp: 'Japanese', jpn: 'Japanese',
    fr: 'French', fre: 'French', fra: 'French', de: 'German', ger: 'German', deu: 'German',
    es: 'Spanish', spa: 'Spanish', it: 'Italian', ita: 'Italian', pt: 'Portuguese', por: 'Portuguese',
    ru: 'Russian', rus: 'Russian', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese',
    ko: 'Korean', kor: 'Korean', nl: 'Dutch', dut: 'Dutch', nld: 'Dutch',
    sv: 'Swedish', swe: 'Swedish', no: 'Norwegian', nor: 'Norwegian', nb: 'Norwegian',
    da: 'Danish', dan: 'Danish', fi: 'Finnish', fin: 'Finnish', pl: 'Polish', pol: 'Polish',
    tr: 'Turkish', tur: 'Turkish', ar: 'Arabic', ara: 'Arabic', hi: 'Hindi', hin: 'Hindi',
    cs: 'Czech', cze: 'Czech', ces: 'Czech', hu: 'Hungarian', hun: 'Hungarian',
    el: 'Greek', gre: 'Greek', ell: 'Greek', he: 'Hebrew', heb: 'Hebrew', th: 'Thai', tha: 'Thai',
    ro: 'Romanian', rum: 'Romanian', ron: 'Romanian', uk: 'Ukrainian', ukr: 'Ukrainian',
    vi: 'Vietnamese', vie: 'Vietnamese', id: 'Indonesian', ind: 'Indonesian'
  };

  const CHANNELS = { 1: '1.0', 2: '2.0', 3: '2.1', 4: '4.0', 5: '5.0', 6: '5.1', 7: '6.1', 8: '7.1' };

  const langName = (raw) => {
    const text = String(raw || '').trim();
    if (!text) return '';
    const code = text.toLowerCase();
    if (LANG_NAMES[code]) return LANG_NAMES[code];
    // MediaInfo writes full names ("English") as often as codes ("en").
    return text.length <= 3 ? text.toUpperCase() : text;
  };

  const channelLabel = (raw) => {
    const digits = String(raw || '').match(/\d+/);
    return digits ? (CHANNELS[digits[0]] || `${digits[0]}ch`) : '';
  };

  function audioLabel(rec) {
    const fmt = String(rec.Format || '').trim();
    const profile = String(rec['Format profile'] || '').trim();
    const commercial = String(rec['Commercial name'] || '').trim();
    const lc = `${fmt} ${commercial}`.toLowerCase();
    if (!lc.trim()) return '';
    if (lc.includes('e-ac-3')) return 'DD+ (EAC3)';
    if (/^ac-3|dolby digital(?! plus)/.test(lc)) return 'AC3';
    if (lc.includes('aac')) return 'AAC';
    if (lc.includes('truehd') || lc.includes('mlp')) {
      return commercial.toLowerCase().includes('atmos') ? 'TrueHD Atmos' : 'TrueHD';
    }
    if (fmt.toLowerCase() === 'dts') {
      if (/master|xll/i.test(`${profile} ${commercial}`)) return 'DTS-HD MA';
      if (/high[- ]resolution|hra/i.test(`${profile} ${commercial}`)) return 'DTS-HD HRA';
      if (/dts[:\-]x/i.test(`${commercial} ${profile}`)) return 'DTS:X';
      return 'DTS';
    }
    if (lc.includes('flac')) return 'FLAC';
    if (lc.includes('opus')) return 'Opus';
    if (lc.includes('pcm')) return 'PCM';
    if (lc.includes('alac')) return 'ALAC';
    if (lc.includes('vorbis')) return 'Vorbis';
    return fmt;
  }

  function miRead(text) {
    const sections = [];
    let current = null;
    for (const rawLine of String(text || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const header = line.match(/^(General|Video|Audio|Text|Menu)$/);
      if (header) {
        current = { kind: header[1], pairs: [] };
        sections.push(current);
        continue;
      }
      if (!current) continue;
      const at = line.indexOf(':');
      if (at <= 0) continue;
      current.pairs.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
    const pairsOf = (section) => {
      const out = {};
      for (const [k, v] of section.pairs) if (!(k in out)) out[k] = v;
      return out;
    };
    // MediaInfo repeats a Format line for each track of the same kind.
    const listOf = (section) => {
      const records = [];
      let rec = null;
      for (const [k, v] of section.pairs) {
        if (!rec || k === 'ID' || k === 'Format') { rec = {}; records.push(rec); }
        if (!(k in rec)) rec[k] = v;
      }
      return records.filter((r) => r.Format);
    };
    return { sections, pairsOf, listOf };
  }

  function miSummary(text) {
    const { sections, pairsOf, listOf } = miRead(text);
    const generalSec = sections.find((s) => s.kind === 'General');
    const videoSec = sections.find((s) => s.kind === 'Video');
    // MediaInfo starts a new header for every track, so there can be many.
    const audioSecs = sections.filter((s) => s.kind === 'Audio');
    const textSecs = sections.filter((s) => s.kind === 'Text');
    if (!videoSec && !audioSecs.length) return '';
    const lines = [];

    if (videoSec) {
      const v = pairsOf(videoSec);
      const fmt = `${v.Format || ''} ${v['Format profile'] || ''}`.trim();
      const bits = [];
      if (/HEVC|H\.265/i.test(fmt)) bits.push('HEVC');
      else if (/AVC|H\.264/i.test(fmt)) bits.push('AVC');
      else if (v.Format) bits.push(v.Format);
      const depth = String(v['Bit depth'] || '').match(/\d+/)?.[0];
      if (depth) bits.push(`${depth}-bit`);
      const res = String(v.Resolution || '').replace(/\s+/g, '').match(/(\d+)x(\d+)/i);
      if (res) bits.push(`${res[1]}x${res[2]}`);
      if (v['HDR format'] && !/^(no|sdr)/i.test(v['HDR format'])) bits.push(v['HDR format']);
      if (v['Bit rate']) bits.push(String(v['Bit rate']).replace(/(\d) (\d{3})/g, '$1,$2'));
      if (bits.length) lines.push(`Video: ${bits.join(' \u00B7 ')}`);
    }

    if (audioSecs.length) {
      const labels = audioSecs.flatMap((sec) => listOf(sec)).map((r) => {
        const lang = langName(r.Language);
        const title = String(r.Title || '').trim();
        const detail = lang && title.toLowerCase().startsWith(lang.toLowerCase())
          ? title.slice(lang.length).trim() : (lang ? title : '');
        return [lang || title, detail, audioLabel(r), channelLabel(r.Channels || r['Channel(s)'])]
          .filter(Boolean).join(' ');
      }).filter(Boolean);
      if (labels.length) lines.push(`Audio: ${labels.join(' / ')}`);
    }

    if (textSecs.length) {
      const names = [...new Set(textSecs.flatMap((sec) => listOf(sec)).map((r) => {
        const lang = langName(r.Language);
        const title = String(r.Title || '').trim();
        const detail = lang && title.toLowerCase().startsWith(lang.toLowerCase())
          ? title.slice(lang.length).trim()
          : (lang ? title : '');
        const forced = /forced/i.test(title) || /^(yes|true|1)$/i.test(String(r['Forced'] || ''));
        return [lang || title, detail, r.Format, forced ? 'forced' : ''].filter(Boolean).join(' ');
      }).filter(Boolean))];
      if (names.length) lines.push(`Subtitles: ${names.join(', ')}`);
    }

    if (generalSec) {
      const g = pairsOf(generalSec);
      const bits = [];
      if (g.Format) bits.push(g.Format);
      if (g.Duration) bits.push(g.Duration);
      if (g['File size']) bits.push(g['File size']);
      if (bits.length) lines.push(`Container: ${bits.join(' \u00B7 ')}`);
    }
    return lines.join('\n');
  }

  function mountMediaInfoBox() {
    if (document.getElementById(`${NS}-mi-box`)) return;
    if (!/^\/torrents\/create/.test(path())) return;
    const form = document.querySelector('#upload-form, form.torrent-upload-form')
      || document.getElementById('title')?.closest('form');
    if (!form) return;
    const area = document.getElementById('description') || form.querySelector('textarea[name="description"]');

    const box = el('details', { class: `${NS}-mi-box`, id: `${NS}-mi-box` });
    box.append(el('summary', { text: 'MediaInfo paste box' }));
    const input = el('textarea', {
      placeholder: 'Paste MediaInfo text here (MediaInfo > View > Text)',
      'aria-label': 'MediaInfo text'
    });
    const read = el('button', { type: 'button', text: 'Read MediaInfo' });
    const copy = el('button', { type: 'button', text: 'Copy summary' });
    const addDesc = el('button', { type: 'button', text: 'Add to description' });
    const out = el('div', { class: `${NS}-mi-out`, 'aria-live': 'polite' });
    const actions = el('div', { class: `${NS}-toolbar` }, read, copy, addDesc);
    copy.disabled = true;
    addDesc.disabled = true;

    read.addEventListener('click', () => {
      const text = input.value.trim();
      if (!text) { toast('Paste MediaInfo text first'); return; }
      const summary = miSummary(text);
      out.textContent = summary || 'No video or audio sections found in that text.';
      copy.disabled = !summary;
      addDesc.disabled = !summary || !area;
    });
    copy.addEventListener('click', async () => {
      try {
        await copyText(out.textContent || '');
        toast('Summary copied');
      } catch {
        toast('Copy failed. Select the text and copy it.');
      }
    });
    addDesc.addEventListener('click', () => {
      if (!area || !out.textContent) return;
      const sep = area.value.trim() ? '\n\n' : '';
      area.value += `${sep}${out.textContent}`;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      toast('Added to description');
    });
    box.append(input, actions, out);

    if (area) {
      const group = area.closest('.form__group') || area;
      group.insertAdjacentElement('afterend', box);
    } else {
      form.append(box);
    }
  }

  /* ------------------------------------------------------------------ *
   * Media-term glossary tooltips (rebuild of "Hovarr" by Kat)
   * ------------------------------------------------------------------ */

  // One line per term: what it is and why it matters when you pick a torrent.
  // The original had paragraph-long definitions, which nobody reads in a
  // tooltip, so these are deliberately short.
  const GLOSSARY = {
    '2160p': '4K UHD, 3840x2160. It has four times as many pixels as 1080p and needs more space.',
    '1440p': 'Quad HD, 2560x1440. Between 1080p and 2160p.',
    '1080p': 'Full HD, 1920x1080. The usual good-enough tier for most screens.',
    '720p': '1280x720. Small and quick to download; visible drop on a TV.',
    '480p': '720x480. SD. Worth it only when nothing higher exists.',
    '3D': 'Three-dimensional video. It needs a compatible screen or glasses.',
    'HEVC': 'H.265. It can keep similar picture quality at a lower bitrate than H.264. Device support varies.',
    'x265': 'Software HEVC encoder. Often paired with 10-bit video for smoother gradients.',
    'AVC': 'H.264. Plays everywhere, larger files than HEVC at equal quality.',
    'x264': 'Software H.264 encoder. The compatible choice.',
    'AV1': 'Newer video codec. It can make smaller files at similar quality. Older devices may not play it.',
    'VP9': 'Video codec used by some web services. Device support varies.',
    'MPEG-2': 'Older video codec used on DVDs and TV broadcasts.',
    '10-bit': 'Ten bits per colour channel instead of eight. Reduces banding in gradients and dark scenes.',
    'Hi10P': 'Ten-bit H.264. Anime groups used it against banding; needs a decoder that supports it.',
    'REMUX': 'Copies retail video and audio into a new container without re-encoding. Files are often large.',
    'Blu-ray': 'Source is a retail Blu-ray disc.',
    'BDRip': 'Re-encoded from Blu-ray: smaller than the disc, with some loss.',
    'WEB-DL': 'Straight download from a streaming service. No re-encode, quality follows the service bitrate.',
    'WEBRip': 'A copy made from a web stream. It may be re-encoded, so quality varies.',
    'HDTV': 'Captured from a TV broadcast. May carry a channel logo or cut credits.',
    'DVDRip': 'Re-encoded from DVD. SD only.',
    'HDR': 'High dynamic range. It can show a wider range of light levels than SDR.',
    'HDR10': 'Static HDR metadata, 10-bit. Needs an HDR display to look correct.',
    'HDR10+': 'HDR10 with dynamic metadata that is adjusted per frame.',
    'Dolby Vision': 'HDR with dynamic metadata. Device support varies.',
    'DV': 'Dolby Vision.',
    'SDR': 'Standard dynamic range. It has no HDR metadata; bit depth can vary.',
    'Atmos': 'Dolby object audio. Height channels need an Atmos setup; otherwise it plays as TrueHD or DD+.',
    'TrueHD': 'Lossless Dolby audio. It can take a lot of space.',
    'DTS-HD': 'DTS high-resolution audio. MA is lossless; HRA is high-resolution lossy.',
    'DTS-X': 'DTS object audio, the rival to Atmos.',
    'DTS': 'Older lossy DTS surround.',
    'EAC3': 'Dolby Digital Plus. Lossy, common on streaming.',
    'AC3': 'Dolby Digital (AC-3). Lossy 5.1 that plays anywhere.',
    'FLAC': 'Lossless audio format. It keeps the source audio data.',
    '1.0': 'Mono audio. It has one channel.',
    '2.0': 'Stereo audio. It has two channels.',
    '16-bit': 'Audio sample depth. CD audio uses 16-bit samples.',
    '44.1 kHz': 'Audio sample rate. CD audio uses this rate.',
    'CD': 'Compact Disc. A common source for music releases.',
    'VA': 'Various Artists. A music release with tracks by several artists.',
    'Opus': 'Modern lossy codec, good at low bitrates. Some players dislike it in MKV.',
    'AAC': 'Lossy audio, the usual pick for stereo and small encodes.',
    'PCM': 'Uncompressed audio. Very large.',
    'Dual Audio': 'Two audio tracks, usually in two different languages.',
    'Multi': 'More than two audio languages.',
    'GER': 'German-language audio or subtitles.',
    'Softsub': 'Subtitles are separate tracks you can switch off. Styling comes from the release group.',
    'Hardsub': 'Subtitles burned into the picture. Cannot be switched off or restyled.',
    'Internal': 'Released by the tracker itself, usually under its own encoding rules.',
    'Proper': 'A fixed re-release that replaces a faulty one.',
    'Repack': 'A re-release that fixes a packaging or encoding mistake.',
    'Batch': 'A whole season or series in one torrent instead of per episode.',
    'Complete': 'All episodes are included.',
    'OST': 'Original soundtrack release.',
    'Raw': 'Original audio with no subtitles (an anime convention).',
    'MKV': 'Matroska container: any number of audio, subtitle and chapter tracks.',
    'MP4': 'Simple container with wide device support, but limited subtitle and codec options.',
    '4K': 'Another name for 2160p.',
    'UHD': 'Ultra HD, usually 2160p. A UHD Blu-ray is the 4K disc.',
    'HLG': 'Hybrid Log-Gamma. HDR for live broadcasts; players handle it like HDR10.',
    'DoVi': 'Dolby Vision.',
    'H.264': 'The standard name for the AVC codec.',
    'H.265': 'The standard name for the HEVC codec.',
    'DDP': 'Dolby Digital Plus (E-AC-3). Lossy audio, common on streaming.',
    'DD+': 'Dolby Digital Plus (E-AC-3). Lossy audio, common on streaming.',
    'DD': 'Dolby Digital (AC-3), the older lossy surround format.',
    'LPCM': 'Linear PCM. Uncompressed audio, often from a Blu-ray.',
    'PGS': 'The subtitle format on Blu-ray. Bitmap images, so players cannot restyle it.',
    'ASS': 'Advanced SubStation Alpha. Text subtitles with styling and positions; common for anime.',
    'SRT': 'Plain text subtitle file. No styling.',
    'NF': 'Source is a Netflix stream.',
    'AMZN': 'Source is an Amazon Prime Video stream.',
    'FAND': 'Source is a Fandango video stream.',
    'MA WEB-DL': 'Movies Anywhere digital copy. A common WEB-DL source.',
    'MA WEBRip': 'Movies Anywhere digital copy. A common WEBRip source.',
    'TUBI': 'Source is a Tubi video stream.',
    'VMEO': 'Source is a Vimeo video stream.',
    'WHTV': 'Source is a Warhammer TV stream.',
    'DSNP': 'Source is a Disney+ stream.',
    'ATVP': 'Source is an Apple TV+ stream.',
    'HMAX': 'Source is a Max stream.',
    'HULU': 'Source is a Hulu stream.',
    'PCOK': 'Source is a Peacock stream.',
    '1080i': 'Interlaced Full HD, 1920x1080. Common on TV broadcasts; motion can look softer than 1080p.',
    '576p': 'PAL DVD resolution, 720x576. SD.',
    'XviD': 'Older MPEG-4 Part 2 codec, common in AVI DVD rips.',
    'DivX': 'Older MPEG-4 codec, a sibling of XviD. Used for SD rips and old players.',
    'VVC': 'H.266, the newest standard after HEVC. Usually smaller files than HEVC at similar quality, but very few players support it.',
    'BRRip': 'Re-encoded from a Blu-ray source at lower quality and small size.',
    'HDRip': 'A rip from a streaming or web file, then re-encoded. Usually worse than a WEB-DL.',
    'PDTV': 'Recorded from digital TV and encoded, usually SD.',
    'SDTV': 'Capture from a standard-definition TV broadcast.',
    '5.1': 'Surround layout: five speakers plus a subwoofer.',
    '7.1': 'Surround layout: seven speakers plus a subwoofer.',
    'MP3': 'Lossy audio codec. Rare in video releases; plays everywhere.',
    'SDH': 'Subtitles for deaf and hard-of-hearing viewers. They also describe sounds, such as [door slams].',
    'VobSub': 'DVD bitmap subtitles in a separate .sub and .idx pair. Players cannot restyle them.',
    'SSA': 'Older name for ASS subtitles. Same styling, fewer features.',
    'Fansub': 'Subtitles translated by fans, not by the studio. Quality varies by group.',
    'Dubbed': 'Audio replaced by another language.',
    'Subbed': 'Original audio with subtitles.',
    'iTunes': 'Source is an Apple iTunes Store download.',
    'PMTP': 'Source is a Paramount+ stream.',
    'Extended': 'A longer cut with scenes added back.',
    'Unrated': 'A cut without the rating board edits. Often more violence or nudity.',
    'Remastered': 'Restored from better sources, with a new scan or colour work.',
    'Criterion': 'Released by The Criterion Collection. Restored picture plus extras.',
    'IMAX': 'The IMAX version: opened frame or IMAX Enhanced picture and sound.',
    'Open Matte': 'Picture is not cropped to widescreen, so it shows more at the top and bottom.',
    'Hybrid': 'Made from two or more sources, taking the best parts of each.',
    'Upscale': 'Picture enlarged from a lower resolution. Not true detail.',
    'HC': 'Hardcoded subtitles, burned into the picture.'
  };

  const glossaryEntries = Object.entries(GLOSSARY).map(([term, def]) => ({
    term,
    def,
    // Match regardless of how the release writes the separator (WEB-DL, WEB DL).
    // A trailing digit is allowed, so DDP5.1, DD5.1 and DTS5.1 match too.
    re: new RegExp(
      `(^|[^a-z0-9])${term.toLowerCase().split(/[-_./ ]+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s._/:-]*')}(?![a-z])`,
      'i'
    )
  })).sort((a, b) => b.term.length - a.term.length);

  function glossaryMatches(text) {
    let rest = text.toLowerCase().replace(/\s+/g, ' ');
    const found = [];
    for (const entry of glossaryEntries) {
      if (!entry.re.test(rest)) continue;
      found.push(entry);
      // Blank the hit so a shorter term inside it cannot match twice.
      rest = rest.replace(entry.re, (m, pre) => pre + ' '.repeat(Math.max(0, m.length - (pre || '').length)));
      if (found.length >= 5) break;
    }
    return found;
  }

  let glossTip = null;
  let glossAnchor = null;

  function hideGloss() {
    glossAnchor = null;
    if (glossTip) glossTip.style.display = 'none';
  }

  function showGloss(anchor, entries) {
    if (!glossTip) {
      glossTip = el('div', { class: `${NS}-gloss` });
      document.body.append(glossTip);
    }
    glossTip.textContent = '';
    for (const entry of entries) {
      glossTip.append(el('strong', { text: entry.term }), el('span', { text: entry.def }));
    }
    glossTip.style.display = 'block';
    glossAnchor = anchor;

    const box = anchor.getBoundingClientRect();
    const tip = glossTip.getBoundingClientRect();
    const left = Math.max(8, Math.min(box.left, window.innerWidth - tip.width - 8));
    const below = box.bottom + 6;
    const top = below + tip.height > window.innerHeight - 8 ? Math.max(8, box.top - tip.height - 6) : below;
    glossTip.style.left = `${left}px`;
    glossTip.style.top = `${top}px`;
  }

  const GLOSS_TARGETS = '.torrent-badges__item, .torrent-search-row__name, .torrent-meta__title, .torrent-header__title, .similar-torrent-row__name, a.request-table__link, .request-summary__title, .user-uploads__name, .user-torrents__name, .user-bookmarks__name';
  // Only the release-name spots above qualify. User names, chat lines and form
  // fields are not release names, so a user called "mkv" must not get the MKV
  // tooltip. Forum pages are also skipped entirely.
  const GLOSS_SKIP = 'a[href*="/users/"], a[href*="/profile"], .user-tag, .user__username, .user__name, .username, .author, .chatV2__message, input, textarea, select, [contenteditable="true"]';

  function glossTarget(start) {
    if (!(start instanceof Element)) return null;
    if (isForumPage()) return null;
    if (start.closest(`.${NS}-gloss`)) return null;

    const known = start.closest(GLOSS_TARGETS);
    if (known) return known.closest(GLOSS_SKIP) ? null : known;
    return null;
  }

  function mountGlossary() {
    if (mountGlossary.done) return;
    mountGlossary.done = true;

    document.addEventListener('mouseover', (event) => {
      const node = glossTarget(event.target);
      if (node === glossAnchor) return;
      hideGloss();
      if (!node) return;
      const entries = glossaryMatches(node.textContent || '');
      if (entries.length) showGloss(node, entries);
    }, { passive: true });

    document.addEventListener('mouseout', (event) => {
      if (!glossAnchor) return;
      const to = event.relatedTarget;
      if (glossTarget(to) !== glossAnchor) hideGloss();
    }, { passive: true });

    window.addEventListener('scroll', hideGloss, { passive: true, capture: true });
  }

  /* ------------------------------------------------------------------ *
   * Settings panel + menu
   * ------------------------------------------------------------------ */

  const SETTINGS_GROUPS = [
    {
      title: 'Page tools',
      description: 'Ratings, links and release details.',
      items: [
        ['linkNewTab', 'Open outside links in a new tab', 'Keeps LST open in this tab.'],
        ['copyTitle', 'Copy title', 'Adds a button beside the torrent title.'],
        ['imdbPanel', 'IMDb details', 'Shows technical details and the parental guide.'],
        ['ratings', 'Ratings and average', 'Shows IMDb, Letterboxd, Rotten Tomatoes and Metacritic scores.'],
        ['wikidata', 'Wikidata links', 'Adds links for known titles.'],
        ['streaming', 'Streaming links', 'Shows services from JustWatch.'],
        ['blurayLink', 'Blu-ray.com link', 'Adds a link on torrent detail pages.'],
        ['glossary', 'Release term tips', 'Explains HEVC, REMUX and HDR10+.'],
        ['similarLinks', 'Similar title links', 'Links to related requests and torrents.'],
        ['timeAdjuster', 'Local time in date tips', 'Shows dates in your local time.']
      ]
    },
    {
      title: 'Torrent lists',
      description: 'Filter and scan torrent rows.',
      items: [
        ['torrentFilters', 'Torrent filters', 'Filter dead, freeleech or internal rows.'],
        ['quickFilter', 'Quick text filter', 'Find words in titles on this page.'],
        ['randomTorrent', 'Random torrent button', 'Opens one torrent from this page.'],
        ['highlighter', 'Row colour stripes', 'Shows stacked colours on matching rows.'],
        ['hlFreeleech', 'Freeleech', 'Amber stripe / Freeleech tag.', '#e3b341', true],
        ['hlInternal', 'Internal', 'Violet stripe / Internal tag.', '#9d7cf4', true],
        ['hlHighspeed', 'High speed', 'Green stripe / High speed tag.', '#5bbf6a', true],
        ['hlDouble', 'Double upload', 'Blue stripe / Double upload tag.', '#4d8dff', true],
        ['hlDead', 'Dead', 'Grey stripe / 0 seeders.', '#7b8494', true],
        ['hlSeeding', 'You are seeding', 'Teal stripe / Seeding tag.', '#2fb3a3', true],
        ['hlLowSeed', 'Low seeders', 'Orange stripe / At or below your limit.', '#e0913f', true],
        ['resolutionFilters', 'Resolution filters', 'Adds quick filters to upload forms.'],
        ['posterZoom', 'Poster preview', 'Enlarges a poster when you point to it.']
      ]
    },
    {
      title: 'Requests and uploads',
      description: 'Find titles and check upload details.',
      items: [
        ['searchByLinks', 'Search by meta link', 'Fills title details from a supported link.'],
        ['encodeInfo', 'Playback and upload checks', 'Checks video settings against the LST rules.'],
        ['autofillIds', 'TMDb ID fill', 'Finds and fills movie or TV IDs.'],
        ['requestSearch', 'Request title search', 'Finds a title and fills the request form.'],
        ['mediaInfoBox', 'MediaInfo paste box', 'Checks pasted MediaInfo before upload.']
      ]
    },
    {
      title: 'Seeding and community',
      description: 'Track seeding and tidy page tools.',
      items: [
        ['seedtime', 'Seeding time icon', 'Shows the LST seeding rule.'],
        ['seedDuties', 'Seeding duty list', 'Fetches duties from your LST history.'],
        ['botHider', 'Hide bot chat messages', 'Uses the names in your settings below.'],
        ['forumBookmarks', 'Forum post bookmarks', 'Saves links to useful forum posts.']
      ]
    },
    {
      title: 'Keyboard shortcuts',
      description: 'Use these keys when a text box is not active.',
      items: [
        ['keybinds', 'Turn shortcuts on', 'S, L, M, X, D, T, E and B.']
      ]
    }
  ];

  function openSettingsPanel() {
    if (document.getElementById(NS + '-settings-overlay')) return;
    // Edit a copy: closing without saving must not change how the page runs.
    const draft = Object.assign({}, settings);

    const overlay = el('div', { class: NS + '-overlay', id: NS + '-settings-overlay' });
    const closePanel = () => {
      overlay.remove();
      document.getElementById(NS + '-settings-btn')?.focus();
    };
    overlay.addEventListener('click', (event) => { if (event.target === overlay) closePanel(); });

    const panel = el('div', {
      class: NS + '-settings',
      role: 'dialog',
      'aria-modal': 'true',
      tabindex: '-1',
      'aria-label': 'LST Toolkit settings',
      'aria-describedby': NS + '-settings-intro'
    });
    panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closePanel(); }
    });

    const header = el('div', { class: NS + '-settings-header' },
      el('div', {},
        el('span', { class: NS + '-settings-kicker', text: 'LST TOOLKIT' }),
        el('h2', { text: 'Settings' }),
        el('p', { class: NS + '-settings-intro', id: NS + '-settings-intro', text: 'Choose the tools you want. Save your changes to reload the page.' })
      ),
      el('button', {
        type: 'button',
        class: NS + '-settings-close',
        text: '×',
        'aria-label': 'Close settings',
        onclick: closePanel
      })
    );
    panel.append(header);

    const searchInput = el('input', {
      type: 'search',
      class: NS + '-settings-search',
      placeholder: 'Search settings',
      'aria-label': 'Search settings'
    });
    const searchLabel = el('label', { class: NS + '-settings-search-wrap' },
      el('span', { text: 'Find a setting' }),
      searchInput
    );
    panel.append(searchLabel);

    const grid = el('div', { class: NS + '-settings-grid' });
    const rowsByKey = new Map();
    const searchableSections = [];
    for (const group of SETTINGS_GROUPS) {
      const section = el('section', { class: NS + '-settings-group' },
        el('h3', { text: group.title }),
        el('p', { text: group.description })
      );
      const list = el('div', { class: NS + '-settings-list' });
      const searchableRows = [];
      for (const [key, label, detail, color, isColorOption] of group.items) {
        const box = el('input', { type: 'checkbox', name: key, id: NS + '-setting-' + key });
        box.checked = draft[key] !== false;
        const labels = el('span', { class: NS + '-settings-labels' },
          el('strong', { text: label }),
          el('small', { text: detail })
        );
        const row = el('label', {
          class: NS + '-settings-row' + (isColorOption ? ' ' + NS + '-settings-row--color' : ''),
          for: NS + '-setting-' + key
        });
        if (color) {
          row.append(box, el('span', {
            class: NS + '-settings-swatch',
            style: 'background:' + color,
            'aria-hidden': 'true'
          }), labels);
        } else {
          row.append(box, labels);
        }
        box.addEventListener('change', () => {
          draft[key] = box.checked;
          if (key === 'highlighter') updateColorControls();
        });
        rowsByKey.set(key, { box, row });
        searchableRows.push({ node: row, text: (group.title + ' ' + label + ' ' + detail).toLowerCase() });
        list.append(row);
      }
      section.append(list);
      grid.append(section);
      searchableSections.push({ node: section, rows: searchableRows });
    }
    panel.append(grid);

    const updateColorControls = () => {
      for (const key of ['hlFreeleech', 'hlInternal', 'hlHighspeed', 'hlDouble', 'hlDead', 'hlSeeding', 'hlLowSeed']) {
        const option = rowsByKey.get(key);
        if (!option) continue;
        option.box.disabled = !draft.highlighter;
        option.row.classList.toggle(NS + '-settings-row--disabled', !draft.highlighter);
      }
    };
    updateColorControls();

    const personalSection = el('section', { class: NS + '-settings-group ' + NS + '-settings-group--wide' },
      el('h3', { text: 'Your settings' }),
      el('p', { text: 'Add keys and set your own filters.' })
    );
    const fieldGrid = el('div', { class: NS + '-settings-fields' });
    const personalRows = [];
    const addField = (key, label, help, placeholder, type = 'text') => {
      const input = el('input', { type, placeholder, value: draft[key] ?? '', autocomplete: 'off' });
      if (type === 'number') {
        input.setAttribute('min', '0');
        input.setAttribute('step', '1');
      }
      input.addEventListener('input', () => {
        draft[key] = type === 'number' ? (Number(input.value) || 0) : input.value.trim();
      });
      const field = el('label', { class: NS + '-settings-field', for: NS + '-setting-' + key },
        el('span', { text: label }),
        el('small', { text: help }),
        input
      );
      input.id = NS + '-setting-' + key;
      fieldGrid.append(field);
      personalRows.push({ node: field, text: (label + ' ' + help).toLowerCase() });
    };
    addField('omdbKey', 'OMDb key', 'Adds Rotten Tomatoes and Metacritic scores.', 'Paste your key');
    addField('tmdbKey', 'TMDb key', 'Finds movie and TV IDs for forms.', 'Paste your key');
    addField('botNames', 'Chat names to hide', 'Separate names with commas.', 'SystemBot');
    addField('lowSeedMax', 'Low-seeder limit', 'Highlights rows at or below this count.', '2', 'number');
    personalSection.append(fieldGrid);
    grid.append(personalSection);
    searchableSections.push({ node: personalSection, rows: personalRows });

    const emptyState = el('p', { class: NS + '-settings-empty', text: 'No settings found.' });
    emptyState.hidden = true;
    panel.append(emptyState);
    searchInput.addEventListener('input', () => {
      const queryWords = searchInput.value.toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
      let matches = 0;
      for (const section of searchableSections) {
        let sectionMatches = 0;
        for (const entry of section.rows) {
          const entryWords = entry.text.replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
          const visible = !queryWords.length
            || queryWords.every((word) => entryWords.some((candidate) => candidate.startsWith(word)));
          entry.node.hidden = !visible;
          if (visible) sectionMatches += 1;
        }
        section.node.hidden = sectionMatches === 0;
        matches += sectionMatches;
      }
      emptyState.hidden = matches > 0;
    });

    const save = el('button', { type: 'button', text: 'Save and reload' });
    save.addEventListener('click', () => {
      Object.assign(settings, draft);
      saveSettings();
      location.reload();
    });
    const close = el('button', { type: 'button', text: 'Close', onclick: closePanel });
    panel.append(el('div', { class: NS + '-settings-actions' },
      el('small', { text: 'Changes apply after reload.' }),
      save,
      close
    ));

    overlay.append(panel);
    document.body.append(overlay);
    panel.focus();
  }

  function mountSettingsButton() {
    if (document.getElementById(`${NS}-settings-btn`)) return;
    const btn = el('button', { type: 'button', class: `${NS}-settings-btn`, id: `${NS}-settings-btn`, text: 'Settings', 'aria-label': 'LST Toolkit settings' });
    btn.addEventListener('click', openSettingsPanel);
    document.body.append(btn);
  }

  function registerMenus() {
    if (typeof GM_registerMenuCommand !== 'function') return;
    GM_registerMenuCommand('LST Toolkit settings', openSettingsPanel);
    GM_registerMenuCommand('Clear cached metadata', () => { clearCache(); toast('Cache cleared'); });
  }

  /* ------------------------------------------------------------------ *
   * Lifecycle
   * ------------------------------------------------------------------ */

  function refresh() {
    if (!document.body) return;

    if (settings.linkNewTab) linkifyExternalLinks();
    if (settings.copyTitle) mountCopyButton();
    if (settings.searchByLinks) mountSearchByLink();
    if (settings.seedtime) mountSeedtime();

    if (isDetailPage()) {
      if (settings.imdbPanel || settings.ratings) startImdb();
      if (settings.wikidata) startWikidata();
      if (settings.streaming) startStreaming();
      if (settings.blurayLink) runOnce('bluray', mountBluray);
      if (settings.keybinds) mountKeybinds();
    }

    if (settings.encodeInfo) encodeSummary();
    if (isSimilarPage() && settings.similarLinks) mountSimilarLinks();

    if (isListPage()) {
      if (settings.torrentFilters || settings.quickFilter || settings.randomTorrent || settings.highlighter) mountToolbar();
      if (settings.highlighter) highlightRows();
      if (settings.resolutionFilters) mountResolutionBar();
      if (settings.posterZoom) mountPosterZoom();
    }

    if (settings.seedDuties) mountSeedDuties();
    if (isUploadPage() && (settings.autofillIds || settings.requestSearch)) mountAutofill();
    if (isUploadPage() && settings.mediaInfoBox) mountMediaInfoBox();
    if (isChatPage() && settings.botHider) mountBotHider();
    if (isForumPage() && settings.forumBookmarks) mountForumBookmarks();
    if (settings.timeAdjuster) adjustTimes();
    if (settings.glossary) mountGlossary();
    mountSettingsButton();
  }

  const refreshDebounced = debounce(refresh, 250);

  function init() {
    if (!isLstPage()) return;
    injectCss();
    registerMenus();
    refresh();
    new MutationObserver(refreshDebounced).observe(document.body, { childList: true, subtree: true });
    setTimeout(refresh, 1000);
    setTimeout(refresh, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
