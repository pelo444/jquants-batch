/*
 * 表の銘柄コードの横に「＋」を付け、押すとその銘柄を受け皿(銘柄グループ画面の左上)に放り込む部品。
 * 騰落率一覧(index.html)・参考情報(reference.html)・シグナル(demand.html)で使う。
 *
 * 使い方: ページの最後で読み込むだけ。どの画面から入れたかは data-source で渡す。
 *   <script src="/inboxButton.js?v=..." data-source="demand"></script>
 *   data-source は src/web/stockInbox.js の SOURCES のどれか(performance / reference / demand)。
 *
 * 動き:
 *   - ページの中の td.code(各画面が銘柄コードのセルに付けている class)を見張り、＋ を足す。
 *     表を描き直しても(並べ替え・再検索)、描き直した後のセルに付け直す(MutationObserver)。
 *     そのため各画面の描画コードは触らない。シグナル画面を作り直しても、コードのセルが td.code なら付く。
 *   - すでに受け皿に入っている銘柄は ✓ で出す(押しても何もしない)。開いたときに受け皿を1回読む。
 *   - ＋ を押しても行のクリック(行を選ぶ・詳細を開く)は動かさない(捕捉段階で止める)。
 * サーバーは POST /api/inbox(扱いは src/web/stockInbox.js 冒頭)。
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var SOURCE = (script && script.getAttribute('data-source')) || '';
  var BP = window.BASE_PATH || '';
  var CODE_RE = /^[0-9][0-9A-Z]{3}(?:[0-9A-Z])?$/;

  var inboxSet = {};   // 受け皿に入っている5桁コード
  var tableMissing = false;

  //---------------------------------------------------------- 見た目(この部品だけで完結させる)
  var css =
    'td.code.ib-on{white-space:nowrap}' +
    '#signalTable td.code.ib-on,#allTable td.code.ib-on{width:auto}' +
    '.ib-add{font:inherit;font-size:11px;line-height:1;margin-left:5px;padding:1px 4px;cursor:pointer;' +
    'border:1px solid var(--border);border-radius:3px;background:var(--surface-1);color:var(--text-secondary);vertical-align:1px}' +
    '.ib-add:hover{background:var(--hover-wash);color:var(--text-primary)}' +
    '.ib-add.in{border-color:transparent;background:none;color:var(--good,#4A6B3A);cursor:default}' +
    '.ib-toast{position:fixed;right:16px;bottom:16px;z-index:1000;max-width:420px;font-size:12px;padding:8px 12px;' +
    'border-radius:6px;border:1px solid var(--border);background:var(--surface-1);color:var(--text-primary);' +
    'box-shadow:0 2px 8px rgba(0,0,0,.12)}' +
    '.ib-toast.bad{color:var(--critical)}' +
    '.ib-toast a{color:var(--series-1)}';
  var st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  function to5(c) { return c.length === 4 ? c + '0' : c; }
  function short(c) { return c.length === 5 && c[4] === '0' ? c.slice(0, 4) : c; }

  /** セルの文字からコードを読む(先頭の英数字のかたまり)。読めなければ null */
  function codeOf(td) {
    var own = td.getAttribute('data-code');
    var t = String(own || td.textContent || '').trim().toUpperCase();
    var m = t.match(/^[0-9A-Z]+/);
    if (!m || !CODE_RE.test(m[0])) return null;
    return to5(m[0]);
  }

  //---------------------------------------------------------- 知らせ
  var toastEl = null, toastTimer = null;
  function toast(html, bad) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'ib-toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.innerHTML = html;
    toastEl.classList.toggle('bad', !!bad);
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, bad ? 6000 : 2500);
  }

  //---------------------------------------------------------- ボタン
  function paint(btn, code) {
    var on = !!inboxSet[code];
    btn.classList.toggle('in', on);
    btn.textContent = on ? '✓' : '＋';
    btn.title = on ? '受け皿に入っています' : '受け皿に入れる(銘柄グループ画面で見直す)';
    btn.setAttribute('aria-label', short(code) + (on ? ' は受け皿に入っています' : ' を受け皿に入れる'));
  }

  function decorate(root) {
    var tds = (root.querySelectorAll ? root : document).querySelectorAll('td.code:not([data-ib])');
    for (var i = 0; i < tds.length; i++) {
      var td = tds[i];
      td.setAttribute('data-ib', '1');
      var code = codeOf(td);
      if (!code) continue;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ib-add';
      b.setAttribute('data-ib-code', code);
      paint(b, code);
      td.appendChild(b);
      td.classList.add('ib-on');
    }
  }

  function repaintAll() {
    var bs = document.querySelectorAll('.ib-add');
    for (var i = 0; i < bs.length; i++) paint(bs[i], bs[i].getAttribute('data-ib-code'));
  }

  function add(code) {
    if (tableMissing) {
      toast('受け皿の表がありません。ddl/46_stock_inbox.sql を GD_JQUANTS で流してください', true);
      return;
    }
    // 押した直後に ✓ にする(通信が失敗したら戻す)
    inboxSet[code] = true;
    repaintAll();
    fetch(BP + '/api/inbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codes: [code], source: SOURCE }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || r.statusText);
        return j;
      });
    }).then(function (j) {
      if (j.unknown && j.unknown.length) {
        delete inboxSet[code];
        repaintAll();
        toast(short(code) + ' は銘柄マスタにありません', true);
        return;
      }
      var n = (j.items || []).length;
      toast(short(code) + ' を受け皿に入れました(' + n + '銘柄)  <a href="' + BP + '/groups">銘柄グループで見る</a>');
    }).catch(function (e) {
      delete inboxSet[code];
      repaintAll();
      toast('受け皿に入れられませんでした: ' + e.message, true);
    });
  }

  // 捕捉段階で受けて止める(行のクリック・リンクより先に)
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.ib-add');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    var code = b.getAttribute('data-ib-code');
    if (!inboxSet[code]) add(code);
  }, true);

  //---------------------------------------------------------- 起動
  function start() {
    decorate(document);
    var pending = false;
    new MutationObserver(function () {
      // 表を丸ごと描き直すと変化がまとめて届くので、次の描画の前に1回だけ付け直す
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () { pending = false; decorate(document); });
    }).observe(document.body, { childList: true, subtree: true });

    fetch(BP + '/api/inbox').then(function (r) { return r.json(); }).then(function (j) {
      tableMissing = !!j.tableMissing;
      (j.items || []).forEach(function (it) { inboxSet[it.code] = true; });
      repaintAll();
    }).catch(function () { /* 読めなくても ＋ は押せる */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
