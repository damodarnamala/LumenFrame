/*
 * LumenFrame background service — com.lumenframe.slideshow.service
 *
 * Zero external npm dependencies. Uses only Node built-ins plus LG's native
 * `webos-service` module (present on the TV, absent on a dev machine).
 *
 * Written in conservative ES5-style syntax (var, callbacks, no optional
 * chaining / nullish coalescing / class fields) so it runs on every Node
 * runtime shipped with webOS TV 4.x through webOS 24/25.
 *
 * Responsibilities
 *   - HTTP server on :8765 (REST + Server-Sent Events + mobile web portal)
 *   - Zero-dependency binary multipart/form-data parser
 *   - JPEG/PNG/WebP header probing (dimensions, EXIF orientation + capture date)
 *   - USB scanner / importer, public Google Photos shared-album importer
 *   - Sandboxed storage in service/data/media + sweepOrphanFiles() reconciliation
 *   - Luna bus methods (heartbeat subscription keeps the service alive)
 */
'use strict';

var fs = require('fs');
var path = require('path');
var http = require('http');
var https = require('https');
var os = require('os');
var crypto = require('crypto');
var urlLib = require('url');
var mobileUI = require('./mobile-ui');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
var SERVICE_ID = 'com.lumenframe.slideshow.service';
var VERSION = '1.0.0';
var PORT = parseInt(process.env.LUMEN_PORT || '8765', 10);
var MAX_PHOTOS = 25;
var MAX_TRACKS = 5;
var MAX_UPLOAD_BYTES = 40 * 1024 * 1024;   // one multipart request
var MAX_FILE_BYTES = 30 * 1024 * 1024;     // one photo / track
var MAX_DERIVED_BYTES = 6 * 1024 * 1024;   // TV-generated thumb/display jpeg
var MAX_JSON_BYTES = 256 * 1024;
var MAX_HTML_BYTES = 12 * 1024 * 1024;     // Google Photos album page
var MAX_USB_DEPTH = 3;                     // levels below each USB volume root
var MAX_USB_ENTRIES = 600;
var TMP_STALE_MS = 15 * 60 * 1000;
var USB_ROOTS = ['/tmp/usb', '/media/usb', '/media/internal'];
var PHOTO_EXT = { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp' };
var AUDIO_EXT = { mp3: 'audio/mpeg', aac: 'audio/aac', m4a: 'audio/mp4' };
var MIME = {
  jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp3: 'audio/mpeg', aac: 'audio/aac', m4a: 'audio/mp4', json: 'application/json'
};

// ---------------------------------------------------------------------------
// webOS service bus (optional — absent when running `node service.js` locally)
// ---------------------------------------------------------------------------
var WebOSService = null;
try { WebOSService = require('webos-service'); } catch (e) { WebOSService = null; }
var ON_TV = !!WebOSService;
var service = ON_TV ? new WebOSService(SERVICE_ID) : null;

function log() {
  var args = Array.prototype.slice.call(arguments);
  args.unshift('[lumenframe]');
  console.log.apply(console, args);
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------
function mkdirp(dir) {
  if (fs.existsSync(dir)) return;
  mkdirp(path.dirname(dir));
  try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

function safeUnlink(file) {
  try { fs.unlinkSync(file); return true; } catch (e) { return false; }
}

function writeFileAtomic(file, data) {
  var tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function isWritable(dir) {
  try {
    mkdirp(dir);
    var probe = path.join(dir, '.probe-' + process.pid);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch (e) {
    return false;
  }
}

function dirSize(dir) {
  var total = 0;
  var names;
  try { names = fs.readdirSync(dir); } catch (e) { return 0; }
  names.forEach(function (n) {
    var p = path.join(dir, n);
    try {
      var st = fs.statSync(p);
      total += st.isDirectory() ? dirSize(p) : st.size;
    } catch (e) { /* ignore */ }
  });
  return total;
}

/*
 * Storage root resolution. The sandboxed location is service/data, which lives
 * inside the installed service package, so uninstalling the app removes every
 * stored byte. If a firmware mounts the package read-only we fall back to a
 * per-app tmp directory (cleared on reboot) and report sandboxed:false.
 * On a dev machine data goes to <repo>/.devdata so it is never packaged.
 */
function resolveStorage() {
  var sandbox = path.join(__dirname, 'data');
  var candidates = [];
  if (process.env.LUMEN_DATA_DIR) candidates.push(process.env.LUMEN_DATA_DIR);
  candidates.push(ON_TV ? sandbox : path.join(__dirname, '..', '.devdata'));
  candidates.push(path.join(os.tmpdir(), 'com.lumenframe.slideshow'));
  for (var i = 0; i < candidates.length; i++) {
    if (isWritable(path.join(candidates[i], 'media'))) {
      return { root: candidates[i], sandboxed: candidates[i] === sandbox || !ON_TV };
    }
  }
  throw new Error('No writable storage location available');
}

var STORAGE = resolveStorage();
var DATA_DIR = STORAGE.root;
var MEDIA_DIR = path.join(DATA_DIR, 'media');
var DERIVED_DIR = path.join(MEDIA_DIR, 'derived');
var TMP_DIR = path.join(MEDIA_DIR, '.tmp');
var LIBRARY_FILE = path.join(MEDIA_DIR, 'library.json');
var CONFIG_FILE = path.join(DATA_DIR, 'config.json');
mkdirp(DERIVED_DIR);
mkdirp(TMP_DIR);
log('storage', DATA_DIR, STORAGE.sandboxed ? '(sandboxed)' : '(fallback)');

// ---------------------------------------------------------------------------
// Config (access key for LAN clients) and library
// ---------------------------------------------------------------------------
function loadConfig() {
  var cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { cfg = null; }
  if (!cfg || typeof cfg.key !== 'string' || cfg.key.length < 16) {
    cfg = { key: crypto.randomBytes(12).toString('hex') };
    writeFileAtomic(CONFIG_FILE, JSON.stringify(cfg));
  }
  return cfg;
}
var CONFIG = loadConfig();

function emptyLibrary() {
  return { version: 1, rev: 0, photos: [], tracks: [], activeTrackId: null };
}

function loadLibrary() {
  try {
    var lib = JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'));
    if (!lib || !Array.isArray(lib.photos)) return emptyLibrary();
    if (!Array.isArray(lib.tracks)) lib.tracks = [];
    if (typeof lib.rev !== 'number') lib.rev = 0;
    // Drop records whose media vanished (e.g. interrupted purge).
    lib.photos = lib.photos.filter(function (p) {
      return p && p.file && fs.existsSync(path.join(MEDIA_DIR, p.file));
    });
    lib.tracks = lib.tracks.filter(function (t) {
      return t && t.file && fs.existsSync(path.join(MEDIA_DIR, t.file));
    });
    if (lib.activeTrackId && !findTrackIn(lib, lib.activeTrackId)) lib.activeTrackId = null;
    return lib;
  } catch (e) {
    return emptyLibrary();
  }
}

function findTrackIn(lib, id) {
  for (var i = 0; i < lib.tracks.length; i++) if (lib.tracks[i].id === id) return lib.tracks[i];
  return null;
}

var library = loadLibrary();

function saveLibrary() {
  library.rev += 1;
  writeFileAtomic(LIBRARY_FILE, JSON.stringify(library, null, 1));
  broadcast('library', publicLibrary());
}

function publicLibrary() {
  return {
    rev: library.rev,
    maxPhotos: MAX_PHOTOS,
    maxTracks: MAX_TRACKS,
    photos: library.photos,
    tracks: library.tracks,
    activeTrackId: library.activeTrackId
  };
}

function findPhoto(id) {
  for (var i = 0; i < library.photos.length; i++) if (library.photos[i].id === id) return library.photos[i];
  return null;
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

// ---------------------------------------------------------------------------
// Image / audio header probing
// ---------------------------------------------------------------------------
function parseExif(buf, start, end) {
  var out = { orientation: 1, takenAt: null };
  if (start + 8 > end) return out;
  var le;
  var bo = buf.toString('ascii', start, start + 2);
  if (bo === 'II') le = true; else if (bo === 'MM') le = false; else return out;
  function u16(o) { return le ? buf.readUInt16LE(o) : buf.readUInt16BE(o); }
  function u32(o) { return le ? buf.readUInt32LE(o) : buf.readUInt32BE(o); }
  function ascii(entry) {
    var count = u32(entry + 4);
    var off = count > 4 ? start + u32(entry + 8) : entry + 8;
    if (off < start || off + count > end) return null;
    return buf.toString('ascii', off, off + count).replace(/\0+$/, '');
  }
  function readIfd(ifdOff, visit) {
    var base = start + ifdOff;
    if (base + 2 > end) return;
    var n = u16(base);
    for (var i = 0; i < n; i++) {
      var e = base + 2 + i * 12;
      if (e + 12 > end) return;
      visit(u16(e), e);
    }
  }
  var exifIfd = 0;
  var dateTime = null;
  var original = null;
  try {
    readIfd(u32(start + 4), function (tag, e) {
      if (tag === 0x0112) out.orientation = u16(e + 8) || 1;
      else if (tag === 0x8769) exifIfd = u32(e + 8);
      else if (tag === 0x0132) dateTime = ascii(e);
    });
    if (exifIfd) {
      readIfd(exifIfd, function (tag, e) {
        if (tag === 0x9003) original = ascii(e);
      });
    }
  } catch (err) { /* malformed EXIF — keep defaults */ }
  var raw = original || dateTime;
  var m = raw && /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw);
  if (m && m[1] !== '0000') out.takenAt = m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6];
  if (out.orientation < 1 || out.orientation > 8) out.orientation = 1;
  return out;
}

function probeJpeg(buf) {
  var res = { type: 'jpeg', width: 0, height: 0, exifOrientation: 1, takenAt: null };
  var i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    var marker = buf[i + 1];
    if (marker === 0xFF) { i++; continue; }
    if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
    if (marker === 0xD9 || marker === 0xDA) break;
    var len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    var segEnd = Math.min(buf.length, i + 2 + len);
    if (marker === 0xE1 && buf.toString('ascii', i + 4, i + 10) === 'Exif\0\0') {
      var ex = parseExif(buf, i + 10, segEnd);
      res.exifOrientation = ex.orientation;
      res.takenAt = ex.takenAt;
    } else if ((marker >= 0xC0 && marker <= 0xCF) && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      // SOF0 (baseline), SOF2 (progressive) and the other frame types
      if (i + 9 <= buf.length) {
        res.height = buf.readUInt16BE(i + 5);
        res.width = buf.readUInt16BE(i + 7);
      }
    }
    i += 2 + len;
  }
  return res.width && res.height ? res : null;
}

function probeImage(buf) {
  if (!buf || buf.length < 32) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8) return probeJpeg(buf);
  if (buf.readUInt32BE(0) === 0x89504E47 && buf.readUInt32BE(4) === 0x0D0A1A0A &&
      buf.toString('ascii', 12, 16) === 'IHDR') {
    return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), exifOrientation: 1, takenAt: null };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    var chunk = buf.toString('ascii', 12, 16);
    var w = 0, h = 0;
    if (chunk === 'VP8 ' && buf.length >= 30) {
      w = buf.readUInt16LE(26) & 0x3FFF;
      h = buf.readUInt16LE(28) & 0x3FFF;
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      var b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      w = 1 + (((b1 & 0x3F) << 8) | b0);
      h = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6));
    } else if (chunk === 'VP8X' && buf.length >= 30) {
      w = 1 + buf.readUIntLE(24, 3);
      h = 1 + buf.readUIntLE(27, 3);
    }
    return w && h ? { type: 'webp', width: w, height: h, exifOrientation: 1, takenAt: null } : null;
  }
  return null;
}

function probeAudio(buf, ext) {
  if (!buf || buf.length < 12 || !AUDIO_EXT[ext]) return false;
  if (buf.toString('ascii', 0, 3) === 'ID3') return true;                 // MP3 with ID3v2
  if (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0) return true;           // MPEG / ADTS sync
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true;                // M4A / MP4 audio
  return false;
}

/* Effective orientation after EXIF orientation and user rotation. */
function classify(photo) {
  var w = photo.width, h = photo.height;
  if (photo.exifOrientation >= 5) { var t = w; w = h; h = t; }
  if ((photo.rotation || 0) % 180 === 90) { var t2 = w; w = h; h = t2; }
  photo.orientation = h > w ? 'portrait' : 'landscape';
  photo.aspect = Math.round((w / h) * 10000) / 10000;
  return photo;
}

function cleanName(name, fallback) {
  var base = path.basename(String(name || '')).replace(/[\u0000-\u001f<>:"\\|?*]/g, '').trim();
  if (!base) base = fallback;
  return base.length > 80 ? base.slice(0, 80) : base;
}

function extOf(name) {
  var m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

// ---------------------------------------------------------------------------
// Library mutations
// ---------------------------------------------------------------------------
function writeMediaFile(buf, ext) {
  var file = newId() + '-' + Date.now().toString(36) + '.' + ext;
  var tmp = path.join(TMP_DIR, file + '.part');
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, path.join(MEDIA_DIR, file));
  return file;
}

/* Returns {photo} or {track} or {error, code}. Persists + broadcasts. */
function addMediaFromBuffer(buf, originalName, source, opts) {
  opts = opts || {};
  var ext = extOf(originalName);
  if (buf.length > MAX_FILE_BYTES) return { error: 'File too large (max 30 MB)', code: 413 };

  var info = probeImage(buf);
  if (info) {
    if (library.photos.length >= MAX_PHOTOS) return { error: 'Photo limit reached (' + MAX_PHOTOS + ')', code: 409 };
    var file = writeMediaFile(buf, info.type === 'jpeg' ? 'jpg' : info.type);
    var photo = classify({
      id: newId(),
      file: file,
      name: cleanName(originalName, 'Photo'),
      source: source,
      width: info.width,
      height: info.height,
      exifOrientation: info.exifOrientation,
      takenAt: info.takenAt,
      addedAt: new Date().toISOString(),
      favorite: false,
      rotation: 0,
      thumb: null,
      display: null,
      color: null,
      bytes: buf.length
    });
    library.photos.push(photo);
    if (!opts.deferSave) saveLibrary();
    return { photo: photo };
  }

  if (probeAudio(buf, ext)) {
    if (library.tracks.length >= MAX_TRACKS) return { error: 'Track limit reached (' + MAX_TRACKS + ')', code: 409 };
    var tfile = writeMediaFile(buf, ext);
    var track = {
      id: newId(),
      file: tfile,
      name: cleanName(originalName, 'Ambient track'),
      source: source,
      mime: AUDIO_EXT[ext],
      addedAt: new Date().toISOString(),
      bytes: buf.length
    };
    library.tracks.push(track);
    if (!library.activeTrackId) library.activeTrackId = track.id;
    if (!opts.deferSave) saveLibrary();
    return { track: track };
  }

  return { error: 'Unsupported file type (JPG, PNG, WebP, MP3, AAC, M4A)', code: 415 };
}

function removeDerived(photo) {
  if (photo.thumb) safeUnlink(path.join(DERIVED_DIR, photo.thumb));
  if (photo.display) safeUnlink(path.join(DERIVED_DIR, photo.display));
}

function deletePhoto(id) {
  var idx = -1;
  for (var i = 0; i < library.photos.length; i++) if (library.photos[i].id === id) idx = i;
  if (idx < 0) return false;
  var photo = library.photos.splice(idx, 1)[0];
  safeUnlink(path.join(MEDIA_DIR, photo.file));
  removeDerived(photo);
  saveLibrary();
  sweepOrphanFiles({ reason: 'delete' });
  return true;
}

function deleteTrack(id) {
  var idx = -1;
  for (var i = 0; i < library.tracks.length; i++) if (library.tracks[i].id === id) idx = i;
  if (idx < 0) return false;
  var track = library.tracks.splice(idx, 1)[0];
  safeUnlink(path.join(MEDIA_DIR, track.file));
  if (library.activeTrackId === id) library.activeTrackId = library.tracks.length ? library.tracks[0].id : null;
  saveLibrary();
  sweepOrphanFiles({ reason: 'delete' });
  return true;
}

function purgeAll() {
  library = emptyLibrary();
  writeFileAtomic(LIBRARY_FILE, JSON.stringify(library));
  var removed = sweepOrphanFiles({ reason: 'purge', clearTmp: true });
  library.rev = 1;
  saveLibrary();
  broadcast('purged', { at: Date.now() });
  return removed;
}

function reorderPhotos(ids) {
  if (!Array.isArray(ids)) return false;
  var byId = {};
  library.photos.forEach(function (p) { byId[p.id] = p; });
  var next = [];
  ids.forEach(function (id) {
    if (byId[id]) { next.push(byId[id]); delete byId[id]; }
  });
  library.photos.forEach(function (p) { if (byId[p.id]) next.push(p); });
  library.photos = next;
  saveLibrary();
  return true;
}

// ---------------------------------------------------------------------------
// sweepOrphanFiles — reconcile disk with library.json
// ---------------------------------------------------------------------------
function sweepOrphanFiles(opts) {
  opts = opts || {};
  var keep = { 'library.json': true };
  var keepDerived = {};
  library.photos.forEach(function (p) {
    keep[p.file] = true;
    if (p.thumb) keepDerived[p.thumb] = true;
    if (p.display) keepDerived[p.display] = true;
  });
  library.tracks.forEach(function (t) { keep[t.file] = true; });

  var removed = 0;
  var now = Date.now();
  function sweepDir(dir, keepSet, isTmp) {
    var names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    names.forEach(function (n) {
      var p = path.join(dir, n);
      var st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (st.isDirectory()) return;
      if (isTmp) {
        if (opts.clearTmp || now - st.mtime.getTime() > TMP_STALE_MS) { if (safeUnlink(p)) removed++; }
        return;
      }
      // library.json.<pid>.<ts>.tmp leftovers from interrupted atomic writes
      if (!keepSet[n]) { if (safeUnlink(p)) removed++; }
    });
  }
  sweepDir(MEDIA_DIR, keep, false);
  sweepDir(DERIVED_DIR, keepDerived, false);
  sweepDir(TMP_DIR, null, true);
  if (removed) log('sweepOrphanFiles(' + (opts.reason || 'manual') + ') removed', removed, 'file(s)');
  return removed;
}

// ---------------------------------------------------------------------------
// Network helpers
// ---------------------------------------------------------------------------
var lunaIp = null;

function localIPv4() {
  var ifaces;
  try { ifaces = os.networkInterfaces(); } catch (e) { ifaces = {}; }
  var preferred = ['wlan0', 'wlan1', 'eth0', 'en0', 'en1'];
  var found = [];
  Object.keys(ifaces).forEach(function (name) {
    (ifaces[name] || []).forEach(function (a) {
      var fam = a.family === 4 ? 'IPv4' : a.family;
      if (fam === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) found.push({ name: name, address: a.address });
    });
  });
  found.sort(function (a, b) {
    var ia = preferred.indexOf(a.name), ib = preferred.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  if (found.length) return found[0].address;
  return lunaIp || '127.0.0.1';
}

function refreshLunaIp() {
  if (!service) return;
  try {
    service.call('luna://com.webos.service.connectionmanager/getStatus', {}, function (m) {
      var p = (m && m.payload) || {};
      var ip = (p.wifi && p.wifi.ipAddress) || (p.wired && p.wired.ipAddress) || null;
      if (ip) lunaIp = ip;
    });
  } catch (e) { /* not available */ }
}

function portalUrl(withKey) {
  var base = 'http://' + localIPv4() + ':' + PORT + '/';
  return withKey ? base + '?k=' + CONFIG.key : base;
}

function fetchUrl(target, opts, cb, redirects) {
  opts = opts || {};
  redirects = redirects || 0;
  if (redirects > 6) return cb(new Error('Too many redirects'));
  var parsed;
  try { parsed = urlLib.parse(target); } catch (e) { return cb(e); }
  var lib = parsed.protocol === 'https:' ? https : parsed.protocol === 'http:' ? http : null;
  if (!lib) return cb(new Error('Unsupported protocol'));
  var done = false;
  function finish(err, res) { if (!done) { done = true; cb(err, res); } }
  var req = lib.get({
    hostname: parsed.hostname,
    port: parsed.port,
    path: parsed.path,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': opts.accept || '*/*'
    }
  }, function (res) {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      return fetchUrl(urlLib.resolve(target, res.headers.location), opts, finish, redirects + 1);
    }
    if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
    var chunks = [], total = 0, max = opts.maxBytes || MAX_FILE_BYTES;
    res.on('data', function (c) {
      total += c.length;
      if (total > max) { req.abort(); return finish(new Error('Response too large')); }
      chunks.push(c);
    });
    res.on('end', function () { finish(null, { body: Buffer.concat(chunks), url: target, headers: res.headers }); });
    res.on('error', finish);
  });
  req.setTimeout(opts.timeout || 25000, function () { req.abort(); finish(new Error('Timed out')); });
  req.on('error', finish);
}

// ---------------------------------------------------------------------------
// Google Photos shared-album importer
// ---------------------------------------------------------------------------
var importState = { running: false };

function isAlbumLink(link) {
  var p;
  try { p = urlLib.parse(String(link || '').trim()); } catch (e) { return false; }
  if (p.protocol !== 'https:' && p.protocol !== 'http:') return false;
  return p.hostname === 'photos.app.goo.gl' || p.hostname === 'photos.google.com' || p.hostname === 'goo.gl';
}

function extractAlbumImageUrls(html) {
  var re = /https:\/\/lh3\.googleusercontent\.com\/(?:pw\/)?[A-Za-z0-9_\-]{40,}/g;
  var seen = {}, out = [], m;
  while ((m = re.exec(html)) !== null) {
    if (!seen[m[0]]) { seen[m[0]] = true; out.push(m[0]); }
  }
  // The first hit is usually the album cover, which reappears later as an item.
  return out;
}

function importGoogleAlbum(link, cb) {
  if (!isAlbumLink(link)) return cb({ error: 'Paste a public photos.app.goo.gl or photos.google.com shared-album link', code: 400 });
  if (importState.running) return cb({ error: 'An import is already running', code: 409 });
  var room = MAX_PHOTOS - library.photos.length;
  if (room <= 0) return cb({ error: 'Photo limit reached (' + MAX_PHOTOS + ')', code: 409 });
  importState.running = true;
  broadcast('import', { stage: 'resolving', source: 'gphotos' });
  fetchUrl(String(link).trim(), { maxBytes: MAX_HTML_BYTES, accept: 'text/html' }, function (err, res) {
    if (err) { importState.running = false; broadcast('import', { stage: 'error', error: err.message }); return cb({ error: 'Could not open album: ' + err.message, code: 502 }); }
    var urls = extractAlbumImageUrls(res.body.toString('utf8')).slice(0, room);
    if (!urls.length) { importState.running = false; broadcast('import', { stage: 'error', error: 'No photos found' }); return cb({ error: 'No photos found — is the album shared publicly via link?', code: 404 }); }
    var imported = 0, failed = 0, i = 0;
    (function next() {
      if (i >= urls.length || library.photos.length >= MAX_PHOTOS) {
        importState.running = false;
        broadcast('import', { stage: 'done', imported: imported, failed: failed });
        return cb({ imported: imported, failed: failed, found: urls.length });
      }
      var n = ++i;
      broadcast('import', { stage: 'downloading', done: n - 1, total: urls.length });
      fetchUrl(urls[n - 1] + '=w1920-h1080', { maxBytes: MAX_FILE_BYTES, accept: 'image/*' }, function (e2, img) {
        if (e2) { failed++; return next(); }
        var r = addMediaFromBuffer(img.body, 'Google Photos ' + (library.photos.length + 1) + '.jpg', 'gphotos');
        if (r.photo) imported++; else failed++;
        next();
      });
    })();
  });
}

// ---------------------------------------------------------------------------
// USB scanner / importer
// ---------------------------------------------------------------------------
function usbVolumeRoots() {
  var roots = [];
  function children(dir) {
    try {
      return fs.readdirSync(dir).map(function (n) { return path.join(dir, n); }).filter(function (p) {
        try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
      });
    } catch (e) { return []; }
  }
  // webOS mounts drives at /tmp/usb/<sdX>/<sdX1>
  children('/tmp/usb').forEach(function (dev) {
    var parts = children(dev);
    if (parts.length) parts.forEach(function (p) { roots.push(p); }); else roots.push(dev);
  });
  children('/media/usb').forEach(function (p) { roots.push(p); });
  if (fs.existsSync('/media/internal')) roots.push('/media/internal');
  (process.env.LUMEN_USB_ROOTS || '').split(':').filter(Boolean).forEach(function (p) { roots.push(p); });
  return roots;
}

function scanUsb() {
  var entries = [];
  var volumes = usbVolumeRoots();
  function walk(dir, depth, volume) {
    if (entries.length >= MAX_USB_ENTRIES || depth > MAX_USB_DEPTH) return;
    var names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    names.sort();
    names.forEach(function (n) {
      if (entries.length >= MAX_USB_ENTRIES || n.charAt(0) === '.') return;
      var p = path.join(dir, n);
      var st;
      try { st = fs.statSync(p); } catch (e) { return; }
      if (st.isDirectory()) return walk(p, depth + 1, volume);
      var ext = extOf(n);
      var kind = PHOTO_EXT[ext] ? 'photo' : AUDIO_EXT[ext] ? 'audio' : null;
      if (!kind || st.size > MAX_FILE_BYTES) return;
      entries.push({ path: p, name: n, size: st.size, kind: kind, volume: path.basename(volume), folder: path.relative(volume, dir) || '/' });
    });
  }
  volumes.forEach(function (v) { walk(v, 0, v); });
  return { volumes: volumes.map(function (v) { return path.basename(v); }), entries: entries, truncated: entries.length >= MAX_USB_ENTRIES };
}

function isUnderUsbRoot(p) {
  var real;
  try { real = fs.realpathSync(p); } catch (e) { return false; }
  var roots = USB_ROOTS.concat((process.env.LUMEN_USB_ROOTS || '').split(':').filter(Boolean));
  return roots.some(function (r) {
    var rr;
    try { rr = fs.realpathSync(r); } catch (e) { return false; }
    return real === rr || real.indexOf(rr + path.sep) === 0;
  });
}

function importUsbFile(p) {
  if (!p || !isUnderUsbRoot(p)) return { error: 'File is not on a USB drive', code: 400 };
  var st;
  try { st = fs.statSync(p); } catch (e) { return { error: 'File not found', code: 404 }; }
  if (!st.isFile() || st.size > MAX_FILE_BYTES) return { error: 'File too large or not a file', code: 413 };
  return addMediaFromBuffer(fs.readFileSync(p), path.basename(p), 'usb');
}

// ---------------------------------------------------------------------------
// Binary multipart/form-data parser (zero dependency)
// ---------------------------------------------------------------------------
function parseMultipart(body, contentType) {
  var m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!m) return null;
  var boundary = m[1] || m[2];
  var delim = Buffer.from('--' + boundary);
  var sep = Buffer.from('\r\n--' + boundary);
  var parts = [];
  var pos = body.indexOf(delim);
  if (pos < 0) return parts;
  pos += delim.length;
  while (pos < body.length) {
    if (body[pos] === 0x2D && body[pos + 1] === 0x2D) break;            // closing "--"
    if (body[pos] === 0x0D && body[pos + 1] === 0x0A) pos += 2;
    var headerEnd = body.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0) break;
    var headerText = body.toString('utf8', pos, headerEnd);
    var dataStart = headerEnd + 4;
    var next = body.indexOf(sep, dataStart);
    if (next < 0) break;
    var part = { name: null, filename: null, contentType: null, data: body.slice(dataStart, next) };
    headerText.split('\r\n').forEach(function (line) {
      var idx = line.indexOf(':');
      if (idx < 0) return;
      var key = line.slice(0, idx).trim().toLowerCase();
      var val = line.slice(idx + 1).trim();
      if (key === 'content-disposition') {
        var nm = /\bname="([^"]*)"/i.exec(val);
        var fn = /\bfilename\*=UTF-8''([^;]+)/i.exec(val) || /\bfilename="([^"]*)"/i.exec(val);
        if (nm) part.name = nm[1];
        if (fn) { try { part.filename = decodeURIComponent(fn[1]); } catch (e) { part.filename = fn[1]; } }
      } else if (key === 'content-type') {
        part.contentType = val;
      }
    });
    parts.push(part);
    pos = next + sep.length;
  }
  return parts;
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------
var CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Lumen-Key, Range',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range'
};

function headers(extra) {
  var h = {};
  Object.keys(CORS).forEach(function (k) { h[k] = CORS[k]; });
  Object.keys(extra || {}).forEach(function (k) { h[k] = extra[k]; });
  return h;
}

function sendJson(res, status, obj) {
  var body = JSON.stringify(obj);
  res.writeHead(status, headers({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' }));
  res.end(body);
}

function sendResult(res, r) {
  if (r && r.error) return sendJson(res, r.code || 400, { ok: false, error: r.error });
  var out = { ok: true };
  Object.keys(r || {}).forEach(function (k) { out[k] = r[k]; });
  sendJson(res, 200, out);
}

function readBody(req, res, limit, cb) {
  var declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > limit) {
    sendJson(res, 413, { ok: false, error: 'Request too large' });
    req.resume();
    return;
  }
  var chunks = [], total = 0, aborted = false;
  req.on('data', function (c) {
    if (aborted) return;
    total += c.length;
    if (total > limit) {
      aborted = true;
      chunks = [];
      res.setHeader('Connection', 'close');
      sendJson(res, 413, { ok: false, error: 'Request too large' });
      setTimeout(function () { try { req.destroy(); } catch (e) { /* ignore */ } }, 50);
      return;
    }
    chunks.push(c);
  });
  req.on('end', function () { if (!aborted) cb(Buffer.concat(chunks)); });
  req.on('error', function () { aborted = true; });
}

function readJson(req, res, cb) {
  readBody(req, res, MAX_JSON_BYTES, function (buf) {
    var obj = {};
    if (buf.length) {
      try { obj = JSON.parse(buf.toString('utf8')); } catch (e) { return sendJson(res, 400, { ok: false, error: 'Invalid JSON' }); }
    }
    cb(obj || {});
  });
}

function isLoopback(req) {
  var a = (req.socket && req.socket.remoteAddress) || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function isAuthorized(req, query) {
  if (isLoopback(req)) return true;
  var key = req.headers['x-lumen-key'] || query.k || '';
  if (typeof key !== 'string' || key.length !== CONFIG.key.length) return false;
  return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(CONFIG.key));
}

function serveMedia(req, res, relPath) {
  if (!/^(derived\/)?[A-Za-z0-9._-]+$/.test(relPath) || relPath.indexOf('..') >= 0 || relPath === 'library.json') {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  var file = path.join(MEDIA_DIR, relPath);
  var st;
  try { st = fs.statSync(file); } catch (e) { return sendJson(res, 404, { ok: false, error: 'Not found' }); }
  if (!st.isFile()) return sendJson(res, 404, { ok: false, error: 'Not found' });
  var type = MIME[extOf(file)] || 'application/octet-stream';
  var base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable' };
  var range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    var start = range[1] ? parseInt(range[1], 10) : Math.max(0, st.size - parseInt(range[2], 10));
    var end = range[1] && range[2] ? Math.min(parseInt(range[2], 10), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) {
      res.writeHead(416, headers({ 'Content-Range': 'bytes */' + st.size }));
      return res.end();
    }
    base['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
    base['Content-Length'] = end - start + 1;
    res.writeHead(206, headers(base));
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start: start, end: end }).pipe(res);
  }
  base['Content-Length'] = st.size;
  res.writeHead(200, headers(base));
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// Server-Sent Events -------------------------------------------------------
var sseClients = [];

function broadcast(event, data) {
  var frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  sseClients.slice().forEach(function (res) {
    try { res.write(frame); } catch (e) { /* closed */ }
  });
}

setInterval(function () {
  sseClients.forEach(function (res) { try { res.write(': ping ' + Date.now() + '\n\n'); } catch (e) { /* ignore */ } });
}, 20000);

function openEvents(req, res) {
  res.writeHead(200, headers({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' }));
  res.write('retry: 3000\n\n');
  res.write('event: library\ndata: ' + JSON.stringify(publicLibrary()) + '\n\n');
  sseClients.push(res);
  req.on('close', function () {
    var i = sseClients.indexOf(res);
    if (i >= 0) sseClients.splice(i, 1);
  });
}

function statusPayload(includeKey) {
  return {
    ok: true,
    service: SERVICE_ID,
    version: VERSION,
    onTV: ON_TV,
    ip: localIPv4(),
    port: PORT,
    url: portalUrl(false),
    portalUrl: includeKey ? portalUrl(true) : undefined,
    key: includeKey ? CONFIG.key : undefined,
    photoCount: library.photos.length,
    maxPhotos: MAX_PHOTOS,
    trackCount: library.tracks.length,
    importing: importState.running,
    storage: { root: DATA_DIR, sandboxed: STORAGE.sandboxed, bytesUsed: dirSize(MEDIA_DIR) }
  };
}

// Router --------------------------------------------------------------------
function handle(req, res) {
  var parsed = urlLib.parse(req.url, true);
  var p = parsed.pathname || '/';
  var q = parsed.query || {};
  var m;

  if (req.method === 'OPTIONS') { res.writeHead(204, headers({ 'Access-Control-Max-Age': '600' })); return res.end(); }

  // Public: the portal shell (it holds no secrets; the key arrives via the QR link)
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    var html = mobileUI.render({ version: VERSION, maxPhotos: MAX_PHOTOS });
    res.writeHead(200, headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(html) }));
    return res.end(html);
  }
  if (p === '/favicon.ico') { res.writeHead(204, headers()); return res.end(); }

  if (!isAuthorized(req, q)) return sendJson(res, 401, { ok: false, error: 'Scan the QR code on your TV to connect' });

  if ((req.method === 'GET' || req.method === 'HEAD') && (m = /^\/media\/(.+)$/.exec(p))) return serveMedia(req, res, m[1]);
  if (req.method === 'GET' && p === '/events') return openEvents(req, res);
  if (req.method === 'GET' && p === '/api/status') return sendJson(res, 200, statusPayload(isLoopback(req)));
  if (req.method === 'GET' && p === '/api/library') return sendJson(res, 200, publicLibrary());

  if (req.method === 'POST' && p === '/api/upload') {
    return readBody(req, res, MAX_UPLOAD_BYTES, function (buf) {
      var parts = parseMultipart(buf, req.headers['content-type']);
      if (!parts) return sendJson(res, 400, { ok: false, error: 'Expected multipart/form-data' });
      var added = [], errors = [];
      parts.forEach(function (part) {
        if (!part.filename || !part.data.length) return;
        var r = addMediaFromBuffer(part.data, part.filename, 'wifi', { deferSave: true });
        if (r.error) errors.push({ name: part.filename, error: r.error }); else added.push(r.photo || r.track);
      });
      if (added.length) saveLibrary();
      if (!added.length && errors.length) return sendJson(res, 400, { ok: false, error: errors[0].error, errors: errors });
      sendJson(res, 200, { ok: true, added: added, errors: errors });
    });
  }

  if (req.method === 'POST' && p === '/api/photos/order') {
    return readJson(req, res, function (body) {
      sendResult(res, reorderPhotos(body.ids) ? {} : { error: 'ids must be an array', code: 400 });
    });
  }

  if ((m = /^\/api\/photos\/([a-f0-9]{12})(?:\/(favorite|rotate|delete|derived))?$/.exec(p))) {
    var photo = findPhoto(m[1]);
    if (!photo) return sendJson(res, 404, { ok: false, error: 'Photo not found' });
    var action = m[2] || (req.method === 'DELETE' ? 'delete' : null);
    if (action === 'delete' && (req.method === 'POST' || req.method === 'DELETE')) {
      deletePhoto(photo.id);
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'favorite' && req.method === 'POST') {
      return readJson(req, res, function (body) {
        photo.favorite = typeof body.favorite === 'boolean' ? body.favorite : !photo.favorite;
        saveLibrary();
        sendJson(res, 200, { ok: true, photo: photo });
      });
    }
    if (action === 'rotate' && req.method === 'POST') {
      return readJson(req, res, function (body) {
        var step = body.direction === 'ccw' ? 270 : 90;
        photo.rotation = ((photo.rotation || 0) + step) % 360;
        classify(photo);
        saveLibrary();
        sendJson(res, 200, { ok: true, photo: photo });
      });
    }
    if (action === 'derived' && req.method === 'POST') {
      var kind = q.kind === 'display' ? 'display' : q.kind === 'thumb' ? 'thumb' : null;
      if (!kind) return sendJson(res, 400, { ok: false, error: 'kind must be thumb or display' });
      return readBody(req, res, MAX_DERIVED_BYTES, function (buf) {
        if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return sendJson(res, 400, { ok: false, error: 'Expected JPEG body' });
        if (!findPhoto(photo.id)) return sendJson(res, 404, { ok: false, error: 'Photo was deleted' });
        var name = photo.id + '-' + kind + '-' + crypto.randomBytes(3).toString('hex') + '.jpg';
        var tmp = path.join(TMP_DIR, name + '.part');
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, path.join(DERIVED_DIR, name));
        if (photo[kind]) safeUnlink(path.join(DERIVED_DIR, photo[kind]));
        photo[kind] = name;
        if (typeof q.color === 'string' && /^#[0-9a-f]{6}$/i.test(q.color)) photo.color = q.color.toLowerCase();
        if (kind === 'thumb') photo.derivedUpright = true;
        saveLibrary();
        sendJson(res, 200, { ok: true, photo: photo });
      });
    }
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  if ((m = /^\/api\/tracks\/([a-f0-9]{12}|none)\/(activate|delete)$/.exec(p)) && req.method === 'POST') {
    if (m[2] === 'activate') {
      if (m[1] !== 'none' && !findTrackIn(library, m[1])) return sendJson(res, 404, { ok: false, error: 'Track not found' });
      library.activeTrackId = m[1] === 'none' ? null : m[1];
      saveLibrary();
      return sendJson(res, 200, { ok: true });
    }
    return sendResult(res, deleteTrack(m[1]) ? {} : { error: 'Track not found', code: 404 });
  }

  if (req.method === 'GET' && p === '/api/usb/scan') return sendJson(res, 200, (function () { var r = scanUsb(); r.ok = true; return r; })());
  if (req.method === 'POST' && p === '/api/usb/import') {
    return readJson(req, res, function (body) {
      var paths = Array.isArray(body.paths) ? body.paths : [body.path];
      var added = [], errors = [];
      paths.forEach(function (fp) {
        var r = importUsbFile(fp);
        if (r.error) errors.push({ path: fp, error: r.error }); else added.push(r.photo || r.track);
      });
      if (!added.length && errors.length) return sendJson(res, errors[0].error.indexOf('limit') >= 0 ? 409 : 400, { ok: false, error: errors[0].error, errors: errors });
      sendJson(res, 200, { ok: true, added: added, errors: errors });
    });
  }

  if (req.method === 'POST' && p === '/api/gphotos/import') {
    return readJson(req, res, function (body) {
      importGoogleAlbum(body.url, function (r) { sendResult(res, r); });
    });
  }

  if (req.method === 'POST' && p === '/api/purge') {
    var removed = purgeAll();
    return sendJson(res, 200, { ok: true, removed: removed });
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
}

var server = http.createServer(function (req, res) {
  try {
    handle(req, res);
  } catch (e) {
    log('request error', e && e.stack ? e.stack : e);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Internal error' });
    else try { res.end(); } catch (e2) { /* ignore */ }
  }
});
server.keepAliveTimeout = 5000;
var listenAttempts = 0;
server.on('error', function (e) {
  log('HTTP server error', e.code || e.message);
  if (e.code === 'EADDRINUSE' && listenAttempts < 5) {
    listenAttempts++;
    setTimeout(function () { server.listen(PORT, '0.0.0.0'); }, 2000);
  } else if (e.code === 'EADDRINUSE') {
    log('port ' + PORT + ' still in use; exiting');
    process.exit(1);
  }
});
server.listen(PORT, '0.0.0.0', function () { log('listening on', portalUrl(false)); });

// ---------------------------------------------------------------------------
// Luna bus methods (TV only)
// ---------------------------------------------------------------------------
var keepAliveActivity = null;
var subscribers = {};

function ensureKeepAlive() {
  if (keepAliveActivity || !service || !service.activityManager) return;
  try {
    service.activityManager.create('lumenframeKeepAlive', function (activity) { keepAliveActivity = activity; });
  } catch (e) { log('keepAlive unavailable', e.message); }
}

function releaseKeepAlive() {
  if (!keepAliveActivity || !service) return;
  try { service.activityManager.complete(keepAliveActivity, function () {}); } catch (e) { /* ignore */ }
  keepAliveActivity = null;
}

if (service) {
  refreshLunaIp();
  setInterval(refreshLunaIp, 60000);

  var hb = service.register('heartbeat');
  hb.on('request', function (message) {
    message.respond({ returnValue: true, subscribed: !!message.isSubscription, status: statusPayload(true) });
    if (message.isSubscription) {
      subscribers[message.uniqueToken] = message;
      ensureKeepAlive();
    }
  });
  hb.on('cancel', function (message) {
    delete subscribers[message.uniqueToken];
    if (!Object.keys(subscribers).length) releaseKeepAlive();
  });

  service.register('status', function (message) {
    var s = statusPayload(true); s.returnValue = true; message.respond(s);
  });
  service.register('scanUsb', function (message) {
    var r = scanUsb(); r.returnValue = true; message.respond(r);
  });
  service.register('importUsbFile', function (message) {
    var r = importUsbFile((message.payload || {}).path);
    message.respond(r.error ? { returnValue: false, errorText: r.error } : { returnValue: true, item: r.photo || r.track });
  });
  service.register('importGoogleAlbum', function (message) {
    importGoogleAlbum((message.payload || {}).url, function (r) {
      message.respond(r.error ? { returnValue: false, errorText: r.error } : { returnValue: true, imported: r.imported, failed: r.failed });
    });
  });
  service.register('purge', function (message) {
    message.respond({ returnValue: true, removed: purgeAll() });
  });
}

// ---------------------------------------------------------------------------
// Startup sweep + graceful shutdown
// ---------------------------------------------------------------------------
sweepOrphanFiles({ reason: 'startup', clearTmp: true });

var shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('shutdown on', signal);
  try { sweepOrphanFiles({ reason: 'shutdown', clearTmp: true }); } catch (e) { /* ignore */ }
  sseClients.forEach(function (res) { try { res.end(); } catch (e) { /* ignore */ } });
  server.close(function () { process.exit(0); });
  setTimeout(function () { process.exit(0); }, 1500);
}
process.on('SIGTERM', function () { shutdown('SIGTERM'); });
process.on('SIGINT', function () { shutdown('SIGINT'); });
process.on('uncaughtException', function (e) { log('uncaught', e && e.stack ? e.stack : e); });

module.exports = {
  probeImage: probeImage,
  parseMultipart: parseMultipart,
  extractAlbumImageUrls: extractAlbumImageUrls,
  sweepOrphanFiles: sweepOrphanFiles
};
