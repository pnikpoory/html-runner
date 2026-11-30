/* HTML Runner — Service Worker
   1) Offline app-shell caching
   2) Virtual file server:  /__run__/<projectId>/<path>  serves imported files from IndexedDB
      so relative paths (css/js/img/fetch/worker/module) work exactly like a real web server. */
'use strict';

importScripts('./db.js');

var VERSION = '1.2.1';
var SHELL_CACHE = 'hr-shell-' + VERSION;
var SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './db.js',
  './zip.js',
  './app.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/favicon-16.png',
  './icons/favicon.ico',
  './fonts/Vazirmatn-Regular.woff2',
  './fonts/Vazirmatn-Bold.woff2',
  './sample/index.html',
  './sample/style.css',
  './sample/app.js',
  './sample/logo.svg',
  './sample/data.json'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (url) {
        // cache:'reload' bypasses the HTTP cache so an update always precaches
        // fresh files (GitHub Pages serves with max-age=600).
        return cache.add(new Request(url, { cache: 'reload' }))
          .catch(function (err) { console.warn('[HR-SW] precache miss:', url, err); });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf('hr-shell-') === 0 && key !== SHELL_CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

/* In-memory project cache: the app hands files straight to the worker so the
   first run is instant (no waiting on IndexedDB writes). Kept small on purpose. */
var MEM = new Map();
var MEM_MAX = 6;
function memPut(id, rec) {
  MEM.set(id, rec);
  while (MEM.size > MEM_MAX) MEM.delete(MEM.keys().next().value);
}

self.addEventListener('message', function (event) {
  var d = event.data;
  if (!d) return;
  if (d.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  if (d.type === 'LOAD_PROJECT') {
    // Files arrive as {data: ArrayBuffer, type} — NOT Blobs. WebKit cannot
    // resolve page-created Blob references inside the SW process
    // ("NotFoundError: The object can not be found here"), so we rebuild
    // SW-local Blobs from plain buffers here.
    var files = {};
    var src = d.files || {};
    Object.keys(src).forEach(function (p) {
      var v = src[p];
      if (v && v.data) files[p] = new Blob([v.data], { type: v.type || '' });
      else files[p] = v; // legacy shape (older page) — best effort
    });
    memPut(d.id, { files: files, remoteBase: d.remoteBase || null });
    var ack = { type: 'PROJECT_LOADED', id: d.id, ok: true };
    // Ack via the client (no MessagePort transfer — unsupported on older Safari).
    if (event.source && event.source.postMessage) event.source.postMessage(ack);
    if (event.ports && event.ports[0]) event.ports[0].postMessage({ ok: true });
    return;
  }
  if (d.type === 'FORGET_PROJECT') { MEM.delete(d.id); return; }
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  var runMatch = url.pathname.match(/\/__run__\/([^/]+)(\/.*)?$/);
  if (runMatch) {
    event.respondWith(handleRun(runMatch[1], runMatch[2] || '/', event.request));
    return;
  }

  if (event.request.method !== 'GET') return;

  if (event.request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(event.request));
    return;
  }

  event.respondWith(cacheFirst(event.request));
});

/* ---------- app shell strategies ---------- */

function networkFirstNavigation(request) {
  return fetch(request).then(function (response) {
    if (response && response.ok) {
      var copy = response.clone();
      caches.open(SHELL_CACHE).then(function (cache) { cache.put('./index.html', copy); });
    }
    return response;
  }).catch(function () {
    return caches.match('./index.html').then(function (cached) {
      return cached || caches.match('./') || new Response('آفلاین هستید و نسخهٔ ذخیره‌شده‌ای پیدا نشد.', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    });
  });
}

function cacheFirst(request) {
  return caches.match(request).then(function (cached) {
    if (cached) return cached;
    return fetch(request).then(function (response) {
      if (response && response.ok && response.type === 'basic') {
        var copy = response.clone();
        caches.open(SHELL_CACHE).then(function (cache) { cache.put(request, copy); });
      }
      return response;
    });
  });
}

/* ---------- virtual file server ---------- */

var MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', xhtml: 'application/xhtml+xml; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8', webmanifest: 'application/manifest+json; charset=utf-8',
  xml: 'application/xml; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
  wasm: 'application/wasm', pdf: 'application/pdf', zip: 'application/zip',
  gltf: 'model/gltf+json', glb: 'model/gltf-binary', obj: 'text/plain; charset=utf-8', stl: 'model/stl',
  mpd: 'application/dash+xml', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t'
};

function mimeFor(path) {
  var ext = (path.split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* Decode HTML with BOM / <meta charset> sniffing so legacy encodings (e.g. windows-1256) work. */
async function decodeHtml(blob) {
  var buf = await blob.arrayBuffer();
  var u8 = new Uint8Array(buf);
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return new TextDecoder('utf-8').decode(buf);
  var head = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(0, 2048));
  var m = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_\-]+)/i.exec(head);
  var label = m ? m[1].toLowerCase() : 'utf-8';
  try { return new TextDecoder(label).decode(buf); }
  catch (e) { return new TextDecoder('utf-8').decode(buf); }
}

async function handleRun(id, rawPath, request) {
  try {
    var path = decodeURIComponent(rawPath).replace(/^\/+/, '');
    if (!path || path.endsWith('/')) path += 'index.html';

    var rec = MEM.get(id);
    var blob, remoteBase;
    if (rec) {
      blob = rec.files[path];
      remoteBase = rec.remoteBase;
      if (!blob) return notFoundPage(id, path, Object.keys(rec.files));
    } else {
      var meta = await HRDB.getMeta(id);
      if (!meta) return errorPage(404, 'پروژه پیدا نشد', 'شناسهٔ پروژه در حافظهٔ مرورگر موجود نیست. شاید حذف شده باشد.');
      blob = await HRDB.getFile(id, path);
      remoteBase = meta.remoteBase;
      if (!blob) return notFoundPage(id, path, await HRDB.listPaths(id));
    }

    var type = mimeFor(path);
    if (type.indexOf('text/html') === 0 || type.indexOf('application/xhtml+xml') === 0) {
      var text = await decodeHtml(blob);
      text = injectBridge(text, { remoteBase: remoteBase });
      return htmlResponse(text, type, request);
    }
    return fileResponse(blob, type, request);
  } catch (err) {
    var msg = (err && err.message) ? err.message : String(err);
    if (/not be found|NotFoundError/i.test(msg)) {
      msg += ' — یک‌بار اپ را کامل ببندید و دوباره باز کنید تا فایل‌های قدیمی به قالب جدید تبدیل شوند، سپس پروژه را دوباره اجرا کنید.';
    }
    return errorPage(500, 'خطا در اجرای فایل', msg);
  }
}

function htmlResponse(text, type, request) {
  var headers = { 'Content-Type': type, 'Cache-Control': 'no-store' };
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: headers });
  return new Response(text, { status: 200, headers: headers });
}

function fileResponse(blob, type, request) {
  var headers = new Headers({
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  });
  var range = request.headers.get('range');
  if (range) {
    var m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      var total = blob.size;
      var start, end;
      if (m[1] === '' && m[2] !== '') {
        start = Math.max(0, total - parseInt(m[2], 10));
        end = total - 1;
      } else {
        start = m[1] === '' ? 0 : parseInt(m[1], 10);
        end = m[2] === '' ? total - 1 : parseInt(m[2], 10);
      }
      end = Math.min(end, total - 1);
      if (start >= total || start > end || isNaN(start) || isNaN(end)) {
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
      }
      headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
      headers.set('Content-Length', String(end - start + 1));
      if (request.method === 'HEAD') return new Response(null, { status: 206, headers: headers });
      return new Response(blob.slice(start, end + 1), { status: 206, headers: headers });
    }
  }
  headers.set('Content-Length', String(blob.size));
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: headers });
  return new Response(blob, { status: 200, headers: headers });
}

function notFoundPage(id, path, paths) {
  var list = (paths || []).sort().map(function (p) { return '<li>' + escapeHtml(p) + '</li>'; }).join('');
  var body = '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>404</title>' +
    '<style>body{font-family:system-ui,sans-serif;background:#0b1020;color:#e6e9f2;padding:24px;line-height:1.9}code{background:#1c2340;padding:2px 8px;border-radius:6px;direction:ltr;display:inline-block}li{direction:ltr;text-align:left}</style></head><body>' +
    '<h2>فایل پیدا نشد</h2><p>مسیر درخواستی: <code>' + escapeHtml(path) + '</code></p>' +
    '<p>فایل‌های موجود در این پروژه:</p><ul>' + list + '</ul>' +
    '<p>نکته: مسیرهای مطلق مثل <code>/style.css</code> روی GitHub Pages کار نمی‌کنند؛ از مسیرهای نسبی استفاده کنید.</p>' +
    '</body></html>';
  return new Response(body, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function errorPage(status, title, detail) {
  var body = '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>' + status + '</title>' +
    '<style>body{font-family:system-ui,sans-serif;background:#0b1020;color:#e6e9f2;padding:24px;line-height:1.9}</style></head><body>' +
    '<h2>' + escapeHtml(title) + '</h2><p>' + escapeHtml(detail) + '</p></body></html>';
  return new Response(body, { status: status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

/* ---------- console bridge injected into every served HTML ---------- */

var BRIDGE_JS = '(function(){' +
  'if(window.__hrBridge)return;window.__hrBridge=true;' +
  /* GPU: ask for the high-performance GPU for WebGL unless the app chose otherwise. */
  'try{var gc=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,a){' +
  'if((t==="webgl"||t==="webgl2"||t==="experimental-webgl")&&(!a||a.powerPreference===undefined)){' +
  'a=Object.assign({},a,{powerPreference:"high-performance"});}' +
  'return gc.call(this,t,a);};}catch(e){}' +
  'var MAX=2000;' +
  /* Rate-limit console forwarding so per-frame logging cannot jank the render loop. */
  'var _cn=0,_ct=0,_cd=0;' +
  'function replacer(){var seen=new WeakSet();return function(k,v){if(typeof v==="function")return "\\u0192 "+(v.name||"anonymous");if(v&&typeof v==="object"){if(seen.has(v))return "[Circular]";seen.add(v);}return v;};}' +
  'function fmt(v){try{' +
  'if(typeof v==="string")return v;' +
  'if(v instanceof Error)return v.stack||(v.name+": "+v.message);' +
  'if(typeof v==="function")return "\\u0192 "+(v.name||"anonymous");' +
  'if(v&&v.nodeType===1)return "<"+v.tagName.toLowerCase()+(v.id?"#"+v.id:"")+">";' +
  'if(typeof v==="object"&&v!==null){var s=JSON.stringify(v,replacer());return s===undefined?String(v):s;}' +
  'return String(v);' +
  '}catch(e){try{return String(v);}catch(e2){return "[unserializable]";}}}' +
  'function send(level,args){try{var now=Date.now();if(now-_ct>=1000){_ct=now;_cn=0;}' +
  'if(_cn>=80){_cd++;if(_cd===1){(window.top||window.parent).postMessage({__hr:1,kind:"console",level:"warn",text:"[HTML Runner] console output rate-limited to protect performance",time:now},"*");}return;}' +
  '_cn++;var parts=[];for(var i=0;i<args.length;i++){var s=fmt(args[i]);if(s.length>MAX)s=s.slice(0,MAX)+"\\u2026";parts.push(s);}' +
  '(window.top||window.parent).postMessage({__hr:1,kind:"console",level:level,text:parts.join(" "),time:Date.now()},"*");}catch(e){}}' +
  '["log","info","warn","error","debug"].forEach(function(level){var orig=console[level]?console[level].bind(console):function(){};' +
  'console[level]=function(){send(level,arguments);orig.apply(null,arguments);};});' +
  'window.addEventListener("error",function(e){if(e.target&&e.target!==window&&(e.target.src||e.target.href)){send("error",["Failed to load resource: "+(e.target.src||e.target.href)]);}' +
  'else{send("error",[(e.message||"Error")+(e.filename?" @ "+e.filename+":"+e.lineno:"")]);}},true);' +
  'window.addEventListener("unhandledrejection",function(e){send("error",["Unhandled rejection: "+fmt(e.reason)]);});' +
  'send("info",["[HTML Runner] page loaded"]);' +
  '})();';

/* CDATA-wrapped so it is valid in both HTML and XHTML (application/xhtml+xml). */
var BRIDGE = '<script>//<![CDATA[\n' + BRIDGE_JS + '\n//]]><\/script>';

function injectBridge(html, project) {
  var extra = '';
  if (project.remoteBase && !/<base\s/i.test(html)) {
    extra += '<base href="' + escapeHtml(project.remoteBase) + '" />';
  }
  extra += BRIDGE;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, function (m) { return m + extra; });
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, function (m) { return m + '<head>' + extra + '</head>'; });
  return extra + html;
}
