/* HTML Runner — shared IndexedDB helpers (app + service worker)
   v2 schema: metadata and file contents are stored SEPARATELY so listing projects
   never loads file contents, and serving one asset never loads the whole project.

   IMPORTANT (iOS/Safari): file bytes are stored as ArrayBuffer, NOT Blob/File.
   WebKit runs service workers in a separate process and cannot resolve Blob
   references stored by the page ("NotFoundError: The object can not be found here").
   ArrayBuffers are plain data and work in every process. Legacy Blob records are
   still readable and are converted in the background by migrateLegacyFiles(). */
'use strict';

var HRDB = (function () {
  var NAME = 'html-runner-db';
  var VERSION = 2;
  var META = 'meta';
  var FILES = 'files';
  var _db = null;

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = function (ev) {
        var db = req.result;
        var tx = req.transaction;
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(FILES)) {
          var fs = db.createObjectStore(FILES, { keyPath: ['id', 'path'] });
          fs.createIndex('by_id', 'id', { unique: false });
        }
        // Migrate v1 (single "projects" store holding full blobs) -> v2.
        // Blob values are kept as-is here (upgrade transactions are synchronous);
        // migrateLegacyFiles() converts them to ArrayBuffers right after open.
        if (ev.oldVersion >= 1 && db.objectStoreNames.contains('projects')) {
          var old = tx.objectStore('projects');
          var metaStore = tx.objectStore(META);
          var fileStore = tx.objectStore(FILES);
          old.openCursor().onsuccess = function (e) {
            var cur = e.target.result;
            if (!cur) { db.deleteObjectStore('projects'); return; }
            var p = cur.value || {};
            var files = p.files || {};
            metaStore.put({
              id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt,
              entry: p.entry, source: p.source, remoteBase: p.remoteBase || null,
              size: p.size || 0, count: p.count || Object.keys(files).length
            });
            Object.keys(files).forEach(function (path) {
              fileStore.put({ id: p.id, path: path, blob: files[path], size: files[path].size || 0 });
            });
            cur.continue();
          };
        }
      };
      req.onsuccess = function () {
        _db = req.result;
        _db.onversionchange = function () { _db.close(); _db = null; };
        resolve(_db);
      };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
  }

  function reqAsPromise(r) {
    return new Promise(function (resolve, reject) {
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }

  function txAsPromise(t) {
    return new Promise(function (resolve, reject) {
      t.oncomplete = function () { resolve(); };
      t.onerror = function () { reject(t.error); };
      t.onabort = function () { reject(t.error || new Error('IndexedDB transaction aborted')); };
    });
  }

  function getMeta(id) {
    return open().then(function (db) {
      return reqAsPromise(db.transaction(META, 'readonly').objectStore(META).get(id))
        .then(function (m) { return m || null; });
    });
  }

  function allMeta() {
    return open().then(function (db) {
      return reqAsPromise(db.transaction(META, 'readonly').objectStore(META).getAll())
        .then(function (list) { return list || []; });
    });
  }

  /* Record -> Blob. New records hold ArrayBuffer data (Safari-safe across
     processes); legacy records hold a Blob (readable in the page, and in the
     SW on browsers without the WebKit limitation). */
  function recordToBlob(rec) {
    if (!rec) return null;
    if (rec.data) return new Blob([rec.data], { type: rec.type || '' });
    return rec.blob || null;
  }

  function getFile(id, path) {
    return open().then(function (db) {
      return reqAsPromise(db.transaction(FILES, 'readonly').objectStore(FILES).get([id, path]))
        .then(recordToBlob);
    });
  }

  function listPaths(id) {
    return open().then(function (db) {
      var idx = db.transaction(FILES, 'readonly').objectStore(FILES).index('by_id');
      return reqAsPromise(idx.getAllKeys(IDBKeyRange.only(id)))
        .then(function (keys) { return (keys || []).map(function (k) { return k[1]; }); });
    });
  }

  function putProject(meta, files) {
    var paths = Object.keys(files);
    // Convert outside the transaction: Blob.arrayBuffer() is async and would
    // let an IDB transaction auto-commit between puts.
    return Promise.all(paths.map(function (p) {
      var b = files[p];
      return b.arrayBuffer().then(function (data) {
        return { id: meta.id, path: p, data: data, type: b.type || '', size: b.size || data.byteLength };
      });
    })).then(function (records) {
      return open().then(function (db) {
        var t = db.transaction([META, FILES], 'readwrite');
        t.objectStore(META).put(meta);
        var fs = t.objectStore(FILES);
        records.forEach(function (r) { fs.put(r); });
        return txAsPromise(t).then(function () { return meta; });
      });
    });
  }

  /* Convert legacy Blob records (v1 migration / app v1.1.0) to ArrayBuffer.
     Runs in the page, where reading those Blobs is reliable. Per-record
     transactions keep everything valid; failures are skipped, not fatal. */
  async function migrateLegacyFiles() {
    var db = await open();
    var keys = (await reqAsPromise(db.transaction(FILES, 'readonly').objectStore(FILES).getAllKeys())) || [];
    var converted = 0;
    for (var i = 0; i < keys.length; i++) {
      try {
        var key = keys[i];
        var rec = await reqAsPromise(db.transaction(FILES, 'readonly').objectStore(FILES).get(key));
        if (!rec || rec.data || !rec.blob) continue;
        var data = await rec.blob.arrayBuffer();
        var t = db.transaction(FILES, 'readwrite');
        t.objectStore(FILES).put({
          id: key[0], path: key[1], data: data,
          type: rec.blob.type || '', size: rec.blob.size || data.byteLength
        });
        await txAsPromise(t);
        converted++;
      } catch (e) { /* skip unreadable legacy record */ }
    }
    return converted;
  }

  function patchMeta(id, patch) {
    return open().then(function (db) {
      var t = db.transaction(META, 'readwrite');
      var store = t.objectStore(META);
      store.get(id).onsuccess = function (e) {
        var m = e.target.result;
        if (m) store.put(Object.assign(m, patch));
      };
      return txAsPromise(t);
    });
  }

  function del(id) {
    return open().then(function (db) {
      var t = db.transaction([META, FILES], 'readwrite');
      t.objectStore(META).delete(id);
      var idx = t.objectStore(FILES).index('by_id');
      idx.openCursor(IDBKeyRange.only(id)).onsuccess = function (e) {
        var cur = e.target.result;
        if (cur) { cur.delete(); cur.continue(); }
      };
      return txAsPromise(t);
    });
  }

  return {
    open: open, getMeta: getMeta, allMeta: allMeta, getFile: getFile, listPaths: listPaths,
    putProject: putProject, patchMeta: patchMeta, del: del, migrateLegacyFiles: migrateLegacyFiles
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = HRDB;
