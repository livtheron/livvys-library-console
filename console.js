/* Livvy's Library Console
   Edits content/site.json (and uploads images) in the livvys-library GitHub repository.
   Edits are kept on this device until you press "Publish", which makes one commit to the website. */
(function () {
  'use strict';

  var LL = window.LivvysLibrary;
  var CONFIG = {
    owner: 'livtheron',
    repo: 'livvys-library',
    branch: 'main',
    api: 'https://api.github.com',
    site: '../livvys-library/',          // the website, on the same domain as this console
    contentPath: 'content/site.json'
  };
  // For testing on this computer only: ?api=<url> points the console at a stand-in for GitHub.
  var isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var qs = new URLSearchParams(location.search);
  if (isLocal && qs.get('api')) sessionStorage.setItem('llc-api', qs.get('api'));
  if (isLocal && sessionStorage.getItem('llc-api')) CONFIG.api = sessionStorage.getItem('llc-api');
  var REPO = '/repos/' + CONFIG.owner + '/' + CONFIG.repo;

  var SECTIONS = [
    { id: 'favourites', name: 'Favourites' },
    { id: 'adaptations', name: 'Adaptation Time' },
    { id: 'political', name: 'Reading is political' }
  ];
  var COLOR_NAMES = Object.keys(LL.COLORS);
  var LABELS = ['Essay', 'Review', 'Romance', 'Literary', 'Historical', 'Book vs film', 'Fantasy', 'Sci-fi', 'Thriller', 'Non-fiction', 'Classic'];
  var RATINGS = [0, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

  // ------------------------------------------------------------------ helpers
  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }
  function el(html) { var t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function debounce(fn, ms) { var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function slugify(s) {
    return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'post';
  }
  function stamp() { return Date.now().toString(36); }
  var toastTimer;
  function toast(msg, kind) {
    var t = $('#toast');
    t.textContent = msg; t.className = kind || ''; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, kind === 'bad' ? 7000 : 3500);
  }

  // ------------------------------------------------------------------ dialogs
  function dialog(html, buttons) {
    return new Promise(function (resolve) {
      var d = el('<dialog>' + html + '<div class="dlg-actions"></div></dialog>');
      var row = $('.dlg-actions', d);
      (buttons || [{ label: 'OK', value: true, cls: 'primary' }]).forEach(function (b) {
        var btn = el('<button class="b ' + (b.cls || '') + '">' + esc(b.label) + '</button>');
        btn.onclick = function () { d.close(); d.remove(); resolve(b.value); };
        row.appendChild(btn);
      });
      d.addEventListener('cancel', function () { d.remove(); resolve(null); });
      document.body.appendChild(d);
      d.showModal();
    });
  }
  function confirmBox(title, body, yes, danger) {
    return dialog('<h2>' + esc(title) + '</h2>' + body, [
      { label: 'Cancel', value: false },
      { label: yes, value: true, cls: danger ? 'danger' : 'primary' }
    ]);
  }

  // ------------------------------------------------------------------ device storage
  // Photos you've added but not published yet are kept in IndexedDB so a refresh doesn't lose them.
  var idb = (function () {
    var dbp;
    function db() {
      if (!dbp) dbp = new Promise(function (res, rej) {
        var r = indexedDB.open('llc', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('images'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
      return dbp;
    }
    function run(mode, fn) {
      return db().then(function (d) {
        return new Promise(function (res, rej) {
          var t = d.transaction('images', mode); var s = t.objectStore('images'); var out = fn(s);
          t.oncomplete = function () { res(out && out.result); };
          t.onerror = function () { rej(t.error); };
        });
      });
    }
    return {
      set: function (k, v) { return run('readwrite', function (s) { return s.put(v, k); }); },
      clear: function () { return run('readwrite', function (s) { return s.clear(); }); },
      all: function () {
        return db().then(function (d) {
          return new Promise(function (res, rej) {
            var out = {}; var c = d.transaction('images').objectStore('images').openCursor();
            c.onsuccess = function () { var cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else res(out); };
            c.onerror = function () { rej(c.error); };
          });
        });
      }
    };
  })();

  // ------------------------------------------------------------------ state
  var S = {
    token: localStorage.getItem('llc-token') || sessionStorage.getItem('llc-token') || '',
    login: '',
    remote: null, remoteJSON: '', remoteSha: '',
    draft: null,
    pending: {},     // path -> {base64, type}   photos not yet published
    shown: {},       // path -> data URL          photos published this session (Pages may still be building)
    view: { kind: 'home' },
    filter: 'all'
  };

  function saveDraft() {
    try {
      localStorage.setItem('llc-draft', JSON.stringify({ base: S.remoteJSON, draft: S.draft }));
    } catch (e) { toast('Could not save on this device: ' + e.message, 'bad'); }
  }
  var saveSoon = debounce(function () { saveDraft(); renderStatus(); renderSide(); }, 350);
  function changed() { saveSoon(); }

  // ------------------------------------------------------------------ GitHub
  function gh(path, opts) {
    opts = opts || {};
    var headers = { Authorization: 'Bearer ' + S.token, Accept: opts.accept || 'application/vnd.github+json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(CONFIG.api + path, {
      method: opts.method || 'GET', cache: 'no-store', headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (t) {
          var msg = ''; try { msg = JSON.parse(t).message; } catch (e) { msg = t; }
          var err = new Error(friendlyError(res.status, msg)); err.status = res.status; throw err;
        });
      }
      if (opts.raw) return res.text();
      return res.status === 204 ? null : res.json();
    }, function () {
      throw new Error("Couldn't reach GitHub. Check your internet connection and try again.");
    });
  }
  function friendlyError(status, msg) {
    if (status === 401) return "GitHub didn't accept that key. It may have expired, or wasn't copied in full.";
    if (status === 403 && /personal access token|not accessible/i.test(msg)) return "Your key isn't allowed to change the website. On GitHub, edit the key and set “Contents” to “Read and write”.";
    if (status === 403 && /rate limit/i.test(msg)) return 'GitHub is asking us to slow down. Wait a minute and try again.';
    if (status === 404) return "GitHub couldn't find the livvys-library repository with this key. Make sure you picked it under “Repository access”.";
    if (status === 409 || status === 422) return 'The website changed while publishing. Press Publish again.';
    return 'GitHub said: ' + (msg || ('error ' + status));
  }
  function getHead() { return gh(REPO + '/git/ref/heads/' + CONFIG.branch).then(function (r) { return r.object.sha; }); }
  function getContent(sha) {
    return gh(REPO + '/contents/' + CONFIG.contentPath + '?ref=' + sha, { accept: 'application/vnd.github.raw+json', raw: true })
      .then(function (t) { return JSON.parse(t); });
  }

  // ------------------------------------------------------------------ images
  function dataUrlOf(p) { return 'data:' + p.type + ';base64,' + p.base64; }
  function displayUrl(path) {
    if (!path) return '';
    if (/^(https?:|data:|blob:)/.test(path)) return path;
    if (S.pending[path]) return dataUrlOf(S.pending[path]);
    if (S.shown[path]) return S.shown[path];
    return CONFIG.site + path;
  }
  function rawUrl(path) {
    return 'https://raw.githubusercontent.com/' + CONFIG.owner + '/' + CONFIG.repo + '/' + (S.remoteSha || CONFIG.branch) + '/' + path;
  }
  // If the website hasn't finished building yet, fall back to the copy in the repository.
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.fellBack) return;
    var path = img.getAttribute('data-path') || img.getAttribute('data-src');
    if (path && !/^(https?:|data:)/.test(path)) { img.dataset.fellBack = '1'; img.src = rawUrl(path); }
  }, true);

  function loadImg(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file); var img = new Image();
      img.onload = function () { res(img); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('decode')); };
      img.src = url;
    });
  }
  function toBlob(canvas, type, q) { return new Promise(function (res) { canvas.toBlob(res, type, q); }); }
  function readB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(blob);
    });
  }
  // Shrinks photos to a web-friendly size before they're stored.
  function processImage(file, maxSize) {
    maxSize = maxSize || 1600;
    if (!/^image\//.test(file.type) && !/\.(heic|heif)$/i.test(file.name)) return Promise.reject(new Error("That file isn't a picture."));
    if (file.type === 'image/gif' && file.size < 4e6) {
      return readB64(file).then(function (b) { return { base64: b, type: 'image/gif', ext: 'gif' }; });
    }
    return loadImg(file).catch(function () {
      throw new Error("This browser can't open that kind of photo. Try a JPEG or PNG. (On iPhone: Settings › Camera › Formats › Most Compatible.)");
    }).then(function (img) {
      var w = img.naturalWidth, h = img.naturalHeight;
      var scale = Math.min(1, maxSize / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      var ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      var alpha = false;
      if (/png|webp|gif/.test(file.type)) {
        var px = ctx.getImageData(0, 0, c.width, c.height).data;
        for (var i = 3; i < px.length; i += 16) { if (px[i] < 250) { alpha = true; break; } }
      }
      return toBlob(c, 'image/webp', 0.85).then(function (blob) {
        if (blob && blob.type === 'image/webp') return blob;
        return toBlob(c, alpha ? 'image/png' : 'image/jpeg', 0.86);
      }).then(function (blob) {
        if (scale === 1 && /^image\/(jpeg|png|webp)$/.test(file.type) && file.size <= blob.size) blob = file;
        var ext = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' }[blob.type] || 'jpg';
        return readB64(blob).then(function (b) { return { base64: b, type: blob.type, ext: ext }; });
      });
    });
  }
  function addImage(file, folder, name, maxSize) {
    return processImage(file, maxSize).then(function (img) {
      var path = 'assets/' + folder + '/' + slugify(name) + '-' + stamp() + '.' + img.ext;
      S.pending[path] = { base64: img.base64, type: img.type };
      return idb.set(path, S.pending[path]).catch(function () { /* still works for this visit */ }).then(function () { return path; });
    });
  }
  function pickFile(cb) {
    var input = el('<input type="file" accept="image/*,.heic,.heif" hidden>');
    input.onchange = function () { if (input.files[0]) cb(input.files[0]); input.remove(); };
    document.body.appendChild(input); input.click();
  }

  // ------------------------------------------------------------------ cleaning HTML (paste + save)
  var ALLOWED = { P: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, FIGURE: 1, FIGCAPTION: 1, IMG: 1, ASIDE: 1, SPAN: 1, A: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, BR: 1, HR: 1, UL: 1, OL: 1, LI: 1, SUP: 1, SUB: 1 };
  var DROP = { SCRIPT: 1, STYLE: 1, META: 1, LINK: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, TITLE: 1, HEAD: 1, NOSCRIPT: 1, SVG: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1, FORM: 1, INPUT: 1, BUTTON: 1, SELECT: 1, TEXTAREA: 1 };
  var CLASSES = { P: ['lead', 'ref'], BLOCKQUOTE: ['boxed', 'verse'], FIGURE: ['pullquote', 'hand', 'photo', 'left', 'right'], ASIDE: ['note'], SPAN: ['hand'] };
  var BLOCK = { P: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, FIGURE: 1, ASIDE: 1, UL: 1, OL: 1, HR: 1, DIV: 1, TABLE: 1, SECTION: 1, ARTICLE: 1, H1: 1, H4: 1, H5: 1, H6: 1, LI: 1 };
  var VOID = { BR: 1, HR: 1, IMG: 1 };

  function textEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, ' '); }
  function cleanNode(n) {
    if (n.nodeType === 3) return textEsc(n.nodeValue);
    if (n.nodeType !== 1) return '';
    var tag = n.tagName.toUpperCase();
    if (DROP[tag]) return '';
    var inner = Array.prototype.map.call(n.childNodes, cleanNode).join('');
    if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
      var hasBlock = Array.prototype.some.call(n.children, function (c) { return BLOCK[c.tagName.toUpperCase()]; });
      if (hasBlock) return inner;
      tag = 'P';
    }
    if (tag === 'H1') tag = 'H2';
    if (tag === 'H4' || tag === 'H5' || tag === 'H6') tag = 'H3';
    // Google Docs / Word put bold and italic in styles.
    var st = n.getAttribute && n.getAttribute('style') || '';
    if ((tag === 'SPAN' && !/\bhand\b/.test(n.className || '')) || tag === 'B' || tag === 'FONT') {
      var bold = /font-weight\s*:\s*(bold|[6-9]00)/i.test(st) || (tag === 'B' && !/font-weight\s*:\s*(normal|[1-4]00)/i.test(st));
      var ital = /font-style\s*:\s*italic/i.test(st);
      var out = inner;
      if (ital) out = '<em>' + out + '</em>';
      if (bold) out = '<strong>' + out + '</strong>';
      return out;
    }
    if (!ALLOWED[tag]) return inner;
    var t = tag.toLowerCase();
    var attrs = '';
    var cls = CLASSES[tag] ? (n.className || '').split(/\s+/).filter(function (c) { return CLASSES[tag].indexOf(c) >= 0; }).join(' ') : '';
    if (cls) attrs += ' class="' + cls + '"';
    if (tag === 'SPAN' && !cls) return inner;
    if (tag === 'FIGURE') {
      var col = n.getAttribute('data-color');
      if (col && COLOR_NAMES.indexOf(col) >= 0) attrs += ' data-color="' + col + '"';
    }
    if (tag === 'A') {
      var href = (n.getAttribute('href') || '').trim();
      if (!/^(https?:|mailto:|#)/i.test(href)) return inner;
      attrs += ' href="' + esc(href) + '"';
    }
    if (tag === 'IMG') {
      var src = n.getAttribute('data-src') || n.getAttribute('src') || '';
      if (!/^(assets\/|https:)/.test(src)) return '';
      return '<img src="' + esc(src) + '" alt="' + esc(n.getAttribute('alt') || '') + '">';
    }
    if (VOID[tag]) return '<' + t + attrs + '>';
    if ((tag === 'P' || tag === 'H2' || tag === 'H3' || tag === 'LI') && !inner.replace(/<br>/g, '').trim()) return '';
    return '<' + t + attrs + '>' + inner + '</' + t + '>';
  }
  // Wraps stray text at the top level in paragraphs.
  function normalizeTop(html) {
    var t = document.createElement('template'); t.innerHTML = html;
    var out = [], buf = '';
    function flush() { if (buf.replace(/<br>/g, '').trim()) out.push('<p>' + buf.trim() + '</p>'); buf = ''; }
    Array.prototype.forEach.call(t.content.childNodes, function (n) {
      if (n.nodeType === 1 && BLOCK[n.tagName.toUpperCase()]) { flush(); out.push(n.outerHTML); }
      else if (n.nodeType === 1) buf += n.outerHTML;
      else if (n.nodeType === 3) buf += textEsc(n.nodeValue);
    });
    flush();
    return out.join('\n');
  }
  function cleanHTML(html) {
    var t = document.createElement('template'); t.innerHTML = html;
    return normalizeTop(Array.prototype.map.call(t.content.childNodes, cleanNode).join(''));
  }

  // ------------------------------------------------------------------ changes
  function byId(list) { var o = {}; (list || []).forEach(function (p) { o[p.id] = p; }); return o; }
  function postState(id) {
    var r = byId(S.remote.posts)[id], d = byId(S.draft.posts)[id];
    if (!r) return 'new';
    if (JSON.stringify(r) !== JSON.stringify(d)) return 'changed';
    return '';
  }
  function changeList() {
    var out = [], r = byId(S.remote.posts);
    S.draft.posts.forEach(function (p) {
      var st = postState(p.id);
      if (st === 'new') out.push('New post: “' + (p.title || 'Untitled') + '”' + (p.status === 'draft' ? ' (saved as a draft)' : ''));
      else if (st === 'changed') out.push('Edited: “' + (p.title || 'Untitled') + '”');
    });
    var d = byId(S.draft.posts);
    S.remote.posts.forEach(function (p) { if (!d[p.id]) out.push('Deleted: “' + p.title + '”'); });
    if (JSON.stringify(S.remote.sections) !== JSON.stringify(S.draft.sections)) out.push('Section introductions');
    if (JSON.stringify(S.remote.shelf) !== JSON.stringify(S.draft.shelf)) out.push('Favourites shelf');
    var n = usedPending().length;
    if (n) out.push(n + ' new photo' + (n > 1 ? 's' : ''));
    return out;
  }
  function usedPending() {
    var json = JSON.stringify(S.draft);
    return Object.keys(S.pending).filter(function (p) { return json.indexOf(p) >= 0; });
  }

  // ------------------------------------------------------------------ connect screen
  function renderConnect(error) {
    var tokenUrl = 'https://github.com/settings/personal-access-tokens/new?name=' + encodeURIComponent("Livvy's Library Console") +
      '&description=' + encodeURIComponent('Lets the console publish posts to livvys-library') +
      '&target_name=' + CONFIG.owner + '&expires_in=366&contents=write';
    $('#console').innerHTML =
      '<div class="connect"><div class="connect-card">' +
      '<h1>Livvy’s Library Console</h1><div class="sub">write, tweak and publish your posts ♡</div>' +
      '<p style="font:400 16px/1.55 var(--font-serif);margin:0 0 14px">To publish to your website, the console needs a key from GitHub. You only do this once on each computer or phone.</p>' +
      '<ol>' +
      '<li><a href="' + esc(tokenUrl) + '" target="_blank" rel="noreferrer">Open GitHub’s “new key” page</a> (sign in as <b>' + CONFIG.owner + '</b> if asked).</li>' +
      '<li>Name it <code>Livvy’s Library Console</code> and pick the longest <b>Expiration</b>.</li>' +
      '<li>Under <b>Repository access</b>, choose <b>Only select repositories</b> and pick <code>' + CONFIG.repo + '</code>.</li>' +
      '<li>Under <b>Permissions</b>, add <b>Contents</b> and set it to <b>Read and write</b>.</li>' +
      '<li>Click <b>Generate token</b>, copy it, and paste it below.</li>' +
      '</ol>' +
      '<form id="connect-form"><div class="connect-row"><input class="in" id="token" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your GitHub key (starts with github_pat_)" required>' +
      '<button class="b primary" type="submit">Open the console</button></div>' +
      '<label class="remember"><input type="checkbox" id="remember" checked> Remember me on this device</label></form>' +
      (error ? '<div class="err">' + esc(error) + '</div>' : '') +
      '</div></div>';
    $('#connect-form').onsubmit = function (e) {
      e.preventDefault();
      var token = $('#token').value.trim();
      var btn = $('#connect-form button'); btn.disabled = true; btn.textContent = 'Checking…';
      S.token = token;
      start(true, $('#remember').checked).catch(function (err) { S.token = ''; renderConnect(err.message); });
    };
  }

  // ------------------------------------------------------------------ start up
  function start(fromForm, remember) {
    return gh(REPO).then(function () {
      if (fromForm) {
        if (remember) localStorage.setItem('llc-token', S.token);
        else sessionStorage.setItem('llc-token', S.token);
      }
      return getHead();
    }).then(function (sha) {
      S.remoteSha = sha;
      return getContent(sha);
    }).then(function (data) {
      S.remote = data; S.remoteJSON = JSON.stringify(data);
      return idb.all().catch(function () { return {}; });
    }).then(function (imgs) {
      S.pending = imgs || {};
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem('llc-draft') || 'null'); } catch (e) { /* ignore */ }
      if (saved && saved.draft && saved.base) {
        var hadChanges = JSON.stringify(saved.draft) !== saved.base;
        if (!hadChanges) S.draft = clone(S.remote);
        else {
          S.draft = saved.draft;
          if (saved.base !== S.remoteJSON) setTimeout(function () { toast('Heads up: the website changed since your unpublished edits. Publishing will replace it with your version.', 'bad'); }, 600);
        }
      } else S.draft = clone(S.remote);
      saveDraft();
      renderApp();
    });
  }

  // ------------------------------------------------------------------ app shell
  function renderApp() {
    $('#console').innerHTML =
      '<header class="topbar">' +
      '<a class="title" href="#" id="home-link">Livvy’s Library <small>console</small></a>' +
      '<span class="status-pill" id="status"></span>' +
      '<button class="b small" id="preview-btn" title="See your unpublished changes on the website (only you can see this)">Preview site</button>' +
      '<a class="b small" href="' + CONFIG.site + '" target="_blank" rel="noreferrer">Open website ↗</a>' +
      '<button class="b primary" id="publish-btn">Publish to website</button>' +
      '<button class="b small ghost" id="menu-btn" style="color:#fff" title="More">•••</button>' +
      '</header>' +
      '<div class="layout"><aside class="side" id="side"></aside><main class="main" id="main"></main></div>';
    $('#home-link').onclick = function (e) { e.preventDefault(); go({ kind: 'home' }); };
    $('#preview-btn').onclick = function () { preview(S.view.kind === 'post' ? '#/post/' + S.view.id : S.view.kind === 'shelf' ? '#/favourites' : ''); };
    $('#publish-btn').onclick = publish;
    $('#menu-btn').onclick = moreMenu;
    renderStatus(); renderSide(); renderMain();
  }

  function renderStatus() {
    var n = changeList().length;
    var pill = $('#status'); if (!pill) return;
    pill.textContent = n ? n + ' unpublished change' + (n > 1 ? 's' : '') : 'Everything’s published ✓';
    pill.className = 'status-pill ' + (n ? 'dirty' : 'ok');
    $('#publish-btn').disabled = !n;
  }

  function go(view) { S.view = view; renderSide(); renderMain(); window.scrollTo(0, 0); }

  function moreMenu() {
    dialog('<h2>More</h2><p>Signed in to GitHub for <b>' + esc(CONFIG.owner + '/' + CONFIG.repo) + '</b>.</p>', [
      { label: 'Discard unpublished changes', value: 'discard', cls: 'danger' },
      { label: 'Disconnect this device', value: 'logout' },
      { label: 'Close', value: null, cls: 'primary' }
    ]).then(function (v) {
      if (v === 'discard') {
        confirmBox('Discard your changes?', '<p>This throws away every change you haven’t published yet and puts the console back to match the website. You can’t undo this.</p>', 'Discard changes', true).then(function (ok) {
          if (!ok) return;
          S.draft = clone(S.remote); S.pending = {}; idb.clear(); saveDraft();
          go({ kind: 'home' }); renderStatus(); toast('Changes discarded');
        });
      } else if (v === 'logout') {
        localStorage.removeItem('llc-token'); sessionStorage.removeItem('llc-token'); S.token = '';
        renderConnect();
      }
    });
  }

  // ------------------------------------------------------------------ sidebar
  var FILTERS = [
    ['all', 'All'], ['favourites', 'Favourites'], ['adaptations', 'Adaptation Time'], ['political', 'Reading is political'],
    ['none', 'No section'], ['draft', 'Drafts'], ['noimg', 'Needs a cover']
  ];
  function filtered() {
    var f = S.filter;
    return S.draft.posts.filter(function (p) {
      if (f === 'all') return true;
      if (f === 'draft') return p.status === 'draft';
      if (f === 'noimg') return !p.cover;
      if (f === 'none') return !(p.sections || []).length;
      return (p.sections || []).indexOf(f) >= 0;
    }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  }
  function thumbHTML(p) {
    if (p.cover) return '<img class="thumb" src="' + esc(displayUrl(p.cover)) + '" data-path="' + esc(p.cover) + '" alt="">';
    var c = LL.COLORS[p.color] || LL.COLORS.bubblegum;
    return '<div class="thumb" style="background:' + c[0] + ';color:' + c[1] + '">' + esc((p.book || p.title || '').slice(0, 22)) + '</div>';
  }
  function renderSide() {
    var side = $('#side'); if (!side) return;
    var list = filtered();
    side.innerHTML =
      '<button class="b primary" id="new-post">＋ New post</button>' +
      '<div class="side-nav">' +
      '<button data-go="home" class="' + (S.view.kind === 'home' ? 'on' : '') + '">🏠 Overview</button>' +
      '<button data-go="sections" class="' + (S.view.kind === 'sections' ? 'on' : '') + '">✏️ Section introductions</button>' +
      '<button data-go="shelf" class="' + (S.view.kind === 'shelf' ? 'on' : '') + '">📚 Favourites shelf</button>' +
      '</div>' +
      '<h2>Posts</h2>' +
      '<div class="filters">' + FILTERS.map(function (f) { return '<button data-filter="' + f[0] + '" class="' + (S.filter === f[0] ? 'on' : '') + '">' + f[1] + '</button>'; }).join('') + '</div>' +
      '<div class="post-list">' + (list.length ? list.map(function (p) {
        var st = postState(p.id);
        return '<button class="post-item' + (S.view.kind === 'post' && S.view.id === p.id ? ' on' : '') + '" data-post="' + esc(p.id) + '">' + thumbHTML(p) +
          '<div><div class="pt">' + esc(p.title || 'Untitled post') + '</div><div class="pm">' +
          (p.date ? '<span>' + esc(LL.formatDate(p.date)) + '</span>' : '') +
          (p.status === 'draft' ? '<span class="badge draft">Draft</span>' : '') +
          (st === 'new' ? '<span class="badge new">New</span>' : st === 'changed' ? '<span class="badge changed">Edited</span>' : '') +
          (!p.cover ? '<span class="badge noimg">No cover</span>' : '') +
          '</div></div></button>';
      }).join('') : '<div class="side-empty">no posts here yet</div>') + '</div>';
    $('#new-post', side).onclick = newPost;
    $$('[data-go]', side).forEach(function (b) { b.onclick = function () { go({ kind: b.getAttribute('data-go') }); }; });
    $$('[data-filter]', side).forEach(function (b) { b.onclick = function () { S.filter = b.getAttribute('data-filter'); renderSide(); }; });
    $$('[data-post]', side).forEach(function (b) { b.onclick = function () { go({ kind: 'post', id: b.getAttribute('data-post') }); }; });
  }

  // ------------------------------------------------------------------ main views
  function renderMain() {
    var main = $('#main'); if (!main) return;
    var v = S.view;
    if (v.kind === 'post') {
      var post = byId(S.draft.posts)[v.id];
      if (post) return renderPost(main, post);
      S.view = { kind: 'home' };
    }
    if (S.view.kind === 'sections') return renderSections(main);
    if (S.view.kind === 'shelf') return renderShelf(main);
    renderHome(main);
  }

  function renderHome(main) {
    var posts = S.draft.posts;
    var live = posts.filter(function (p) { return p.status !== 'draft'; }).length;
    var noCover = posts.filter(function (p) { return !p.cover; });
    var changes = changeList();
    main.innerHTML = '<div class="panel">' +
      '<div class="panel-head"><h1>Hello, Livvy ♡</h1></div>' +
      '<div class="box"><h3>Your library</h3><p style="margin:0;font:400 18px/1.6 var(--font-serif)">' +
      live + ' post' + (live === 1 ? '' : 's') + ' on the website' + (posts.length - live ? ', ' + (posts.length - live) + ' draft' + (posts.length - live === 1 ? '' : 's') : '') + '. ' +
      (noCover.length ? noCover.length + ' without a cover image: ' + noCover.map(function (p) { return '<button class="linkish" data-post="' + esc(p.id) + '">' + esc(p.book || p.title) + '</button>'; }).join(', ') + '.' : 'Every post has a cover image.') +
      '</p></div>' +
      '<div class="box"><h3>Waiting to publish</h3>' + (changes.length
        ? '<ul style="margin:0 0 14px;padding-left:20px;font:400 16px/1.6 var(--font-serif)">' + changes.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul><button class="b primary" id="home-publish">Publish to website</button>'
        : '<p style="margin:0;font:400 16px/1.6 var(--font-serif)">Nothing. The website is up to date.</p>') + '</div>' +
      '<div class="box"><h3>How it works</h3><ol style="margin:0;padding-left:20px;font:400 16px/1.65 var(--font-serif)">' +
      '<li>Pick a post on the left, or press <b>New post</b>.</li>' +
      '<li>Your edits save on this device as you type. Nobody else sees them yet.</li>' +
      '<li>Press <b>Preview site</b> to see how it will look.</li>' +
      '<li>Press <b>Publish to website</b>. It goes live about a minute later.</li></ol></div>' +
      '</div>';
    $$('[data-post]', main).forEach(function (b) { b.onclick = function () { go({ kind: 'post', id: b.getAttribute('data-post') }); }; });
    var hp = $('#home-publish', main); if (hp) hp.onclick = publish;
  }

  // ---------- post editor
  function uniqueId(base, except) {
    var ids = byId(S.draft.posts), id = base, n = 2;
    while (ids[id] && ids[id] !== except) id = base + '-' + n++;
    return id;
  }
  function newPost() {
    var post = {
      id: uniqueId('new-post'), status: 'draft', title: '', book: '', author: '', date: today(), rating: 0,
      label: 'Review', color: COLOR_NAMES[Math.floor(Math.random() * COLOR_NAMES.length)], sections: [],
      summary: '', cover: '', spine: '', goodreads: '', body: ''
    };
    S.draft.posts.push(post);
    changed(); S.filter = 'all';
    go({ kind: 'post', id: post.id });
    setTimeout(function () { var t = $('#f-title'); if (t) t.focus(); }, 50);
  }

  function renderPost(main, post) {
    var isNew = !byId(S.remote.posts)[post.id];
    main.innerHTML = '<div class="panel">' +
      '<div class="panel-head"><h1>' + (isNew ? 'New post' : 'Edit post') + '</h1>' +
      '<button class="b small" id="p-preview">Preview</button>' +
      '<button class="b small danger" id="p-delete">Delete post</button></div>' +

      '<div class="box"><div class="stack">' +
      '<input class="in title-input" id="f-title" placeholder="Post title" value="' + esc(post.title) + '">' +
      '<div class="slug" id="f-slug"></div>' +
      '<div class="checks" id="f-status">' +
      '<label class="chip"><input type="radio" name="status" value="published"> On the website</label>' +
      '<label class="chip"><input type="radio" name="status" value="draft"> Draft (hidden)</label></div>' +
      '<div class="grid2">' +
      '<label class="f">Book title<input class="in" id="f-book" value="' + esc(post.book) + '" placeholder="e.g. Happy Place"></label>' +
      '<label class="f">Author<input class="in" id="f-author" value="' + esc(post.author) + '" placeholder="e.g. Emily Henry"></label></div>' +
      '<div class="grid3">' +
      '<label class="f">Date<input class="in" type="date" id="f-date" value="' + esc(post.date) + '"></label>' +
      '<label class="f">Rating<select class="in" id="f-rating">' + RATINGS.map(function (r) { return '<option value="' + r + '"' + (Number(post.rating) === r ? ' selected' : '') + '>' + (r ? LL.stars(r) + '  (' + r + ')' : 'No rating') + '</option>'; }).join('') + '</select></label>' +
      '<label class="f">Label <span class="hint">shown on the tag</span><input class="in" id="f-label" list="labels" value="' + esc(post.label) + '"></label></div>' +
      '<datalist id="labels">' + LABELS.map(function (l) { return '<option value="' + esc(l) + '">'; }).join('') + '</datalist>' +
      '<div class="f" style="display:flex;flex-direction:column;gap:6px;font:700 13px var(--font-ui);color:var(--ink-700)">Colour <span class="hint" style="font-weight:500;color:var(--ink-500)">for the tag, and the book spine if there’s no cover</span><div class="swatches" id="f-color">' +
      COLOR_NAMES.map(function (c) { return '<button type="button" class="swatch" data-color="' + c + '" title="' + c + '" style="background:' + LL.COLORS[c][0] + '"></button>'; }).join('') + '</div></div>' +
      '<div class="f" style="display:flex;flex-direction:column;gap:6px;font:700 13px var(--font-ui);color:var(--ink-700)">Show it in<div class="checks" id="f-sections">' +
      SECTIONS.map(function (s) { return '<label class="chip"><input type="checkbox" value="' + s.id + '"> ' + esc(s.name) + '</label>'; }).join('') + '</div><span class="hint" id="f-sections-hint" style="font-weight:500;color:var(--raspberry-700)"></span></div>' +
      '<label class="f">Card summary <span class="hint">one or two sentences shown on the post’s card</span><textarea class="in" id="f-summary" rows="2">' + esc(post.summary) + '</textarea></label>' +
      '<label class="f">Goodreads link <span class="hint">optional — the “See it on Goodreads” button uses your profile if empty</span><input class="in" id="f-goodreads" value="' + esc(post.goodreads) + '" placeholder="https://www.goodreads.com/book/show/…"></label>' +
      '</div></div>' +

      '<div class="box"><h3>Cover image</h3><div class="cover-row">' +
      '<div class="cover-drop" id="cover-drop" tabindex="0" role="button" aria-label="Upload a cover image"></div>' +
      '<div class="cover-side"><p>Shown big at the top of the post. A book cover works best. Drag a picture onto the box, or click it to choose one.</p>' +
      '<div class="checks"><button class="b small" id="cover-upload">Choose a picture</button><button class="b small danger" id="cover-remove">Remove</button></div>' +
      '<label class="chip" style="align-self:flex-start"><input type="checkbox" id="f-cardimg"> Also show it on the post’s card</label></div></div></div>' +

      '<div class="box editor-box" id="editor"></div>' +
      '</div>';

    var f = function (id) { return $('#' + id, main); };
    function set(key, val) { post[key] = val; changed(); }

    // id / link
    function showSlug() {
      f('f-slug').innerHTML = isNew
        ? 'Web address: …/#/post/<b>' + esc(post.id) + '</b> (set from the book title, fixed once published)'
        : 'Web address: <a href="' + CONFIG.site + '#/post/' + encodeURIComponent(post.id) + '" target="_blank" rel="noreferrer">…/#/post/' + esc(post.id) + '</a>';
    }
    function maybeRetitle() {
      if (!isNew) return;
      var id = uniqueId(slugify(post.book || post.title || 'new-post'), post);
      if (id !== post.id) {
        S.draft.shelf.forEach(function (b) { if (b.post === post.id) b.post = id; });
        post.id = id; S.view.id = id;
      }
      showSlug();
    }
    showSlug();
    f('f-title').oninput = function (e) { set('title', e.target.value); maybeRetitle(); };
    f('f-book').oninput = function (e) { set('book', e.target.value); maybeRetitle(); };
    f('f-author').oninput = function (e) { set('author', e.target.value); };
    f('f-date').oninput = function (e) { set('date', e.target.value); };
    f('f-rating').onchange = function (e) { set('rating', Number(e.target.value)); };
    f('f-label').oninput = function (e) { set('label', e.target.value); };
    f('f-summary').oninput = function (e) { set('summary', e.target.value); };
    f('f-goodreads').oninput = function (e) { set('goodreads', e.target.value.trim()); };

    $$('input[name="status"]', main).forEach(function (r) {
      r.checked = (post.status || 'published') === r.value;
      r.closest('.chip').classList.toggle('on', r.checked);
      r.onchange = function () {
        set('status', r.value);
        $$('input[name="status"]', main).forEach(function (x) { x.closest('.chip').classList.toggle('on', x.checked); });
      };
    });
    function sectionsHint() {
      f('f-sections-hint').textContent = (post.sections || []).length || post.status === 'draft' ? '' : 'Not in any section yet, so readers can only find it from a direct link.';
    }
    $$('#f-sections input', main).forEach(function (c) {
      c.checked = (post.sections || []).indexOf(c.value) >= 0;
      c.closest('.chip').classList.toggle('on', c.checked);
      c.onchange = function () {
        post.sections = $$('#f-sections input', main).filter(function (x) { return x.checked; }).map(function (x) { return x.value; });
        c.closest('.chip').classList.toggle('on', c.checked);
        sectionsHint(); changed();
      };
    });
    sectionsHint();
    function showColor() { $$('#f-color .swatch', main).forEach(function (s) { s.classList.toggle('on', s.getAttribute('data-color') === post.color); }); }
    $$('#f-color .swatch', main).forEach(function (s) { s.onclick = function () { set('color', s.getAttribute('data-color')); showColor(); }; });
    showColor();

    // cover
    var drop = f('cover-drop');
    function showCover() {
      drop.innerHTML = post.cover
        ? '<img src="' + esc(displayUrl(post.cover)) + '" data-path="' + esc(post.cover) + '" alt="Cover">'
        : '<span>Drop a cover image here<br>or click to choose</span>';
      f('cover-remove').disabled = !post.cover;
      f('f-cardimg').checked = !!post.cardImage;
      f('f-cardimg').disabled = !post.cover;
    }
    function useCover(file) {
      drop.innerHTML = '<span>shrinking it to size…</span>';
      addImage(file, 'posts', (post.book || post.title || post.id) + '-cover', 1400).then(function (path) {
        set('cover', path); showCover(); toast('Cover added. Publish to put it on the website.', 'good');
      }).catch(function (err) { showCover(); toast(err.message, 'bad'); });
    }
    showCover();
    drop.onclick = f('cover-upload').onclick = function () { pickFile(useCover); };
    drop.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFile(useCover); } };
    drop.ondragover = function (e) { e.preventDefault(); drop.classList.add('drag'); };
    drop.ondragleave = function () { drop.classList.remove('drag'); };
    drop.ondrop = function (e) { e.preventDefault(); drop.classList.remove('drag'); var file = e.dataTransfer.files[0]; if (file) useCover(file); };
    f('cover-remove').onclick = function () { set('cover', ''); post.cardImage = false; showCover(); };
    f('f-cardimg').onchange = function (e) { set('cardImage', e.target.checked); };

    f('p-preview').onclick = function () { preview('#/post/' + encodeURIComponent(post.id)); };
    f('p-delete').onclick = function () {
      confirmBox('Delete this post?', '<p>“' + esc(post.title || 'Untitled') + '” will be removed. ' + (isNew ? '' : 'It disappears from the website when you next publish.') + '</p>', 'Delete post', true).then(function (ok) {
        if (!ok) return;
        S.draft.posts = S.draft.posts.filter(function (p) { return p !== post; });
        S.draft.shelf.forEach(function (b) { if (b.post === post.id) b.post = ''; });
        changed(); go({ kind: 'home' }); toast('Post deleted');
      });
    };

    mountEditor(f('editor'), post);
  }

  // ---------- rich text editor
  var BLOCK_STYLES = [
    ['p', 'Paragraph'], ['p.lead', 'Intro paragraph (bigger)'], ['h2', 'Heading'], ['h3', 'Small heading'],
    ['blockquote', 'Quote'], ['blockquote.boxed', 'Quote in a box'], ['blockquote.verse', 'Centred verse'], ['p.ref', 'Reference (bibliography)']
  ];
  function mountEditor(box, post) {
    box.innerHTML =
      '<div class="toolbar">' +
      '<select id="ed-block" title="Paragraph style">' + BLOCK_STYLES.map(function (b) { return '<option value="' + b[0] + '">' + b[1] + '</option>'; }).join('') + '</select>' +
      '<span class="tb-sep"></span>' +
      '<button class="tb" data-cmd="bold" title="Bold (⌘B)"><b>B</b></button>' +
      '<button class="tb" data-cmd="italic" title="Italic (⌘I)"><i style="font-family:var(--font-serif)">I</i></button>' +
      '<button class="tb" data-cmd="link" title="Add a link">Link</button>' +
      '<button class="tb" data-cmd="hand" title="Handwriting (pink) for the selected words">✎ <span style="font-family:var(--font-hand);font-size:16px">hand</span></button>' +
      '<button class="tb" data-cmd="ul" title="Bulleted list">• List</button>' +
      '<span class="tb-sep"></span>' +
      '<button class="tb" data-cmd="photo" title="Add a photo">📷 Photo</button>' +
      '<button class="tb" data-cmd="pullquote" title="Add a big coloured quote">❝ Pull quote</button>' +
      '<button class="tb" data-cmd="note" title="Add a handwritten note in the margin">✎ Margin note</button>' +
      '<button class="tb" data-cmd="hr" title="Add a divider line">— Divider</button>' +
      '<span class="tb-sep"></span>' +
      '<button class="tb" data-cmd="undo" title="Undo (⌘Z)">↶</button>' +
      '<button class="tb" data-cmd="redo" title="Redo (⇧⌘Z)">↷</button>' +
      '<button class="tb" data-cmd="html" title="Edit the raw HTML">&lt;/&gt;</button>' +
      '</div>' +
      '<div class="ctx" id="ed-ctx" hidden></div>' +
      '<div class="canvas-wrap"><div class="canvas post-body" id="ed-canvas" contenteditable="true" spellcheck="true"></div>' +
      '<textarea class="htmlbox" id="ed-html" hidden spellcheck="false"></textarea></div>' +
      '<div class="editor-foot"><span id="ed-count"></span><span>Saved on this device as you type ✓</span></div>';

    var canvas = $('#ed-canvas', box), ctxBar = $('#ed-ctx', box), htmlBox = $('#ed-html', box), blockSel = $('#ed-block', box);
    var ctxEl = null, htmlMode = false, ctxShownAt = 0;

    function toEditor(html) {
      var t = document.createElement('template'); t.innerHTML = html || '';
      $$('img', t.content).forEach(function (img) {
        var p = img.getAttribute('src'); img.setAttribute('data-src', p); img.setAttribute('src', displayUrl(p));
      });
      return t.innerHTML;
    }
    function fromEditor() {
      var c = canvas.cloneNode(true);
      $$('.sel-block', c).forEach(function (n) { n.classList.remove('sel-block'); if (!n.className) n.removeAttribute('class'); });
      return cleanHTML(c.innerHTML);
    }
    function countWords() {
      var w = LL.wordCount(post.body);
      $('#ed-count', box).textContent = w + ' words · ' + LL.readTime({ body: post.body });
    }
    var sync = debounce(function () { post.body = fromEditor(); changed(); countWords(); }, 300);

    canvas.innerHTML = toEditor(post.body);
    if (!canvas.innerHTML.trim()) canvas.innerHTML = '<p class="lead"><br></p>';
    function markEmpty() { canvas.classList.toggle('is-empty', !canvas.textContent.trim() && !canvas.querySelector('img, figure, hr')); }
    markEmpty();
    canvas.addEventListener('input', markEmpty);
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* older browsers */ }
    countWords();

    // ----- which top-level block(s) the cursor is in
    function topOf(node) {
      while (node && node.parentNode !== canvas) node = node.parentNode;
      return node && node.nodeType === 1 ? node : null;
    }
    function topBlocks() {
      var sel = getSelection(); if (!sel.rangeCount) return [];
      var r = sel.getRangeAt(0);
      if (!canvas.contains(r.commonAncestorContainer)) return [];
      var a = topOf(r.startContainer), b = topOf(r.endContainer);
      if (!a) return [];
      var out = [a];
      while (b && a !== b && a.nextElementSibling) { a = a.nextElementSibling; out.push(a); }
      return out;
    }
    function caretInto(node, atEnd) {
      var r = document.createRange(); r.selectNodeContents(node); r.collapse(!atEnd ? true : false);
      var s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }
    function setBlock(val) {
      var parts = val.split('.'), tag = parts[0], cls = parts[1] || '';
      var blocks = topBlocks();
      if (!blocks.length) { canvas.focus(); return; }
      var last = null;
      blocks.forEach(function (b) {
        if (/^(FIGURE|ASIDE|HR)$/.test(b.tagName)) return;
        var content;
        if (/^(BLOCKQUOTE|UL|OL)$/.test(b.tagName)) {
          var kids = Array.prototype.filter.call(b.children, function (c) { return /^(P|LI|DIV)$/.test(c.tagName); });
          content = kids.length ? kids.map(function (k) { return k.innerHTML; }).join('<br>') : b.innerHTML;
        } else content = b.innerHTML;
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        n.innerHTML = (tag === 'blockquote' && !cls) ? '<p>' + (content || '<br>') + '</p>' : (content || '<br>');
        b.replaceWith(n); last = n;
      });
      if (last) caretInto(last.querySelector('p') || last, true);
      sync(); updateUI();
    }
    function insertBlock(node, before) {
      var cur = topBlocks();
      var ref = before ? cur[0] : cur[cur.length - 1];
      if (ref && before) ref.before(node);
      else if (ref) ref.after(node);
      else canvas.appendChild(node);
      if (!node.nextElementSibling) node.after(el('<p><br></p>'));
      sync();
      return node;
    }

    // ----- toolbar
    $$('.tb', box).forEach(function (b) {
      b.onmousedown = function (e) { e.preventDefault(); }; // keep the text selection
      b.onclick = function () { command(b.getAttribute('data-cmd')); };
    });
    blockSel.onchange = function () { setBlock(blockSel.value); canvas.focus(); };

    function command(cmd) {
      if (htmlMode && cmd !== 'html') return;
      if (cmd === 'bold' || cmd === 'italic' || cmd === 'undo' || cmd === 'redo') { document.execCommand(cmd); sync(); return; }
      if (cmd === 'ul') { document.execCommand('insertUnorderedList'); sync(); return; }
      if (cmd === 'link') {
        var sel = getSelection();
        if (!sel.rangeCount || sel.isCollapsed) { toast('Select the words you want to turn into a link first.'); return; }
        var range = sel.getRangeAt(0);
        var existing = range.commonAncestorContainer.parentElement && range.commonAncestorContainer.parentElement.closest('a');
        var url = prompt('Link to which web address? (leave empty to remove the link)', existing ? existing.getAttribute('href') : 'https://');
        if (url === null) return;
        sel.removeAllRanges(); sel.addRange(range);
        if (!url.trim() || url.trim() === 'https://') document.execCommand('unlink');
        else {
          url = url.trim(); if (!/^(https?:|mailto:|#)/i.test(url)) url = 'https://' + url;
          document.execCommand('createLink', false, url);
        }
        sync(); return;
      }
      if (cmd === 'hand') {
        var s = getSelection();
        if (!s.rangeCount || s.isCollapsed) { toast('Select the words you want in handwriting first.'); return; }
        var inHand = s.anchorNode && s.anchorNode.parentElement && s.anchorNode.parentElement.closest('span.hand');
        if (inHand) { inHand.replaceWith.apply(inHand, Array.prototype.slice.call(inHand.childNodes)); }
        else document.execCommand('insertHTML', false, '<span class="hand">' + esc(s.toString()) + '</span>');
        sync(); return;
      }
      if (cmd === 'hr') { insertBlock(el('<hr>')); return; }
      if (cmd === 'note') {
        var note = insertBlock(el('<aside class="note">a little note</aside>'), true);
        selectContents(note); showCtx(note); return;
      }
      if (cmd === 'pullquote') {
        var fig = insertBlock(el('<figure class="pullquote" data-color="' + (post.color || 'bubblegum') + '"><blockquote>“Your favourite line goes here.”</blockquote><figcaption>— ' + esc([post.author, post.book].filter(Boolean).join(', ') || 'Author, Book') + '</figcaption></figure>'));
        selectContents(fig.querySelector('blockquote')); showCtx(fig); return;
      }
      if (cmd === 'photo') {
        var keep = topBlocks();
        pickFile(function (file) {
          toast('Adding your photo…');
          addImage(file, 'posts', (post.book || post.title || post.id), 1600).then(function (path) {
            var figure = el('<figure class="photo"><img src="' + esc(displayUrl(path)) + '" data-src="' + esc(path) + '" alt=""><figcaption>add a caption</figcaption></figure>');
            if (keep.length) keep[keep.length - 1].after(figure); else canvas.appendChild(figure);
            if (!figure.nextElementSibling) figure.after(el('<p><br></p>'));
            sync(); selectContents(figure.querySelector('figcaption')); showCtx(figure);
            toast('Photo added. Click it to change its size or describe it.', 'good');
          }).catch(function (err) { toast(err.message, 'bad'); });
        });
        return;
      }
      if (cmd === 'html') {
        htmlMode = !htmlMode;
        $('[data-cmd="html"]', box).classList.toggle('on', htmlMode);
        if (htmlMode) { htmlBox.value = fromEditor().replace(/></g, '>\n<'); htmlBox.hidden = false; canvas.hidden = true; hideCtx(); }
        else {
          post.body = cleanHTML(htmlBox.value); canvas.innerHTML = toEditor(post.body) || '<p><br></p>';
          htmlBox.hidden = true; canvas.hidden = false; changed(); countWords();
        }
      }
    }
    htmlBox.oninput = debounce(function () { post.body = cleanHTML(htmlBox.value); changed(); countWords(); }, 400);

    function selectContents(node) {
      var r = document.createRange(); r.selectNodeContents(node);
      var s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }

    // ----- context bar for photos, pull quotes and notes
    function hideCtx() {
      if (ctxEl) ctxEl.classList.remove('sel-block');
      ctxEl = null; ctxBar.hidden = true; ctxBar.innerHTML = '';
    }
    function showCtx(node) {
      if (ctxEl === node) return;
      hideCtx(); ctxEl = node; ctxShownAt = Date.now(); node.classList.add('sel-block');
      var html = '';
      if (node.matches('figure.photo')) {
        var img = node.querySelector('img');
        var size = node.classList.contains('left') ? 'left' : node.classList.contains('right') ? 'right' : '';
        html = '📷 Photo: <select class="in" id="cx-size" style="flex:none;width:auto"><option value="">Full width</option><option value="left">Small, on the left</option><option value="right">Small, on the right</option></select>' +
          '<input class="in" id="cx-alt" placeholder="Describe the photo for screen readers" value="' + esc(img ? img.getAttribute('alt') : '') + '">' +
          '<button class="b small" id="cx-replace">Replace</button><button class="b small danger" id="cx-remove">Remove photo</button>';
        ctxBar.innerHTML = html;
        $('#cx-size', ctxBar).value = size;
        $('#cx-size', ctxBar).onchange = function (e) { node.classList.remove('left', 'right'); if (e.target.value) node.classList.add(e.target.value); sync(); };
        $('#cx-alt', ctxBar).oninput = function (e) { img.setAttribute('alt', e.target.value); sync(); };
        $('#cx-replace', ctxBar).onclick = function () {
          pickFile(function (file) {
            addImage(file, 'posts', (post.book || post.title || post.id), 1600).then(function (path) {
              img.setAttribute('data-src', path); img.src = displayUrl(path); delete img.dataset.fellBack; sync(); toast('Photo replaced', 'good');
            }).catch(function (err) { toast(err.message, 'bad'); });
          });
        };
      } else if (node.matches('figure.pullquote')) {
        ctxBar.innerHTML = '❝ Pull quote colour: <span class="swatches">' + COLOR_NAMES.map(function (c) { return '<button type="button" class="swatch" data-c="' + c + '" title="' + c + '" style="width:24px;height:24px;background:' + LL.COLORS[c][0] + '"></button>'; }).join('') + '</span>' +
          '<label class="chip"><input type="checkbox" id="cx-hand"> Handwriting style</label><button class="b small danger" id="cx-remove">Remove quote</button>';
        var mark = function () { $$('[data-c]', ctxBar).forEach(function (s) { s.classList.toggle('on', s.getAttribute('data-c') === (node.getAttribute('data-color') || 'bubblegum')); }); };
        mark();
        $$('[data-c]', ctxBar).forEach(function (s) { s.onmousedown = function (e) { e.preventDefault(); }; s.onclick = function () { node.setAttribute('data-color', s.getAttribute('data-c')); mark(); sync(); }; });
        $('#cx-hand', ctxBar).checked = node.classList.contains('hand');
        $('#cx-hand', ctxBar).onchange = function (e) { node.classList.toggle('hand', e.target.checked); sync(); };
      } else if (node.matches('aside.note')) {
        ctxBar.innerHTML = '✎ Margin note — it floats beside the paragraph after it. <button class="b small danger" id="cx-remove">Remove note</button>';
      } else if (node.matches('hr')) {
        ctxBar.innerHTML = '— Divider <button class="b small danger" id="cx-remove">Remove divider</button>';
      }
      var rm = $('#cx-remove', ctxBar);
      if (rm) rm.onclick = function () { var n = ctxEl; hideCtx(); var next = n.nextElementSibling; n.remove(); if (next) caretInto(next); sync(); };
      ctxBar.hidden = false;
    }

    function updateUI() {
      var blocks = topBlocks(), b = blocks[0];
      if (b) {
        var key = b.tagName.toLowerCase() + (b.className && !/sel-block/.test(b.className) ? '.' + b.className.split(' ')[0] : '');
        if (BLOCK_STYLES.some(function (s) { return s[0] === key; })) blockSel.value = key;
        else if (b.tagName === 'BLOCKQUOTE') blockSel.value = 'blockquote';
        else if (/^(P|DIV)$/.test(b.tagName)) blockSel.value = 'p';
        blockSel.disabled = /^(FIGURE|ASIDE|HR)$/.test(b.tagName);
        if (/^(FIGURE|ASIDE|HR)$/.test(b.tagName)) showCtx(b);
        else if (ctxEl && !ctxBar.contains(document.activeElement) && Date.now() - ctxShownAt > 400) hideCtx();
      }
      $('[data-cmd="bold"]', box).classList.toggle('on', document.queryCommandState('bold'));
      $('[data-cmd="italic"]', box).classList.toggle('on', document.queryCommandState('italic'));
    }
    document.addEventListener('selectionchange', function onSel() {
      if (!document.body.contains(canvas)) { document.removeEventListener('selectionchange', onSel); return; }
      if (canvas.contains(getSelection().anchorNode)) updateUI();
    });
    canvas.addEventListener('click', function (e) {
      var fig = e.target.closest('figure, aside.note, hr');
      if (fig && fig.parentNode === canvas) showCtx(fig);
      if (e.target.tagName === 'A' && (e.metaKey || e.ctrlKey)) window.open(e.target.href, '_blank');
    });
    canvas.addEventListener('input', sync);

    // Enter inside a quote caption or note jumps to a new paragraph below it.
    canvas.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); post.body = fromEditor(); saveDraft(); toast('Saved on this device. Press “Publish to website” when you’re ready.'); return; }
      if (e.key !== 'Enter' || e.shiftKey) return;
      var s = getSelection(); if (!s.rangeCount) return;
      var node = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
      var special = node && node.closest('figure, aside.note');
      if (special && canvas.contains(special)) {
        e.preventDefault();
        var p = special.nextElementSibling;
        if (!p || p.tagName !== 'P') { p = el('<p><br></p>'); special.after(p); }
        caretInto(p); hideCtx(); sync();
      }
    });

    canvas.addEventListener('paste', function (e) {
      var cd = e.clipboardData; if (!cd) return;
      if (cd.files && cd.files.length && /^image\//.test(cd.files[0].type)) {
        e.preventDefault();
        var file = cd.files[0];
        addImage(file, 'posts', (post.book || post.title || post.id), 1600).then(function (path) {
          var figure = el('<figure class="photo"><img src="' + esc(displayUrl(path)) + '" data-src="' + esc(path) + '" alt=""><figcaption>add a caption</figcaption></figure>');
          insertBlock(figure); showCtx(figure);
        }).catch(function (err) { toast(err.message, 'bad'); });
        return;
      }
      var html = cd.getData('text/html'), text = cd.getData('text/plain');
      e.preventDefault();
      if (html) {
        var clean = cleanHTML(html);
        // A short bit of text pastes inline; anything longer keeps its paragraphs.
        var t = document.createElement('template'); t.innerHTML = clean;
        if (t.content.children.length === 1 && t.content.firstElementChild.tagName === 'P') clean = t.content.firstElementChild.innerHTML;
        document.execCommand('insertHTML', false, clean);
      } else if (/\n\s*\n/.test(text)) {
        document.execCommand('insertHTML', false, text.split(/\n\s*\n/).map(function (par) { return '<p>' + textEsc(par.trim()).replace(/\n/g, '<br>') + '</p>'; }).join(''));
      } else {
        document.execCommand('insertText', false, text);
      }
      sync();
    });
    canvas.addEventListener('drop', function (e) {
      var file = e.dataTransfer && e.dataTransfer.files[0];
      if (!file || !/^image\//.test(file.type)) return;
      e.preventDefault();
      addImage(file, 'posts', (post.book || post.title || post.id), 1600).then(function (path) {
        var figure = el('<figure class="photo"><img src="' + esc(displayUrl(path)) + '" data-src="' + esc(path) + '" alt=""><figcaption>add a caption</figcaption></figure>');
        insertBlock(figure); showCtx(figure);
      }).catch(function (err) { toast(err.message, 'bad'); });
    });
  }

  // ---------- section introductions
  function renderSections(main) {
    main.innerHTML = '<div class="panel"><div class="panel-head"><h1>Section introductions</h1></div>' +
      '<p style="margin:-6px 0 18px;font:400 16px/1.5 var(--font-serif);color:var(--ink-700)">The big title and the paragraph at the top of each section page. Leave a blank line to start a new paragraph.</p>' +
      S.draft.sections.map(function (s, i) {
        var n = S.draft.posts.filter(function (p) { return p.status !== 'draft' && (p.sections || []).indexOf(s.id) >= 0; }).length;
        return '<div class="box"><h3>' + esc(s.nav || s.title) + ' · ' + n + ' post' + (n === 1 ? '' : 's') + ' · <a href="' + CONFIG.site + '#/' + s.id + '" target="_blank" rel="noreferrer">view ↗</a></h3><div class="stack">' +
          '<label class="f">Title<input class="in" data-i="' + i + '" data-k="title" value="' + esc(s.title) + '" style="font:italic 900 26px var(--font-display)"></label>' +
          '<label class="f">Introduction<textarea class="in" rows="4" data-i="' + i + '" data-k="intro">' + esc(s.intro) + '</textarea></label></div></div>';
      }).join('') + '</div>';
    $$('[data-k]', main).forEach(function (inp) {
      inp.oninput = function () { S.draft.sections[Number(inp.getAttribute('data-i'))][inp.getAttribute('data-k')] = inp.value; changed(); };
    });
  }

  // ---------- favourites shelf
  function renderShelf(main) {
    var shelf = S.draft.shelf;
    var posts = S.draft.posts.slice().sort(function (a, b) { return String(a.title).localeCompare(String(b.title)); });
    main.innerHTML = '<div class="panel"><div class="panel-head"><h1>Favourites shelf</h1><button class="b primary small" id="add-book">＋ Add a book</button></div>' +
      '<p style="margin:-6px 0 14px;font:400 16px/1.5 var(--font-serif);color:var(--ink-700)">The row of book spines at the top of the Favourites page. Use a photo of the spine, or leave it empty and pick a colour for a drawn spine. A book can open one of your posts.</p>' +
      '<div class="shelf-preview" id="shelf-preview"></div>' +
      '<div class="shelf-rows">' + shelf.map(function (b, i) {
        return '<div class="shelf-row" data-i="' + i + '">' +
          '<div class="order"><button data-act="up" ' + (i === 0 ? 'disabled' : '') + ' title="Move left">↑</button><button data-act="down" ' + (i === shelf.length - 1 ? 'disabled' : '') + ' title="Move right">↓</button></div>' +
          '<div class="mini" data-mini></div>' +
          '<div class="shelf-fields">' +
          '<input class="in" data-k="title" value="' + esc(b.title) + '" placeholder="Book title">' +
          '<input class="in" data-k="author" value="' + esc(b.author) + '" placeholder="Author">' +
          '<select class="in wide" data-k="post"><option value="">Doesn’t open a post</option>' + posts.map(function (p) { return '<option value="' + esc(p.id) + '"' + (b.post === p.id ? ' selected' : '') + '>Opens: ' + esc(p.title || p.id) + (p.status === 'draft' ? ' (draft)' : '') + '</option>'; }).join('') + '</select>' +
          '<div class="wide checks" style="align-items:center"><button class="b small" data-act="photo">' + (b.image ? 'Replace spine photo' : 'Add spine photo') + '</button>' +
          (b.image ? '<button class="b small danger" data-act="nophoto">Remove photo</button>' : '<span class="swatches">' + COLOR_NAMES.map(function (c) { return '<button type="button" class="swatch' + (b.color === c ? ' on' : '') + '" data-act="color" data-c="' + c + '" title="' + c + '" style="width:24px;height:24px;background:' + LL.COLORS[c][0] + '"></button>'; }).join('') + '</span>') + '</div>' +
          '<label class="range">Height<input type="range" min="240" max="430" step="5" data-k="height" value="' + (b.height || 320) + '"></label>' +
          '<label class="range">Thickness<input type="range" min="20" max="90" step="1" data-k="width" value="' + (b.width || 56) + '"></label>' +
          '</div>' +
          '<button class="b small danger" data-act="remove" title="Take this book off the shelf">Remove</button>' +
          '</div>';
      }).join('') + '</div></div>';

    function previewShelf() {
      var view = clone(S.draft);
      view.shelf = view.shelf.map(function (b) { if (b.image) b.image = displayUrl(b.image); return b; });
      var html = LL.shelfHTML(view).replace(/href="#\/post\//g, 'data-x="');
      $('#shelf-preview', main).innerHTML = html;
      $$('.shelf-row', main).forEach(function (row) {
        var b = shelf[Number(row.getAttribute('data-i'))];
        row.querySelector('[data-mini]').innerHTML = b.image
          ? '<img src="' + esc(displayUrl(b.image)) + '" data-path="' + esc(b.image) + '" alt="">'
          : LL.spineHTML({ title: b.title, author: b.author, color: b.color, orientation: 'vertical', length: b.height || 320, thickness: b.width || 56 });
      });
    }
    previewShelf();
    var previewSoon = debounce(previewShelf, 120);

    $('#add-book', main).onclick = function () {
      shelf.push({ title: 'New book', author: '', color: COLOR_NAMES[Math.floor(Math.random() * COLOR_NAMES.length)], height: 320, width: 56, post: '' });
      changed(); renderShelf(main);
      setTimeout(function () { var rows = $$('.shelf-row', main); var last = rows[rows.length - 1]; last.scrollIntoView({ block: 'center' }); $('[data-k="title"]', last).select(); }, 30);
    };
    $$('.shelf-row', main).forEach(function (row) {
      var i = Number(row.getAttribute('data-i')), b = shelf[i];
      $$('[data-k]', row).forEach(function (inp) {
        var ev = inp.tagName === 'SELECT' ? 'onchange' : 'oninput';
        inp[ev] = function () { var k = inp.getAttribute('data-k'); b[k] = inp.type === 'range' ? Number(inp.value) : inp.value; changed(); previewSoon(); };
      });
      $$('[data-act]', row).forEach(function (btn) {
        btn.onclick = function () {
          var act = btn.getAttribute('data-act');
          if (act === 'up' || act === 'down') {
            var j = act === 'up' ? i - 1 : i + 1; var t = shelf[i]; shelf[i] = shelf[j]; shelf[j] = t; changed(); renderShelf(main);
          } else if (act === 'remove') {
            confirmBox('Take “' + (b.title || 'this book') + '” off the shelf?', '<p>Any post it opens stays where it is.</p>', 'Remove', true).then(function (ok) {
              if (!ok) return; shelf.splice(i, 1); changed(); renderShelf(main);
            });
          } else if (act === 'color') {
            b.color = btn.getAttribute('data-c'); changed(); renderShelf(main);
          } else if (act === 'nophoto') {
            delete b.image; if (!b.color) b.color = 'sunflower'; changed(); renderShelf(main);
          } else if (act === 'photo') {
            pickFile(function (file) {
              toast('Adding the spine photo…');
              addImage(file, 'shelf', (b.title || 'book') + '-spine', 1000).then(function (path) {
                b.image = path; changed(); renderShelf(main); toast('Spine photo added', 'good');
              }).catch(function (err) { toast(err.message, 'bad'); });
            });
          }
        };
      });
    });
  }

  // ------------------------------------------------------------------ preview
  function preview(hash) {
    var s = JSON.stringify(S.draft);
    Object.keys(S.pending).forEach(function (p) { if (s.indexOf(p) >= 0) s = s.split(p).join(dataUrlOf(S.pending[p])); });
    Object.keys(S.shown).forEach(function (p) { if (s.indexOf(p) >= 0) s = s.split(p).join(S.shown[p]); });
    try { localStorage.setItem('llc-preview', s); }
    catch (e) { toast('Too many new photos to preview at once. Publish first, or preview with fewer new photos.', 'bad'); return; }
    window.open(CONFIG.site + '?preview' + (hash || ''), 'llc-preview');
  }

  // ------------------------------------------------------------------ publish
  function publish() {
    var list = changeList();
    if (!list.length) { toast('Nothing to publish — the website is up to date.'); return; }
    var untitled = S.draft.posts.filter(function (p) { return !String(p.title || '').trim(); });
    if (untitled.length) { toast('A post has no title yet. Give it one (or delete it) before publishing.', 'bad'); go({ kind: 'post', id: untitled[0].id }); return; }

    confirmBox('Publish to your website?', '<p>These changes will go live for everyone:</p><ul>' + list.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>', 'Publish now').then(function (ok) {
      if (!ok) return;
      var d = el('<dialog><h2>Publishing…</h2><div class="publish-progress" id="pub-step">talking to GitHub</div><p id="pub-detail" style="color:var(--ink-700)"></p><div class="dlg-actions" id="pub-actions" hidden><button class="b primary" id="pub-close">Close</button></div></dialog>');
      document.body.appendChild(d); d.showModal();
      d.addEventListener('cancel', function (e) { if ($('#pub-actions', d).hidden) e.preventDefault(); });
      var step = function (t) { $('#pub-step', d).textContent = t; };
      var finish = function (title, detail, good) {
        $('h2', d).textContent = title; $('#pub-step', d).textContent = good ? '♡' : ''; $('#pub-detail', d).innerHTML = detail;
        $('#pub-actions', d).hidden = false; $('#pub-close', d).onclick = function () { d.close(); d.remove(); };
      };

      var head, data, json;
      getHead().then(function (sha) {
        head = sha;
        if (head === S.remoteSha) return true;
        return getContent(head).then(function (latest) {
          if (JSON.stringify(latest) === S.remoteJSON) return true;
          d.close();
          return confirmBox('The website changed somewhere else', '<p>Since you opened the console, the posts were changed somewhere else (maybe on another device). Publishing now replaces those changes with your version.</p>', 'Publish mine anyway', true)
            .then(function (yes) { if (yes) d.showModal(); return yes; });
        });
      }).then(function (go_) {
        if (!go_) { d.remove(); throw null; }
        step('getting the photos ready');
        return gh(REPO + '/git/commits/' + head);
      }).then(function (commit) {
        data = clone(S.draft); data.updatedAt = new Date().toISOString();
        json = JSON.stringify(data, null, 1) + '\n';
        var used = usedPending(), entries = [], i = 0;
        var chain = Promise.resolve();
        used.forEach(function (path) {
          chain = chain.then(function () {
            step('uploading photo ' + (++i) + ' of ' + used.length);
            return gh(REPO + '/git/blobs', { method: 'POST', body: { content: S.pending[path].base64, encoding: 'base64' } });
          }).then(function (b) { entries.push({ path: path, mode: '100644', type: 'blob', sha: b.sha }); });
        });
        return chain.then(function () {
          step('saving your posts');
          return gh(REPO + '/git/blobs', { method: 'POST', body: { content: json, encoding: 'utf-8' } });
        }).then(function (b) {
          entries.push({ path: CONFIG.contentPath, mode: '100644', type: 'blob', sha: b.sha });
          return gh(REPO + '/git/trees', { method: 'POST', body: { base_tree: commit.tree.sha, tree: entries } });
        }).then(function (tree) {
          var msg = 'Console: ' + list.slice(0, 4).join('; ') + (list.length > 4 ? '; and ' + (list.length - 4) + ' more' : '');
          return gh(REPO + '/git/commits', { method: 'POST', body: { message: msg, tree: tree.sha, parents: [head] } });
        }).then(function (c) {
          step('updating the website');
          return gh(REPO + '/git/refs/heads/' + CONFIG.branch, { method: 'PATCH', body: { sha: c.sha } }).then(function () { return c.sha; });
        });
      }).then(function (sha) {
        // Published. Photos stay visible here while the website rebuilds.
        usedPending().forEach(function (p) { S.shown[p] = dataUrlOf(S.pending[p]); });
        S.pending = {}; idb.clear().catch(function () {});
        S.remote = JSON.parse(json); S.remoteJSON = JSON.stringify(S.remote); S.remoteSha = sha;
        S.draft = clone(S.remote); saveDraft();
        renderStatus(); renderSide(); renderMain();
        step('rebuilding the website');
        $('#pub-detail', d).textContent = 'Your changes are saved. GitHub is now rebuilding the website, which usually takes under a minute.';
        return waitForLive(data.updatedAt).then(function (live) {
          if (live) finish('It’s live!', 'Your changes are on the website now. <a href="' + CONFIG.site + '" target="_blank" rel="noreferrer">Open the website ↗</a>', true);
          else finish('Published', 'Your changes are saved. The website is taking a little longer than usual to update. Check it again in a few minutes. <a href="' + CONFIG.site + '" target="_blank" rel="noreferrer">Open the website ↗</a>', true);
        });
      }).catch(function (err) {
        if (err === null) return;
        finish('That didn’t work', esc(err.message) + '<br><br>Nothing was lost: your changes are still saved on this device. Try again in a moment.', false);
      });
    });
  }

  function waitForLive(updatedAt) {
    var tries = 0;
    return new Promise(function (resolve) {
      (function check() {
        fetch(CONFIG.site + CONFIG.contentPath + '?v=' + Date.now(), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (d && d.updatedAt === updatedAt) return resolve(true);
            if (++tries > 36) return resolve(false);
            setTimeout(check, 5000);
          }, function () { if (++tries > 36) return resolve(false); setTimeout(check, 5000); });
      })();
    });
  }

  // ------------------------------------------------------------------ go
  if (!LL) {
    $('#console').innerHTML = '<div class="boot">couldn’t load the website’s styles — check that the website is online</div>';
    return;
  }
  if (!S.token) renderConnect();
  else start(false).catch(function (err) {
    if (err.status === 401 || err.status === 404) { localStorage.removeItem('llc-token'); sessionStorage.removeItem('llc-token'); S.token = ''; }
    renderConnect(err.message);
  });
})();
