/* HTML Runner — minimal ZIP extractor (stored + deflate). No external libraries. */
'use strict';

var HRZip = (function () {
  var utf8 = new TextDecoder('utf-8');

  function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('مرورگر شما از باز کردن ZIP فشرده پشتیبانی نمی‌کند. لطفاً iOS را به ۱۶٫۴ یا جدیدتر به‌روزرسانی کنید.'));
    }
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer();
  }

  /* extract(arrayBuffer) -> { 'path/file.ext': Blob, ... } */
  async function extract(buffer) {
    var view = new DataView(buffer);
    var u8 = new Uint8Array(buffer);
    var len = buffer.byteLength;
    if (len < 22) throw new Error('فایل ZIP معتبر نیست (خیلی کوچک است).');

    // Locate End Of Central Directory record (scan backwards, comment may follow).
    var eocd = -1;
    var minPos = Math.max(0, len - 22 - 65535);
    for (var i = len - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('فایل ZIP معتبر نیست یا خراب شده است.');

    var count = view.getUint16(eocd + 10, true);
    var cdOffset = view.getUint32(eocd + 16, true);
    if (cdOffset === 0xFFFFFFFF || count === 0xFFFF) {
      throw new Error('فایل‌های ZIP64 (بسیار بزرگ) پشتیبانی نمی‌شوند.');
    }

    // Parse the central directory into descriptors (fast, synchronous).
    var entries = [];
    var p = cdOffset;
    for (var n = 0; n < count; n++) {
      if (p + 46 > len || view.getUint32(p, true) !== 0x02014b50) {
        throw new Error('ساختار ZIP خراب است (central directory).');
      }
      var method = view.getUint16(p + 10, true);
      var csize = view.getUint32(p + 20, true);
      var usize = view.getUint32(p + 24, true);
      var nameLen = view.getUint16(p + 28, true);
      var extraLen = view.getUint16(p + 30, true);
      var commentLen = view.getUint16(p + 32, true);
      var localOffset = view.getUint32(p + 42, true);
      var name = utf8.decode(u8.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;

      var baseName = name.split('/').pop();
      if (name.endsWith('/') || name.indexOf('__MACOSX/') === 0 || baseName === '.DS_Store' || baseName.indexOf('._') === 0) continue;
      if (csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
        throw new Error('فایل‌های ZIP64 (بسیار بزرگ) پشتیبانی نمی‌شوند.');
      }
      if (localOffset + 30 > len || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('ساختار ZIP خراب است (local header).');
      }
      var lNameLen = view.getUint16(localOffset + 26, true);
      var lExtraLen = view.getUint16(localOffset + 28, true);
      var dataStart = localOffset + 30 + lNameLen + lExtraLen;
      if (dataStart + csize > len) throw new Error('ساختار ZIP خراب است (data).');
      entries.push({
        name: name.replace(/\\/g, '/'),
        method: method,
        usize: usize,
        data: u8.subarray(dataStart, dataStart + csize)
      });
    }
    if (!entries.length) throw new Error('فایل ZIP خالی است.');

    // Decompress with limited concurrency so many-file archives open much faster.
    var files = {};
    var cursor = 0;
    async function worker() {
      while (cursor < entries.length) {
        var e = entries[cursor++];
        var out;
        if (e.method === 0) {
          out = e.data.slice();
        } else if (e.method === 8) {
          out = new Uint8Array(await inflateRaw(e.data));
        } else {
          throw new Error('روش فشرده‌سازی پشتیبانی نمی‌شود: ' + e.method);
        }
        if (e.usize && out.byteLength !== e.usize) {
          throw new Error('اندازهٔ فایل پس از استخراج مطابقت ندارد: ' + e.name);
        }
        files[e.name] = new Blob([out]);
      }
    }
    var workers = [];
    for (var w = 0; w < Math.min(8, entries.length); w++) workers.push(worker());
    await Promise.all(workers);
    return files;
  }

  return { extract: extract };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = HRZip;
