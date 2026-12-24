'use strict';

/*
 * 個別チャートの右の「書き込み」の欄。表示中の銘柄について考えたことを、チャートを見ながら書く・読む。
 * 中身は売買記録の判断(JNL_DECISION)と同じもの。ここからは本文だけで書き、行動・理由の分類は付けない。
 * 保存は /api/journal/decisions、読み直しは /api/journal/stock-notes(src/web/journalRoutes.js)。
 *
 * 【大きさ】欄を開くとチャートの幅だけが縮む。株価・出来高・信用残の高さは変えない(2026-12-24 PELO の指定)。
 * 【書きかけ】銘柄ごとにブラウザに残す。前へ・次へで移っても、ページを離れても消えない。
 * 【直せる範囲】書いた当日だけ。翌日からは売買記録の判断タブで「訂正する」。
 * 【キー】N で開閉(開くと入力欄に入る)。入力欄では ⌘+Enter(Ctrl+Enter)で保存、Esc で入力欄から出る。
 */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  var ACTION = { BUY: '新規買い', ADD: '買い増し', TRIM: '一部売り', SELL: '全部売り', PASS: '見送り', HOLD: '継続保有' };
  var LS_OPEN = 'stockchart.notesOpen', LS_DRAFT = 'stockchart.noteDrafts';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 残せなくても動く */ } }
  function today() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function dateHtml(d) {
    var y = +d.slice(0, 4), m = +d.slice(5, 7), dd = +d.slice(8, 10);
    return '<b class="nt-d">' + m + '/' + dd + '</b><span class="nt-w">' + WD[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()] +
      (y === +today().slice(0, 4) ? '' : ' ・ ' + y + '年') + '</span>';
  }
  function num(v) { return Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 1 }); }
  function api(method, url, body) {
    var opt = { method: method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(BASE_PATH + url, opt)
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; }); });
  }

  /**
   * @param {{onToggle:function():void, onNotes:function(object[]):void, onHot:function(string|null):void}} cb
   *   onToggle 開閉した(チャートを描き直す) / onNotes 書き込みが変わった(チャートの印を作り直す) / onHot その日の印を目立たせる
   */
  function create(cb) {
    var open = lsGet(LS_OPEN) !== '0';
    var cur = null;            // { code, shortCode, name, notes, trades }
    var editing = null;        // 直している書き込みの id
    var drafts = {};
    try { drafts = JSON.parse(lsGet(LS_DRAFT) || '{}') || {}; } catch (e) { drafts = {}; }
    var text = $('noteText');

    function saveDraft() {
      if (!cur) return;
      if (text.value.trim()) drafts[cur.code] = text.value; else delete drafts[cur.code];
      lsSet(LS_DRAFT, JSON.stringify(drafts));
    }
    function status(msg, isError) {
      $('noteStatus').textContent = msg || '';
      $('noteStatus').className = 'status' + (isError ? ' error' : '');
    }

    function syncOpen() {
      var ok = !!(cur && cur.notes);
      $('notesPanel').hidden = !(open && ok);
      $('notesBtn').hidden = !ok;
      if (!ok) { $('noteLatest').textContent = ''; return; }
      $('notesBtn').textContent = open ? '書き込みを閉じる (N)' : '書き込み ' + cur.notes.length + '件 (N)';
      $('notesBtn').setAttribute('aria-expanded', String(open));
      var n = cur.notes[0];
      $('noteLatest').textContent = !open && n ? (+n.d.slice(5, 7)) + '/' + (+n.d.slice(8, 10)) + '　' + n.text.replace(/\s*\n\s*/g, ' ') : '';
    }

    function noteHtml(n) {
      if (editing === n.id) {
        return '<div class="nt-item" data-id="' + n.id + '"><div class="nt-head">' + dateHtml(n.d) + '</div>' +
          '<textarea class="nt-text nt-edit" rows="5" maxlength="4000" aria-label="書き込みを直す">' + esc(n.text) + '</textarea>' +
          '<div class="nt-bar"><span class="status" role="status"></span><span class="spacer"></span><button type="button" class="link" data-cancel>やめる</button>' +
          '<button type="button" class="btn" data-save="' + n.id + '">直す</button></div></div>';
      }
      return '<div class="nt-item" data-id="' + n.id + '" data-d="' + esc(n.d) + '"><div class="nt-head">' + dateHtml(n.d) +
        (n.action ? '<span class="nt-act">' + esc(ACTION[n.action] || n.action) + '</span>' : '') +
        (n.canEdit ? '<button type="button" class="link" data-edit="' + n.id + '">直す</button>' : '') + '</div>' +
        '<div class="diary">' + esc(n.text) + '</div>' + (n.conditions ? '<div class="diary sub">' + esc(n.conditions) + '</div>' : '') + '</div>';
    }
    function tradeHtml(t) {
      return '<div class="nt-trade"><b>' + (+t.d.slice(5, 7)) + '/' + (+t.d.slice(8, 10)) + '</b> ' +
        (t.qty == null ? '' : num(t.qty) + '株 ') + esc(t.label) + (t.price == null ? '' : ' ' + num(t.price) + '円') + '</div>';
    }
    /** 書き込みと約定を日付の新しい順に混ぜる。同じ日は書き込みが先 */
    function renderList() {
      var rows = cur.notes.map(function (n) { return { d: n.d, k: 1, h: noteHtml(n) }; })
        .concat((cur.trades || []).map(function (t) { return { d: t.d, k: 0, h: tradeHtml(t) }; }));
      rows.sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : b.k - a.k; });
      $('noteList').innerHTML = rows.map(function (r) { return r.h; }).join('');
    }
    function refresh() { renderList(); syncOpen(); }

    function setStock(s) {
      cur = s;
      editing = null;
      status('');
      if (cur && cur.notes) {
        text.value = drafts[cur.code] || '';
        text.setAttribute('aria-label', cur.name + ' への書き込み');
        $('noteToday').innerHTML = dateHtml(today());
        renderList();
        $('noteList').scrollTop = 0;
      }
      syncOpen();
    }

    /** 書いたあとに読み直す。待っている間に別の銘柄へ移っていたら、画面には反映しない */
    function reload(code) {
      return api('GET', '/api/journal/stock-notes?code=' + encodeURIComponent(code)).then(function (j) {
        if (!cur || cur.code !== code) return;
        cur.notes = j.notes;
        refresh();
        cb.onNotes(cur.notes);
      });
    }

    var saving = false;
    function add() {
      var v = text.value.trim();
      if (!v || !cur || saving) return;
      var code = cur.code;
      saving = true;
      $('noteSave').disabled = true;
      status('保存中…');
      api('POST', '/api/journal/decisions', { decisionDate: today(), code: code, reasonText: v })
        .then(function () {
          delete drafts[code];
          lsSet(LS_DRAFT, JSON.stringify(drafts));
          if (cur && cur.code === code) { text.value = ''; status(''); }
          return reload(code);
        })
        .catch(function (e) { status('保存できませんでした: ' + e.message, true); })
        .then(function () { saving = false; $('noteSave').disabled = false; });
    }
    function saveEdit(item, id) {
      var v = item.querySelector('.nt-edit').value.trim();
      var st = item.querySelector('.status');
      if (!v) { st.textContent = '本文が空です'; st.className = 'status error'; return; }
      var code = cur.code;
      st.textContent = '保存中…';
      api('PUT', '/api/journal/decisions/' + id, { reasonText: v })
        .then(function () { if (editing === id) editing = null; return reload(code); })
        .catch(function (e) { st.textContent = e.message; st.className = 'status error'; });
    }

    function toggle(focus) {
      if (!cur || !cur.notes) return;
      open = !open;
      lsSet(LS_OPEN, open ? '1' : '0');
      cb.onHot(null);
      syncOpen();
      cb.onToggle();
      if (open && focus) text.focus({ preventScroll: true });
    }
    /** チャートの印を押したとき: 欄を開いて、その日の書き込みを見せる */
    function showDate(d) {
      if (!open) toggle(false);
      var el = $('noteList').querySelector('[data-d="' + d + '"]');
      if (!el) return;
      $('noteList').scrollTop = el.offsetTop;
      el.classList.add('hot');
      setTimeout(function () { el.classList.remove('hot'); }, 1500);
    }

    $('notesBtn').addEventListener('click', function () { toggle(true); });
    $('noteSave').addEventListener('click', add);
    text.addEventListener('input', saveDraft);
    $('notesPanel').addEventListener('keydown', function (ev) {
      if (ev.isComposing || ev.target.tagName !== 'TEXTAREA') return;
      if (ev.key === 'Escape') { ev.target.blur(); return; }
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        var item = ev.target.closest('.nt-item');
        if (item) saveEdit(item, +item.getAttribute('data-id')); else add();
      }
    });
    $('noteList').addEventListener('click', function (ev) {
      var b = ev.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-edit')) {
        editing = +b.getAttribute('data-edit');
        renderList();
        var ta = $('noteList').querySelector('.nt-edit');
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      } else if (b.hasAttribute('data-cancel')) { editing = null; renderList(); }
      else if (b.hasAttribute('data-save')) saveEdit(b.closest('.nt-item'), +b.getAttribute('data-save'));
    });
    $('noteList').addEventListener('mouseover', function (ev) {
      var it = ev.target.closest('.nt-item[data-d]');
      cb.onHot(it ? it.getAttribute('data-d') : null);
    });
    $('noteList').addEventListener('mouseleave', function () { cb.onHot(null); });
    document.addEventListener('keydown', function (ev) {
      if ((ev.key !== 'n' && ev.key !== 'N') || ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      var t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (!cur || !cur.notes) return;
      ev.preventDefault();
      toggle(true);
    });

    return { setStock: setStock, showDate: showDate };
  }

  window.StockNotes = { create: create };
})();
