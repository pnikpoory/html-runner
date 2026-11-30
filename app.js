/* HTML Runner — pure runner: open files and run them. No editor. */
'use strict';

(function () {
  var $ = function (id) { return document.getElementById(id); };

  var els = {
    netBadge: $('netBadge'), btnInstall: $('btnInstall'), btnHelp: $('btnHelp'),
    iosBanner: $('iosBanner'), iosBannerClose: $('iosBannerClose'),
    dropzone: $('dropzone'),
    btnFile: $('btnFile'), btnFolder: $('btnFolder'), btnZip: $('btnZip'), btnDemo: $('btnDemo'),
    urlInput: $('urlInput'), btnRunUrl: $('btnRunUrl'),
    fileInput: $('fileInput'), folderInput: $('folderInput'), multiInput: $('multiInput'), zipInput: $('zipInput'),
    projects: $('projects'), empty: $('empty'), storageInfo: $('storageInfo'),
    runner: $('runner'), frame: $('frame'), runName: $('runName'), runMeta: $('runMeta'),
    btnBack: $('btnBack'), btnReload: $('btnReload'), btnNewTab: $('btnNewTab'), btnFull: $('btnFull'),
    btnConsole: $('btnConsole'), consoleCount: $('consoleCount'),
    consolePanel: $('consolePanel'), consoleLines: $('consoleLines'), btnClearConsole: $('btnClearConsole'),
    installModal: $('installModal'), installClose: $('installClose'), installOk: $('installOk'),
    toast: $('toast'), busy: $('busy'), busyText: $('busyText'), dropOverlay: $('dropOverlay')
  };

  var IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var IS_STANDALONE = (navigator.standalone === true) ||
    window.matchMedia('(display-mode: standalone)').matches;

  var current = null;
  var consoleTotal = 0;
  var toastTimer = null;
  var deferredPrompt = null;
  var pendingReload = false;
  var wakeLock = null;

  /* Keep the screen awake while a project runs (games/graphics). */
  function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      wakeLock = lock;
    }).catch(function () { /* not allowed / low battery — fine */ });
  }
  function releaseWakeLock() {
    if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && current) requestWakeLock();
  });

  /* ================= helpers ================= */

  function toast(msg, type, ms) {
    els.toast.textContent = msg;
    els.toast.className = 'toast' + (type ? ' ' + type : '');
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, ms || 4200);
  }

  function showBusy(text) { els.busyText.textContent = text || 'در حال آماده‌سازی…'; els.busy.hidden = false; }
  function hideBusy() { els.busy.hidden = true; }

  function guard(fn) {
    return function () {
      var args = arguments;
      showBusy();
      return Promise.resolve().then(function () { return fn.apply(null, args); })
        .catch(function (err) {
          console.error(err);
          toast((err && err.message) ? err.message : 'خطای ناشناخته', 'error', 6500);
        })
        .finally(function () {
          hideBusy();
          if (pendingReload && !current) { pendingReload = false; window.location.reload(); }
        });
    };
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function faNum(n) { return new Intl.NumberFormat('fa-IR').format(n); }

  function fmtSize(n) {
    if (!n) return '۰ بایت';
    var units = ['بایت', 'کیلوبایت', 'مگابایت', 'گیگابایت'];
    var i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), 3);
    var v = n / Math.pow(1024, i);
    return new Intl.NumberFormat('fa-IR', { maximumFractionDigits: i ? 1 : 0 }).format(v) + ' ' + units[i];
  }

  function fmtDate(ts) {
    try {
      return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
    } catch (e) { return new Date(ts).toLocaleString(); }
  }

  function cleanPath(p) {
    return String(p).replace(/\\/g, '/').replace(/^\.?\//, '').split('/')
      .filter(function (seg) { return seg && seg !== '.' && seg !== '..'; }).join('/');
  }

  function stripCommonRoot(files) {
    var paths = Object.keys(files);
    if (!paths.length) return files;
    function dirs(p) { return p.split('/').slice(0, -1); }
    var common = dirs(paths[0]);
    for (var k = 0; k < paths.length; k++) {
      var d = dirs(paths[k]);
      var i = 0;
      while (i < common.length && i < d.length && common[i] === d[i]) i++;
      common = common.slice(0, i);
      if (!common.length) break;
    }
    if (!common.length) return files;
    var prefix = common.join('/') + '/';
    var out = {};
    paths.forEach(function (p) { out[p.slice(prefix.length)] = files[p]; });
    return out;
  }

  function pickEntry(files) {
    var htmls = Object.keys(files).filter(function (p) { return /\.x?html?$/i.test(p); });
    if (!htmls.length) return null;
    function score(p) {
      var lower = p.toLowerCase();
      var depth = p.split('/').length - 1;
      if (depth === 0 && /^index\.x?html?$/.test(lower)) return -1000;
      if (depth === 0) return 0;
      return 100 + depth;
    }
    htmls.sort(function (a, b) { return score(a) - score(b) || a.localeCompare(b); });
    return htmls[0];
  }

  function runUrlFor(p, bust) {
    var base = new URL('.', document.baseURI);
    var enc = p.entry.split('/').map(encodeURIComponent).join('/');
    var url = new URL('__run__/' + p.id + '/' + enc, base);
    if (bust) url.searchParams.set('_hr', String(Date.now()));
    return url.href;
  }

  async function importUrl() {
    var raw = els.urlInput.value.trim();
    if (!raw) { toast('لینک را وارد کنید.', 'error'); return; }
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    var url;
    try { url = new URL(raw); } catch (e) { throw new Error('لینک معتبر نیست.'); }
    showBusy('در حال دریافت…');
    var res;
    try { res = await fetch(url.href); } catch (e) {
      throw new Error('دریافت ممکن نشد (احتمالاً CORS). فایل را دانلود کنید و با «فایل HTML» باز کنید.');
    }
    if (!res.ok) throw new Error('دریافت ناموفق: HTTP ' + res.status);
    var blob = await res.blob();
    var name = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || url.hostname);
    if (!/\.x?html?$/i.test(name)) name = (name || 'page') + '.html';
    var remoteBase = url.href.slice(0, url.href.lastIndexOf('/') + 1);
    await runNewProject({ name: name, entries: [{ path: name, blob: blob }], source: 'url', remoteBase: remoteBase });
    els.urlInput.value = '';
  }

  var SOURCE_LABEL = { file: 'فایل', folder: 'پوشه', zip: 'ZIP', demo: 'نمونه', url: 'لینک' };

  /* ================= service worker ================= */

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js').then(function (reg) {
      if (reg.waiting) promptUpdate(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(nw);
        });
      });
    }).catch(function (err) { console.warn('SW registration failed', err); });

    // IMPORTANT: on the very first visit the page has no controller yet; when
    // the new SW claims it, controllerchange fires. Reloading then would wipe
    // an import that is already in progress ("must add the file twice" bug).
    // Only reload when a controller EXISTED before (a real update takeover),
    // and never interrupt a running project — defer until the runner closes.
    var hadController = !!navigator.serviceWorker.controller;
    var refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }
      if (refreshing) return;
      if (current || !els.busy.hidden) { pendingReload = true; return; }
      refreshing = true;
      window.location.reload();
    });
  }

  function promptUpdate(worker) {
    toast('نسخهٔ جدید آماده است؛ برای به‌روزرسانی اینجا را لمس کنید.', 'ok', 12000);
    els.toast.style.cursor = 'pointer';
    els.toast.onclick = function () {
      els.toast.onclick = null;
      els.toast.style.cursor = '';
      worker.postMessage({ type: 'SKIP_WAITING' });
    };
  }

  function ensureSW() {
    if (!('serviceWorker' in navigator)) {
      return Promise.reject(new Error('مرورگر شما Service Worker ندارد. اپ را از لینک https (مثل GitHub Pages) باز کنید.'));
    }
    return navigator.serviceWorker.ready.then(function (reg) {
      if (navigator.serviceWorker.controller) return reg;
      return new Promise(function (resolve) {
        var done = false;
        function finish() { if (!done) { done = true; resolve(reg); } }
        navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
        setTimeout(finish, 2500);
      });
    });
  }

  function activeWorker(reg) {
    return navigator.serviceWorker.controller || (reg && reg.active) || null;
  }

  /* Hand files to the worker's memory so the first paint does not wait for disk.
     iOS/Safari notes:
     - Blobs/File objects created by the page CANNOT be used inside the SW
       process on WebKit ("NotFoundError: The object can not be found here"),
       so we send plain ArrayBuffers and the SW rebuilds its own Blobs.
     - Transferring a MessagePort to a SW throws on older Safari, so the ack
       comes back via navigator.serviceWorker "message" instead. */
  function loadIntoSW(reg, id, files, remoteBase) {
    var worker = activeWorker(reg);
    if (!worker) return Promise.reject(new Error('Service Worker در دسترس نیست.'));
    var paths = Object.keys(files);
    return Promise.all(paths.map(function (p) {
      return files[p].arrayBuffer().then(function (data) {
        return { path: p, data: data, type: files[p].type || '' };
      });
    })).then(function (items) {
      var payload = {};
      items.forEach(function (it) { payload[it.path] = { data: it.data, type: it.type }; });
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          navigator.serviceWorker.removeEventListener('message', onMsg);
          reject(new Error('پاسخ از Service Worker دریافت نشد.'));
        }, 8000);
        function onMsg(e) {
          var d = e.data;
          if (!d || d.type !== 'PROJECT_LOADED' || d.id !== id) return;
          clearTimeout(timer);
          navigator.serviceWorker.removeEventListener('message', onMsg);
          if (d.ok) resolve();
          else reject(new Error('بارگذاری پروژه در اجراگر ناموفق بود.'));
        }
        navigator.serviceWorker.addEventListener('message', onMsg);
        // WebKit buffers SW->page messages until the queue is explicitly enabled.
        if (navigator.serviceWorker.startMessages) navigator.serviceWorker.startMessages();
        worker.postMessage({ type: 'LOAD_PROJECT', id: id, files: payload, remoteBase: remoteBase || null });
      });
    });
  }

  function forgetInSW(id) {
    if (!('serviceWorker' in navigator)) return;
    var w = activeWorker(null);
    if (w) w.postMessage({ type: 'FORGET_PROJECT', id: id });
  }

  /* ================= import pipelines ================= */

  function prepareProject(opts) {
    var files = {};
    opts.entries.forEach(function (e) {
      var path = cleanPath(e.path);
      if (path) files[path] = e.blob;
    });
    files = stripCommonRoot(files);
    var entry = pickEntry(files);
    if (!entry) throw new Error('هیچ فایل HTML در این مجموعه پیدا نشد. یک فایل .html یا یک پوشه/ZIP حاوی HTML انتخاب کنید.');
    var size = Object.keys(files).reduce(function (s, p) { return s + (files[p].size || 0); }, 0);
    var meta = {
      id: uid(),
      name: (opts.name || '').trim() || entry,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      entry: entry,
      source: opts.source || 'file',
      remoteBase: opts.remoteBase || null,
      size: size,
      count: Object.keys(files).length
    };
    return { meta: meta, files: files };
  }

  function persistInBackground(meta, files) {
    HRDB.putProject(meta, files)
      .then(function () { return refreshProjects(); })
      .catch(function (err) {
        console.warn('persist failed', err);
        toast('پروژه اجرا شد اما ذخیرهٔ آفلاین آن ناموفق بود: ' + ((err && err.message) || err), 'error', 6500);
      });
  }

  async function runNewProject(opts) {
    var prepared = prepareProject(opts);
    var reg = await ensureSW();
    await loadIntoSW(reg, prepared.meta.id, prepared.files, prepared.meta.remoteBase);
    await openProject(prepared.meta);
    persistInBackground(prepared.meta, prepared.files);
    return prepared.meta;
  }

  function entriesFromFileList(list) {
    return Array.from(list).map(function (f) {
      return { path: f.webkitRelativePath || f.name, blob: f };
    });
  }

  async function importFileList(list, source, name) {
    if (!list || !list.length) return;
    var entries = entriesFromFileList(list);
    var htmlCount = entries.filter(function (e) { return /\.x?html?$/i.test(e.path); }).length;
    if (!htmlCount) throw new Error('فایل HTML انتخاب نشده است.');
    await runNewProject({ name: name, entries: entries, source: source });
  }

  async function importZip(file) {
    showBusy('در حال باز کردن ZIP…');
    var buffer = await file.arrayBuffer();
    var files = await HRZip.extract(buffer);
    var entries = Object.keys(files).map(function (p) { return { path: p, blob: files[p] }; });
    var name = file.name.replace(/\.zip$/i, '');
    await runNewProject({ name: name, entries: entries, source: 'zip' });
  }

  var SAMPLE_FILES = ['index.html', 'style.css', 'app.js', 'logo.svg', 'data.json'];

  async function importDemo() {
    var entries = [];
    for (var i = 0; i < SAMPLE_FILES.length; i++) {
      var res = await fetch(new URL('sample/' + SAMPLE_FILES[i], document.baseURI));
      if (!res.ok) throw new Error('فایل نمونه پیدا نشد: ' + SAMPLE_FILES[i]);
      entries.push({ path: SAMPLE_FILES[i], blob: await res.blob() });
    }
    await runNewProject({ name: 'نمونهٔ آزمایشی', entries: entries, source: 'demo' });
  }

  /* ================= drag & drop (files + folders) ================= */

  function walkEntry(entry, prefix, out) {
    return new Promise(function (resolve, reject) {
      if (entry.isFile) {
        entry.file(function (f) { out.push({ file: f, path: prefix + entry.name }); resolve(); }, reject);
      } else if (entry.isDirectory) {
        var reader = entry.createReader();
        var readBatch = function () {
          reader.readEntries(function (batch) {
            if (!batch.length) { resolve(); return; }
            Promise.all(batch.map(function (child) {
              return walkEntry(child, prefix + entry.name + '/', out);
            })).then(readBatch).catch(reject);
          }, reject);
        };
        readBatch();
      } else { resolve(); }
    });
  }

  async function entriesFromDataTransfer(dt) {
    var out = [];
    var roots = [];
    if (dt.items && dt.items.length) {
      for (var i = 0; i < dt.items.length; i++) {
        var item = dt.items[i];
        if (item.kind === 'file' && item.webkitGetAsEntry) {
          var entry = item.webkitGetAsEntry();
          if (entry) roots.push(entry);
        }
      }
    }
    if (roots.length) {
      await Promise.all(roots.map(function (r) { return walkEntry(r, '', out); }));
      return out.map(function (e) { return { path: e.path, blob: e.file }; });
    }
    return Array.from(dt.files || []).map(function (f) { return { path: f.name, blob: f }; });
  }

  async function handleDrop(dt) {
    var entries = await entriesFromDataTransfer(dt);
    if (!entries.length) return;
    if (entries.length === 1 && /\.zip$/i.test(entries[0].path)) {
      await importZip(entries[0].blob);
      return;
    }
    await runNewProject({
      name: entries.length === 1 ? entries[0].path.split('/').pop() : 'پروژهٔ رهاشده',
      entries: entries,
      source: 'folder'
    });
  }

  var dragDepth = 0;
  function hasFiles(e) {
    return e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1;
  }
  window.addEventListener('dragenter', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    els.dropOverlay.hidden = false;
  });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', function (e) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) els.dropOverlay.hidden = true;
  });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.hidden = true;
    guard(function () { return handleDrop(e.dataTransfer); })();
  });

  /* ================= project list ================= */

  var FILE_ICON = '<svg viewBox="0 0 24 24" width="21" height="21"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5zM14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  async function refreshProjects() {
    var list = await HRDB.allMeta();
    list.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    els.projects.innerHTML = '';
    els.empty.hidden = list.length > 0;

    list.forEach(function (p) {
      var card = document.createElement('article');
      card.className = 'project';

      var head = document.createElement('div');
      head.className = 'project-head';
      var icon = document.createElement('div');
      icon.className = 'project-icon';
      icon.innerHTML = FILE_ICON;
      var name = document.createElement('div');
      name.className = 'project-name';
      name.textContent = p.name;
      head.appendChild(icon);
      head.appendChild(name);

      var meta = document.createElement('div');
      meta.className = 'project-meta';
      var bits = [
        SOURCE_LABEL[p.source] || 'فایل',
        faNum(p.count || 0) + ' فایل',
        fmtSize(p.size || 0),
        fmtDate(p.updatedAt || p.createdAt)
      ];
      bits.forEach(function (b) {
        var s = document.createElement('span');
        s.textContent = b;
        meta.appendChild(s);
      });

      var actions = document.createElement('div');
      actions.className = 'project-actions';

      var open = document.createElement('button');
      open.className = 'btn primary';
      open.textContent = 'اجرا';
      open.addEventListener('click', guard(function () { return openProject(p); }));

      var del = document.createElement('button');
      del.className = 'icon-btn';
      del.title = 'حذف';
      del.setAttribute('aria-label', 'حذف');
      del.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17"><path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m-9 0l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      del.addEventListener('click', guard(async function () {
        if (!window.confirm('پروژهٔ «' + p.name + '» حذف شود؟')) return;
        await HRDB.del(p.id);
        forgetInSW(p.id);
        await refreshProjects();
        toast('پروژه حذف شد.', 'ok');
      }));

      actions.appendChild(open);
      actions.appendChild(del);

      card.appendChild(head);
      card.appendChild(meta);
      card.appendChild(actions);
      els.projects.appendChild(card);
    });

    updateStorageInfo(list);
  }

  function updateStorageInfo(list) {
    var total = list.reduce(function (s, p) { return s + (p.size || 0); }, 0);
    var text = faNum(list.length) + ' پروژه · ' + fmtSize(total);
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (est) {
        if (est && est.usage) {
          els.storageInfo.textContent = text + ' · حافظهٔ مرورگر: ' + fmtSize(est.usage);
        } else {
          els.storageInfo.textContent = text;
        }
      }).catch(function () { els.storageInfo.textContent = text; });
    } else {
      els.storageInfo.textContent = text;
    }
  }

  /* ================= runner ================= */

  async function openProject(p) {
    await ensureSW();
    current = p;
    clearConsole();
    els.runName.textContent = p.name;
    els.runMeta.textContent = (SOURCE_LABEL[p.source] || '') + ' · ' + faNum(p.count || 0) + ' فایل · ' + fmtSize(p.size || 0);
    els.runner.hidden = false;
    document.body.classList.add('running');
    els.frame.src = runUrlFor(p, true);
    HRDB.patchMeta(p.id, { updatedAt: Date.now() }).catch(function () {});
    if (document.fullscreenEnabled) els.btnFull.hidden = false;
    requestWakeLock();
  }

  function closeRunner() {
    releaseWakeLock();
    els.runner.hidden = true;
    document.body.classList.remove('running');
    els.frame.src = 'about:blank';
    els.consolePanel.hidden = true;
    current = null;
    refreshProjects();
    if (pendingReload) { pendingReload = false; window.location.reload(); }
  }

  function reloadFrame() {
    if (!current) return;
    clearConsole();
    els.frame.src = runUrlFor(current, true);
  }

  function clearConsole() {
    els.consoleLines.innerHTML = '';
    consoleTotal = 0;
    els.consoleCount.hidden = true;
    els.consoleCount.textContent = '0';
  }

  function addConsoleLine(level, text, time) {
    var line = document.createElement('div');
    line.className = 'console-line ' + (level || 'log');
    var t = document.createElement('span');
    t.className = 't';
    var d = new Date(time || Date.now());
    t.textContent = d.toTimeString().slice(0, 8);
    line.appendChild(t);
    line.appendChild(document.createTextNode(text));
    els.consoleLines.appendChild(line);
    while (els.consoleLines.childNodes.length > 500) els.consoleLines.removeChild(els.consoleLines.firstChild);
    els.consoleLines.scrollTop = els.consoleLines.scrollHeight;
    consoleTotal++;
    if (els.consolePanel.hidden) {
      els.consoleCount.hidden = false;
      els.consoleCount.textContent = consoleTotal > 99 ? '99+' : String(consoleTotal);
    }
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__hr !== 1 || d.kind !== 'console') return;
    addConsoleLine(d.level, d.text, d.time);
  });

  /* ================= install / PWA ================= */

  function setupInstall() {
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      els.btnInstall.hidden = false;
    });
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      els.btnInstall.hidden = true;
      toast('اپ نصب شد 🎉', 'ok');
    });
    els.btnInstall.addEventListener('click', function () {
      if (!deferredPrompt) { openInstallModal(); return; }
      deferredPrompt.prompt();
      deferredPrompt.userChoice.finally(function () { deferredPrompt = null; els.btnInstall.hidden = true; });
    });

    if (IS_IOS && !IS_STANDALONE && !localStorage.getItem('hr-ios-banner-dismissed')) {
      els.iosBanner.hidden = false;
    }
    els.iosBannerClose.addEventListener('click', function () {
      els.iosBanner.hidden = true;
      try { localStorage.setItem('hr-ios-banner-dismissed', '1'); } catch (e) {}
    });
    els.btnHelp.addEventListener('click', openInstallModal);
    els.installClose.addEventListener('click', closeInstallModal);
    els.installOk.addEventListener('click', closeInstallModal);
    els.installModal.addEventListener('click', function (e) { if (e.target === els.installModal) closeInstallModal(); });
    window.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !els.installModal.hidden) closeInstallModal(); });
  }

  function openInstallModal() { els.installModal.hidden = false; }
  function closeInstallModal() { els.installModal.hidden = true; }

  /* ================= network badge ================= */

  function updateNet() {
    var on = navigator.onLine;
    els.netBadge.textContent = on ? 'آنلاین' : 'آفلاین';
    els.netBadge.className = 'badge ' + (on ? 'online' : 'offline');
  }

  /* ================= wiring ================= */

  function wire() {
    els.dropzone.addEventListener('click', function () { els.fileInput.click(); });
    els.dropzone.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
    });
    els.btnFile.addEventListener('click', function () { els.fileInput.click(); });
    els.btnFolder.addEventListener('click', function () {
      (IS_IOS ? els.multiInput : els.folderInput).click();
    });
    els.btnZip.addEventListener('click', function () { els.zipInput.click(); });
    els.btnDemo.addEventListener('click', guard(importDemo));
    els.btnRunUrl.addEventListener('click', guard(importUrl));
    els.urlInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); guard(importUrl)(); }
    });

    els.fileInput.addEventListener('change', function () {
      var files = Array.from(els.fileInput.files || []);
      els.fileInput.value = '';
      if (files.length) guard(function () { return importFileList(files, 'file'); })();
    });
    els.folderInput.addEventListener('change', function () {
      var files = Array.from(els.folderInput.files || []);
      els.folderInput.value = '';
      if (files.length) guard(function () { return importFileList(files, 'folder'); })();
    });
    els.multiInput.addEventListener('change', function () {
      var files = Array.from(els.multiInput.files || []);
      els.multiInput.value = '';
      if (files.length) guard(function () { return importFileList(files, 'folder'); })();
    });
    els.zipInput.addEventListener('change', function () {
      var f = els.zipInput.files && els.zipInput.files[0];
      els.zipInput.value = '';
      if (f) guard(function () { return importZip(f); })();
    });

    els.btnBack.addEventListener('click', closeRunner);
    els.btnReload.addEventListener('click', reloadFrame);
    els.btnNewTab.addEventListener('click', function () {
      if (current) window.open(runUrlFor(current, false), '_blank', 'noopener');
    });
    els.btnFull.addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else els.runner.requestFullscreen().catch(function () {});
    });
    els.btnConsole.addEventListener('click', function () {
      els.consolePanel.hidden = !els.consolePanel.hidden;
      if (!els.consolePanel.hidden) { els.consoleCount.hidden = true; }
    });
    els.btnClearConsole.addEventListener('click', clearConsole);

    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
  }

  /* ================= init ================= */

  registerSW();
  setupInstall();
  wire();
  updateNet();
  refreshProjects().catch(function (err) { console.warn(err); });
  // Convert legacy Blob records to ArrayBuffers (Safari-safe). Page-side, quiet.
  // Runs once per device; new records are always ArrayBuffers.
  if (window.HRDB && HRDB.migrateLegacyFiles) {
    var migrated = false;
    try { migrated = localStorage.getItem('hr-files-buffers-v1') === '1'; } catch (e) {}
    if (!migrated) {
      HRDB.migrateLegacyFiles().then(function () {
        try { localStorage.setItem('hr-files-buffers-v1', '1'); } catch (e) {}
      }).catch(function (err) { console.warn('legacy migration', err); });
    }
  }
})();
