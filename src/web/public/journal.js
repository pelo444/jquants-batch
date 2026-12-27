/*
 * 売買記録(/journal)の画面。ライブラリ非依存。
 * API は src/web/journalRoutes.js、表の意味は ddl/26_trading_journal.sql、運用は docs/JOURNAL.md。
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var LABELS = {
    action: { BUY: '新規買い', ADD: '買い増し', TRIM: '一部売り', SELL: '全部売り', PASS: '見送り', HOLD: '継続保有' },
    reason: {
      EARNINGS: '決算・業績', DIP: '押し目', MOMENTUM: '上昇の勢い', NEWS: 'ニュース', THEME: 'テーマ',
      VALUE: '割安', DIVIDEND: '配当・優待', RECOMMEND: '人の推奨', REBALANCE: '比率の調整',
      STOPLOSS: '損切り', TAKEPROFIT: '利益確定', SHALLOW: '深堀り不足', OTHER: 'その他'
    },
    source: {
      OWN_SCREEN: '自分の調べ', POLICY: '基本方針', NEWS: 'ニュース', SNS: 'SNS', DISCLOSURE: '適時開示・決算資料',
      MEDIA: '雑誌・本・番組', PERSON: '人から', APP: '証券アプリ', OTHER: 'その他'
    },
    verdict: { RIGHT: '当たっていた', PARTLY: '一部当たった', WRONG: '外れた', UNKNOWN: 'まだ分からない' },
    kind: { CASH: '現物', MLONG: '信用買', MSHORT: '信用売' },
    effect: { OPEN: '新規', CLOSE: '決済', CONVERT: '現引/現渡', DEPOSIT: '入庫', WITHDRAW: '出庫' },
    assignee: { SELF: '自分', CLAUDE: 'Claude' },
    qstatus: { OPEN: '未着手', DOING: '調査中', DONE: '答えあり', DROPPED: '見送り' },
    priority: { 1: '高', 2: '中', 3: '低' }
  };
  var EMOTIONS = ['冷静', '自信', '迷い', '焦り', '取り残される不安', '恐怖', '興奮'];

  var meta = null;
  var lastPositions = null;
  var pendingImages = [];       // メモに添付する写真(縮小済み)
  var editingNoteId = null;
  var importBuffer = null;      // 取込プレビュー中のCSV
  var pendingQ = { decision: [], note: [] };   // 判断・メモと一緒に保存する「調べたいこと」
  var qLinks = [];              // 判断・メモに付いた問い(カードの件数表示用)
  var qLinkCtx = null;          // 調べたいことフォームの紐付け先 {decisionId|noteId, codes, label}
  var qFilterCtx = null;        // 一覧の絞り込み {decisionId|noteId, label}

  //------------------------------------------------------------------ 共通
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function yen(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Math.round(v).toLocaleString('ja-JP');
  }
  function num(v, d) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toLocaleString('ja-JP', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function signed(v, d, unit) {
    if (v === null || v === undefined || isNaN(v)) return '<span class="pending">—</span>';
    var dd = d === undefined ? 1 : d;
    var s = (v > 0 ? '+' : v < 0 ? '−' : '±') +
      Math.abs(v).toLocaleString('ja-JP', { minimumFractionDigits: dd, maximumFractionDigits: dd }) + (unit || '');
    return '<span class="' + (v > 0 ? 'pos' : v < 0 ? 'neg' : '') + '">' + s + '</span>';
  }
  function short(code) { return code && code.length === 5 && code[4] === '0' ? code.slice(0, 4) : code; }
  /** 損益を「+12,300円(+8.1%)」の形にする。金額が分からなければ「不明」 */
  function pnlText(pnl, pct) {
    if (pnl === null || pnl === undefined) return '<span class="pending">不明</span>';
    return signed(pnl, 0, '円') + (pct === null || pct === undefined ? '' : '(' + signed(pct, 1, '%') + ')');
  }

  //------------------------------------------------------------------ 「銘柄で絞る」のプルダウン(判断・メモ)
  var codeOptions = [];
  /** プルダウンの値を銘柄コードにする。選択肢に無い銘柄なら、その場で1行足す */
  function setCodeSelect(sel, code) {
    if (code && !Array.prototype.some.call(sel.options, function (o) { return o.value === code; })) {
      var o = document.createElement('option');
      o.value = code;
      o.textContent = short(code);
      sel.appendChild(o);
    }
    sel.value = code || '';
  }
  function fillCodeSelect(sel, rows) {
    var cur = sel.value;
    sel.innerHTML = '<option value="">銘柄で絞る(すべて)</option>' + rows.map(function (c) {
      return '<option value="' + esc(c.code) + '">' + esc(short(c.code)) + ' ' + esc(c.name || '') +
        (c.action ? ' ・ ' + esc(LABELS.action[c.action] || c.action) : '') + '</option>';
    }).join('');
    // 選んでいた銘柄が新しい選択肢に無ければ、絞り込みを外す(例: 行動を変えて、その行動の判断が無い銘柄だったとき)
    sel.value = Array.prototype.some.call(sel.options, function (o) { return o.value === cur; }) ? cur : '';
  }
  /** 選択肢を取り直す。判断は判断のある銘柄、メモはメモのある銘柄。表示は「コード 銘柄名 ・ 最新の行動」 */
  async function refreshCodeOptions() {
    try {
      codeOptions = (await api('GET', BASE_PATH + '/api/journal/codes')).rows;
    } catch (e) {
      flash('銘柄の一覧を読み込めませんでした: ' + e.message, true);
      return;
    }
    fillDecisionCodes();
    fillCodeSelect($('noteCode'), codeOptions.filter(function (c) { return c.notes > 0; }));
  }

  /**
   * 判断タブの銘柄のプルダウン。最新の行動を選んでいるときは、その行動が最新になっている銘柄だけにする
   * (例: 新規買いのまま次の判断を書いていない銘柄)。
   * 選んでいた銘柄が残らなければ、銘柄の絞り込みは外れる(「すべて」に戻る)
   */
  function fillDecisionCodes() {
    var act = $('decisionAction').value;
    fillCodeSelect($('decisionFilter'), codeOptions.filter(function (c) {
      return act ? c.action === act : c.decisions > 0;
    }));
  }

  async function api(method, url, body) {
    var opt = { method: method, headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    var res = await fetch(url, opt);
    var data = null;
    try { data = await res.json(); } catch (e) { /* 本文なし */ }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  }

  function flash(msg, isError) {
    var el = $('flash');
    el.textContent = msg;
    el.className = 'flash' + (isError ? ' error' : '');
    el.hidden = false;
    clearTimeout(el.hideTimer);   // 表示欄は purchase.js と共用
    el.hideTimer = setTimeout(function () { el.hidden = true; }, isError ? 9000 : 4000);
  }
  function setStatus(id, msg, isError) {
    var el = $(id);
    el.textContent = msg || '';
    el.className = 'status' + (isError ? ' error' : '');
  }
  function fillSelect(sel, values, labels, withBlank) {
    sel.innerHTML = (withBlank ? '<option value="">(選ばない)</option>' : '') +
      values.map(function (v) { return '<option value="' + v + '">' + esc(labels[v] || v) + '</option>'; }).join('');
  }
  function formData(form) {
    var o = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.type === 'file') return;
      if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; return; }
      o[el.name] = el.value;
    });
    return o;
  }

  //------------------------------------------------------------------ タブ
  var loaded = {};
  function showTab(name) {
    document.querySelectorAll('#tabs .tab').forEach(function (b) {
      b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false');
    });
    var panes = { positions: 'panePositions', purchase: 'panePurchase', decisions: 'paneDecisions', notes: 'paneNotes', questions: 'paneQuestions', import: 'paneImport', account: 'paneAccount' };
    Object.keys(panes).forEach(function (k) { $(panes[k]).hidden = k !== name; });
    if (!loaded[name]) {
      loaded[name] = true;
      ({ positions: loadPositions, purchase: window.PurchasePane.load, decisions: function () { loadBuyLists(); loadDecisions(); }, notes: loadNotes, questions: loadQuestions, import: loadImports, account: loadAccount })[name]();
    }
    try { history.replaceState(null, '', '#' + name); } catch (e) { /* noop */ }
  }

  //------------------------------------------------------------------ 銘柄コードの確認
  function attachLookup(input, out, onResult) {
    var timer = null;
    function run() {
      var v = input.value.trim();
      if (!v) { out.textContent = ''; out.className = 'lookup'; if (onResult) onResult(null); return; }
      api('GET', BASE_PATH + '/api/journal/lookup?code=' + encodeURIComponent(v)).then(function (r) {
        if (input.value.trim() !== v) return;   // 打ち直されていたら古い結果は捨てる
        out.textContent = r.name + (r.delisted ? '(上場廃止)' : '') + ' ・ ' + (r.sector || '');
        out.className = 'lookup';
        if (onResult) onResult(r.code);
      }).catch(function (e) {
        if (input.value.trim() !== v) return;
        out.textContent = e.message;
        out.className = 'lookup bad';
        if (onResult) onResult(null);
      });
    }
    input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(run, 400); });
    input.addEventListener('blur', run);
  }

  //================================================================== 保有
  async function loadPositions() {
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/positions');
      lastPositions = r;
      renderPositions(r);
      $('dataMeta').textContent = '約定 ' + r.tradeCount + '件';
    } catch (e) {
      $('posSummary').textContent = '';
      $('posTable').innerHTML = '';
      flash('保有を読み込めませんでした: ' + e.message, true);
    }
    loadTrades();
  }

  function renderPositions(r) {
    var t = r.totals;
    var cap = r.capital;
    var html = '<span>現物の評価額 <b>' + yen(t.cashStockValue) + '</b>円</span>' +
      '<span>取得額 <b>' + yen(t.cashStockCost) + '</b>円</span>' +
      '<span>含み損益 ' + signed(t.cashStockValue - t.cashStockCost, 0, '円') + '</span>';
    if (cap && cap.current) {
      html += '<span>まだ使っていない元手 <b>' + yen(cap.unused) + '</b>円(元手 ' + yen(cap.current.amount) + '円 − 株に入れた正味の額 ' +
        yen(cap.netInvested) + '円)</span>';
    } else {
      html += '<span class="pending">「口座」タブで元手を記録すると、まだ使っていない元手が出ます</span>';
    }
    var rule = r.exitRule;
    if (rule && r.positions.length) {
      var nHit = r.positions.filter(function (p) { return p.exitHits && p.exitHits.length; }).length;
      html += '<span class="exit-note" title="損益率は最新の終値で判定。経過は保有開始日の翌営業日から今日までの営業日">' +
        '利確+' + rule.takeProfitPct + '%・損切り' + String(rule.stopLossPct).replace('-', '−') + '%・期限' + rule.maxBizDays +
        '営業日に届いた銘柄 <b>' + nHit + '</b>件' + (nHit ? '(色付きの行)' : '') + '</span>';
    }
    $('posSummary').innerHTML = html;

    $('posWarnings').innerHTML = r.warnings.length
      ? '<div class="warn"><strong>確認が必要な約定 ' + r.warnings.length + '件</strong><ul>' +
        r.warnings.slice(0, 20).map(function (w) {
          return '<li>' + esc(w.tradeDate) + ' ' + esc(short(w.code)) + ': ' + esc(w.message) + '</li>';
        }).join('') + '</ul></div>'
      : '';

    if (!r.positions.length) {
      $('posTable').innerHTML = '<tbody><tr><td class="dim">保有はありません。「約定の取込」タブで楽天証券のCSVを取り込んでください。</td></tr></tbody>';
    } else {
      // 15列を12列にまとめる: 口座と種別は1列、終値の日は終値の下、保有開始は銘柄名の下。
      // 価格は小数があるときだけ小数1桁を出す(1,308.0 と出さない)。狭い幅では1銘柄をカードの形にする(journal.css)
      var price = function (v) { return v === null || v === undefined ? '—' : num(v, v % 1 ? 1 : 0); };
      // 終値の日は、一番多い日付を列見出しに1回だけ出す。それと違う日付の銘柄だけ、終値の下に日付を出す
      var dateCnt = {};
      r.positions.forEach(function (p) { if (p.closeDate) dateCnt[p.closeDate] = (dateCnt[p.closeDate] || 0) + 1; });
      var mainDate = Object.keys(dateCnt).sort(function (a, b) { return dateCnt[b] - dateCnt[a] || (a < b ? 1 : -1); })[0] || null;
      var closeHead = '終値' + (mainDate ? '(' + mainDate.slice(5) + ')' : '');
      $('posTable').innerHTML =
        '<thead><tr><th>口座・種別</th><th>コード</th><th>銘柄・保有開始</th><th class="num-col">数量</th>' +
        '<th class="num-col">平均取得単価</th><th class="num-col" title="' + esc(mainDate || '') + ' の終値">' + esc(closeHead) + '</th>' +
        '<th class="num-col">評価額</th><th class="num-col">含み損益</th><th class="num-col">損益率</th>' +
        '<th class="num-col" title="直近13週の週次リターンの標準偏差。1週間に普段どれくらい動くか">ボラティリティ(週)</th>' +
        '<th class="num-col" title="損益率 ÷ ボラティリティ(週)。1週間の普段の値動きの何倍か">普段の何週分</th>' +
        '<th>判断・メモ</th></tr></thead><tbody>' +
        r.positions.map(function (p) {
          var hits = p.exitHits || [];
          // 行の色は 損切り > 利確 > 期限 の順で1つ。印は届いたものを全部出す
          var rowCls = hits.indexOf('SL') >= 0 ? 'exit-sl' : hits.indexOf('TP') >= 0 ? 'exit-tp' : hits.indexOf('EXP') >= 0 ? 'exit-exp' : '';
          var hitBadges = hits.map(function (h) {
            var label = h === 'TP' ? '利確+' + rule.takeProfitPct + '%'
              : h === 'SL' ? '損切り' + String(rule.stopLossPct).replace('-', '−') + '%'
              : '期限' + rule.maxBizDays + '営業日';
            return '<span class="exit-badge ' + h + '" title="売買の線に届いています">' + esc(label) + '</span>';
          }).join('');
          var elapsed = p.bizDays === null || p.bizDays === undefined ? ''
            : '<span title="保有開始日の翌営業日から今日までの営業日">（' + p.bizDays + '日経過）</span>';
          return '<tr' + (rowCls ? ' class="' + rowCls + '"' : '') + '><td data-label="口座">' + esc(p.account) + ' <span class="kind">' + esc(LABELS.kind[p.kind]) + '</span></td>' +
            '<td class="code" data-label="コード">' + esc(short(p.code)) + '</td><td class="name" data-label="銘柄">' + esc(p.name || '') +
            (p.splitAdjusted ? '<span class="badge" title="取得後に分割があり、数量と単価を今の株数に直しています">分割調整</span>' : '') +
            '<div class="sub">' + esc(p.firstDate) + elapsed + '</div>' + (hitBadges ? '<div>' + hitBadges + '</div>' : '') + '</td>' +
            '<td class="num-col" data-label="数量">' + num(p.qty) + '</td><td class="num-col" data-label="平均取得単価">' + price(p.avgCost) + '</td>' +
            '<td class="num-col" data-label="' + esc(closeHead) + '">' + price(p.close) +
              (p.closeDate !== mainDate ? '<div class="sub">' + esc(p.closeDate || '終値なし') + '</div>' : '') + '</td>' +
            '<td class="num-col" data-label="評価額">' + yen(p.value) + '</td><td class="num-col" data-label="含み損益">' + signed(p.pnl, 0) + '</td>' +
            '<td class="num-col" data-label="損益率">' + signed(p.pnlPct, 1, '%') + '</td>' +
            '<td class="num-col" data-label="ボラティリティ(週)">' + (p.vol13w === null || p.vol13w === undefined ? '—' : num(p.vol13w, 1) + '%') + '</td>' +
            '<td class="num-col" data-label="普段の何週分">' + signed(p.pnlInVol, 1, '週分') + '</td>' +
            '<td class="rec-cell"><button class="link" data-decide="' + esc(p.code) + '" type="button" title="この銘柄の判断を記録する">記録</button>' +
            recCount('decisions', p.code, p.records.decisions, '判断') + recCount('notes', p.code, p.records.notes, 'メモ') + '</td></tr>';
        }).join('') + '</tbody>' + totalRow(r.positions);
    }

    $('realizedTable').innerHTML = r.realizedByYear.length
      ? '<thead><tr><th>年</th><th>口座</th><th class="num-col">実現損益</th><th class="num-col">件数</th>' +
        '<th class="num-col">勝ち</th><th class="num-col">損益不明</th></tr></thead><tbody>' +
        r.realizedByYear.map(function (s) {
          return '<tr><td>' + esc(s.year) + '</td><td>' + esc(s.account) + '</td><td class="num-col">' + signed(s.pnl, 0) +
            '</td><td class="num-col">' + s.count + '</td><td class="num-col">' + s.wins + '</td><td class="num-col">' +
            (s.unknown ? '<span class="neg">' + s.unknown + '</span>' : '0') + '</td></tr>';
        }).join('') + '</tbody>'
      : '<tbody><tr><td class="dim">まだ売りの約定がありません</td></tr></tbody>';
  }

  /**
   * 保有の表の合計行。トータルの損益率 = 含み損益の合計 ÷ 取得額の合計 × 100(取得額で重みづけした平均と同じ)。
   * 終値が無く含み損益が出ない行は、分子からも分母からも外す。信用売りも行と同じ定義のまま含める
   */
  function totalRow(positions) {
    var pnl = 0, cost = 0, used = 0;
    positions.forEach(function (p) {
      if (p.pnl === null || p.pnl === undefined || !p.cost) return;
      pnl += p.pnl; cost += p.cost; used += 1;
    });
    var skipped = positions.length - used;
    var pct = cost ? (pnl / cost) * 100 : null;
    return '<tfoot><tr class="total-row"><td colspan="7">トータル' +
      (skipped ? '<div class="sub">終値の無い ' + skipped + '銘柄を除く</div>' : '') + '</td>' +
      '<td class="num-col" data-label="含み損益">' + (used ? signed(pnl, 0) : '—') + '</td>' +
      '<td class="num-col" data-label="損益率" title="含み損益の合計 ÷ 取得額の合計">' + signed(pct, 1, '%') + '</td>' +
      '<td colspan="3"></td></tr></tfoot>';
  }

  /** 保有の行の「判断 n」「メモ n」。0件は薄く出すだけ(押せない) */
  function recCount(kind, code, n, label) {
    if (!n) return '<span class="rec-count zero">' + label + ' 0</span>';
    return '<button class="link rec-count" type="button" data-goto-' + kind + '="' + esc(code) + '" title="この銘柄の' +
      label + 'を一覧で見る">' + label + ' ' + n + '</button>';
  }

  async function loadTrades() {
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/trades');
      $('tradesNote').textContent = '新しい順。全' + r.count + '件' + (r.count > r.rows.length ? '(先頭' + r.rows.length + '件)' : '');
      $('tradesTable').innerHTML = r.rows.length
        ? '<thead><tr><th>約定日</th><th>口座</th><th>取引</th><th>売買</th><th>コード</th><th>銘柄</th>' +
          '<th class="num-col">数量</th><th class="num-col">単価</th><th class="num-col">手数料</th><th class="num-col">税</th><th class="num-col">受渡金額</th>' +
          '<th class="num-col" title="売った約定で確定した損益。取得単価は移動平均">売却の損益</th><th class="num-col" title="売却の損益 ÷ 売った分の取得額">損益率</th></tr></thead><tbody>' +
          r.rows.map(function (t) {
            return '<tr><td>' + esc(t.tradeDate) + '</td><td>' + esc(t.accountType || '') + '</td><td>' + esc(t.tradeType || '') +
              '</td><td>' + esc(t.sideRaw || '') + '</td><td class="code">' + esc(short(t.code)) + '</td><td class="name">' + esc(t.name || '') +
              '</td><td class="num-col">' + num(t.qty) + '</td><td class="num-col">' + num(t.price, 1) + '</td><td class="num-col">' +
              yen(t.fee) + '</td><td class="num-col">' + yen(t.tax) + '</td><td class="num-col">' + yen(t.settleAmount) + '</td>' +
              '<td class="num-col">' + (t.sold ? (t.sold.pnl === null ? '<span class="pending">不明</span>' : signed(t.sold.pnl, 0)) : '') + '</td>' +
              '<td class="num-col">' + (t.sold && t.sold.pnlPct !== null ? signed(t.sold.pnlPct, 1, '%') : '') + '</td></tr>';
          }).join('') + '</tbody>'
        : '<tbody><tr><td class="dim">約定はまだありません</td></tr></tbody>';
    } catch (e) {
      $('tradesTable').innerHTML = '<tbody><tr><td class="dim">' + esc(e.message) + '</td></tr></tbody>';
    }
  }

  //------------------------------------------------------------------ 騰落率一覧用のタグ
  var TAG_LABELS = { jnl_held: '保有中', jnl_held_past: '過去に保有', jnl_passed: '見送った銘柄' };

  /** タグの付け直しの結果を1行にする。エラーや未登録があれば isError */
  function tagSyncText(r) {
    if (!r) return { text: '', isError: false };
    if (r.error) return { text: 'タグの更新に失敗しました: ' + r.error, isError: true };
    var parts = r.tags.map(function (t) {
      var diff = [];
      if (t.added) diff.push('+' + t.added);
      if (t.removed) diff.push('−' + t.removed);
      return (TAG_LABELS[t.tag] || t.tag) + ' ' + t.count + '銘柄' + (diff.length ? '(' + diff.join(' ') + ')' : '') +
        (t.missing.length ? '・マスタに無い ' + t.missing.join(',') : '');
    });
    if (r.skipped.length) parts.push('未登録のタグ: ' + r.skipped.join(', ') + '(ddl/28 を流してください)');
    return { text: 'タグ: ' + parts.join(' / '), isError: r.skipped.length > 0 };
  }

  async function syncTags() {
    setStatus('syncTagsStatus', '更新中…');
    try {
      var r = await api('POST', BASE_PATH + '/api/journal/tags/sync');
      var t = tagSyncText(r);
      setStatus('syncTagsStatus', t.text, t.isError);
    } catch (e) {
      setStatus('syncTagsStatus', e.message, true);
    }
  }

  //================================================================== 判断
  function initDecisionForm() {
    var f = $('decisionForm');
    fillSelect(f.elements.action, meta.actions, LABELS.action, true);
    fillSelect(f.elements.reasonCat, meta.reasons, LABELS.reason, true);
    fillSelect(f.elements.ideaSource, meta.sources, LABELS.source, true);
    f.elements.decisionDate.value = meta.today;
    f.elements.decisionDate.max = meta.today;
    $('confRadios').innerHTML = [1, 2, 3, 4, 5].map(function (n) {
      return '<label><input type="radio" name="confidence" value="' + n + '">' + n + '</label>';
    }).join('') + '<span class="unit">(5=強い)</span>';
    $('emotionChips').innerHTML = EMOTIONS.map(function (e) {
      return '<button type="button" class="chip" aria-pressed="false" data-emotion="' + esc(e) + '">' + esc(e) + '</button>';
    }).join('');
    $('emotionChips').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-emotion]');
      if (b) b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
    });
    attachLookup(f.elements.code, f.querySelector('[data-lookup-for="code"]'), showCodeHistory);
    f.addEventListener('submit', submitDecision);
  }

  /**
   * 判断を書くときに、その銘柄の過去の売買と今の保有を、銘柄コードと行動の間に出す。
   * 約定が無ければ「売買はまだありません」と出す(見送り・新規の判断でも、無いことが分かるように)。
   */
  var historySeq = 0;
  async function showCodeHistory(code) {
    var box = $('codeHistory');
    var seq = ++historySeq;
    if (!code) { box.hidden = true; box.innerHTML = ''; return; }
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/code-history?code=' + encodeURIComponent(code));
      if (seq !== historySeq) return;
      box.hidden = false;
      if (!r.total) {
        box.innerHTML = '<div class="ch-head">売買記録</div><div class="ch-none">この銘柄の売買はまだありません</div>';
        return;
      }
      var held = r.positions.length
        ? r.positions.map(function (p) {
          return esc(p.account) + (p.kind !== 'CASH' ? '・' + esc(LABELS.kind[p.kind]) : '') + ' ' + num(p.qty) + '株' +
            '(平均 ' + num(p.avgCost, 1) + ')' +
            (p.pnl === null || p.pnl === undefined ? '' : ' 含み損益 ' + pnlText(p.pnl, p.pnlPct));
        }).join('、')
        : 'いまは保有なし';
      var shown = r.trades.slice(0, 8);
      box.innerHTML = '<div class="ch-head">売買記録 ' + r.total + '件 ・ <span class="ch-held">' + held + '</span></div>' +
        '<ul class="ch-list">' + shown.map(function (t) {
          var dir = t.side === 'B' ? 'buy' : 'sell';
          var noPrice = t.positionEffect === 'DEPOSIT' || t.positionEffect === 'WITHDRAW';
          return '<li><span class="ch-date">' + esc(t.tradeDate) + '</span>' +
            '<span class="ch-side ' + dir + '">' + esc(t.sideRaw || (t.side === 'B' ? '買' : '売')) + '</span>' +
            '<span class="ch-qty">' + num(t.qty) + '株' + (noPrice ? '' : ' @' + num(t.price, t.price % 1 ? 1 : 0)) + '</span>' +
            '<span class="ch-acc">' + esc(t.accountType || '') + '</span>' +
            (t.sold ? '<span class="ch-pnl">損益 ' + pnlText(t.sold.pnl, t.sold.pnlPct) + '</span>' : '') + '</li>';
        }).join('') + '</ul>' +
        (r.total > shown.length ? '<div class="ch-more">ほか ' + (r.total - shown.length) + '件(最初の売買 ' + esc(r.firstDate) + ')</div>' : '');
    } catch (e) {
      if (seq !== historySeq) return;
      box.hidden = false;
      box.innerHTML = '<div class="ch-none">売買記録を読めませんでした: ' + esc(e.message) + '</div>';
    }
  }

  var supersedesId = null;
  var editingDecisionId = null;   // 書いた当日の判断を直しているとき
  /** 訂正(新しい行として残す)か、書いた当日なら直接直す。null でやめる */
  function setSupersede(d) {
    supersedesId = d && !d.canEdit ? d.decisionId : null;
    editingDecisionId = d && d.canEdit ? d.decisionId : null;
    $('decisionSubmit').textContent = editingDecisionId ? '直す' : '判断を記録する';
    var b = $('supersedeBanner');
    if (!d) { b.hidden = true; return; }
    b.hidden = false;
    b.innerHTML = '判断 #' + d.decisionId + '(' + esc(d.decisionDate) + ' ' + esc(short(d.code)) +
      (d.canEdit ? ')を直しています。直せるのは書いた当日だけです。 ' : ')の<strong>訂正</strong>として記録します。元の記録は残ります。 ') +
      '<button class="link" type="button" id="cancelSupersede">やめる</button>';
    $('cancelSupersede').onclick = function () { setSupersede(null); };
  }

  /**
   * 損失回避チェック(/purchase/check)の「判断メモへ」「見送りとして記録」から開いたとき。
   * URL の値をフォームに入れ、記録した直後に、その時点の値(F・T・チェック)を /api/purchase/snapshot で残す。
   */
  var fromCheck = null;
  function applyFromCheck() {
    var q = new URLSearchParams(location.search);
    if (q.get('from') !== 'check' || !Number(q.get('list'))) return;
    fromCheck = { listId: Number(q.get('list')), runId: Number(q.get('run')) || null, listName: q.get('listName') || '' };
    showTab('decisions');
    var f = $('decisionForm');
    var set = function (name, v) { if (v !== null && v !== undefined && v !== '') f.elements[name].value = v; };
    set('code', q.get('code'));
    set('action', q.get('action'));
    set('ideaSource', 'OWN_SCREEN');
    set('reasonText', q.get('reason'));
    set('invalidation', q.get('inv'));
    set('plannedStopPct', q.get('stop'));
    set('sizeNote', q.get('size'));
    $('decisionMore').open = true;   // 情報源・予定の損切り・サイズの考えに値が入っている
    f.elements.code.dispatchEvent(new Event('blur'));   // 銘柄名と売買記録を出す
    var b = $('fromCheckBanner');
    b.hidden = false;
    b.innerHTML = '損失回避チェック(リスト「' + esc(fromCheck.listName) + '」' + (fromCheck.runId ? '、記録 #' + fromCheck.runId : '') +
      ')から開きました。記録すると、その時点のファンダメンタル・テクニカル・チェックの値も残します。 ' +
      '<button class="link" type="button" id="cancelFromCheck">値を残さない</button>';
    $('cancelFromCheck').onclick = clearFromCheck;
    buyListsReady.then(function () { f.scrollIntoView({ block: 'start' }); });
  }
  function clearFromCheck() {
    fromCheck = null;
    $('fromCheckBanner').hidden = true;
    history.replaceState(null, '', BASE_PATH + '/journal#decisions');
  }

  async function submitDecision(ev) {
    ev.preventDefault();
    var f = ev.target;
    var d = formData(f);
    d.emotion = Array.prototype.map.call(document.querySelectorAll('#emotionChips [aria-pressed="true"]'),
      function (b) { return b.dataset.emotion; });
    d.supersedesId = supersedesId;
    d.questions = pendingQ.decision.slice();
    setStatus('decisionStatus', '保存中…');
    try {
      var editing = editingDecisionId;
      var r = editing ? await api('PUT', BASE_PATH + '/api/journal/decisions/' + editing, d)
        : await api('POST', BASE_PATH + '/api/journal/decisions', d);
      setStatus('decisionStatus', '');
      var dts = tagSyncText(r.tagSync);
      var snapText = '';
      var snapErr = false;
      var fromList = fromCheck ? fromCheck.listId : null;
      if (fromCheck && !editing) {
        setStatus('decisionStatus', '判断時の値を残しています…');
        try {
          var sr = await api('POST', BASE_PATH + '/api/purchase/snapshot', { decisionId: r.decisionId, listId: fromCheck.listId, runId: fromCheck.runId });
          snapText = '。判断時の値を残しました(株価 ' + (sr.asOf || '—') + ' 時点)';
        } catch (e2) {
          snapText = '。判断時の値は残せませんでした: ' + e2.message;
          snapErr = true;
        }
        setStatus('decisionStatus', '');
        clearFromCheck();
      }
      flash('判断 #' + r.decisionId + (editing ? ' を直しました' : ' を記録しました') + (r.questionIds.length ? '(調べたいこと ' + r.questionIds.length + '件)' : '') +
        (dts.text ? '。' + dts.text : '') + snapText, dts.isError || snapErr);
      pendingQ.decision = [];
      renderPendingQ('decision');
      loaded.positions = false;   // 保有タブの判断・メモの件数を、次に開いたときに取り直す
      if (r.questionIds.length) { refreshQuestionMeta(); loaded.questions = false; }
      f.reset();
      $('decisionMore').open = false;
      f.elements.decisionDate.value = meta.today;
      f.querySelector('[data-lookup-for="code"]').textContent = '';
      showCodeHistory(null);
      document.querySelectorAll('#emotionChips .chip').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
      setSupersede(null);
      loadBuyLists(fromList);
      loadDecisions();
      refreshCodeOptions();   // 最新の行動が変わる
    } catch (e) {
      setStatus('decisionStatus', e.message, true);
    }
  }

  /**
   * 「銘柄で絞る」で銘柄を選んだとき、上段の記録入力欄の銘柄コードにも同じ銘柄を入れる
   * (絞った銘柄の判断を続けて書くことが多いため)。銘柄名と売買記録も出す。
   * 「すべて」に戻したときは入力欄を触らない(書きかけの銘柄を消さないため)
   */
  function onDecisionFilterChange() {
    var code = $('decisionFilter').value;
    if (code) {
      var f = $('decisionForm');
      f.elements.code.value = short(code);
      f.elements.code.dispatchEvent(new Event('blur'));
    }
    loadDecisions();
  }

  /** 最新の行動を変えたとき: 銘柄のプルダウンを作り直してから、一覧を読み直す */
  function onDecisionActionChange() {
    fillDecisionCodes();
    loadDecisions();
  }

  //------------------------------------------------------------------ 購入検討リストごとの判断(注文のときに見る表)
  var buyLists = [];
  var buyListsJson = '';
  var buyListsReady = Promise.resolve();   // 表が出そろうまで、下の要素への画面送りを待つために使う

  function yenPrice(v) { return v === null || v === undefined ? '—' : num(v, v % 1 ? 1 : 0) + '円'; }
  /** 損切り価格は計算した値なので、損失回避チェックの表と同じ丸めで出す */
  function yenStop(v) { return v === null || v === undefined ? '—' : num(v, v < 1000 ? 1 : 0) + '円'; }

  /** selectId を渡すとそのリストを選ぶ。渡さなければ今の選択のまま(初回は最後に判断を書いたリスト) */
  function loadBuyLists(selectId) {
    buyListsReady = (async function () {
      try {
        var r = await api('GET', BASE_PATH + '/api/journal/buy-lists');
        var json = JSON.stringify(r.lists);
        if (json === buyListsJson && !selectId) { setStatus('buyListStatus', ''); return; }
        buyListsJson = json;
        buyLists = r.lists;
        var sel = $('buyListSel');
        var want = String(selectId || sel.value || '');
        sel.innerHTML = buyLists.map(function (l) {
          return '<option value="' + l.listId + '">' + esc(l.name) + '(' + l.rows.length + '銘柄)' + (l.closed ? ' ・ 検討終了' : '') + '</option>';
        }).join('');
        if (buyLists.some(function (l) { return String(l.listId) === want; })) sel.value = want;
        setStatus('buyListStatus', '');
        renderBuyList();
      } catch (e) {
        setStatus('buyListStatus', '一覧を読み込めませんでした: ' + e.message, true);
      }
    })();
    return buyListsReady;
  }

  function renderBuyList() {
    var id = $('buyListSel').value;
    var l = buyLists.filter(function (x) { return String(x.listId) === id; })[0];
    $('buyListSec').hidden = !l;   // まだ買っていない銘柄が無ければ、見出しごと出さない
    if (!l) return;
    $('buyListTable').innerHTML = '<thead><tr><th>コード</th><th>銘柄</th><th>行動</th><th class="num-col">株数</th>' +
      '<th class="num-col">買値</th><th class="num-col">買う額</th><th class="num-col">損切り価格</th><th>理由・条件</th><th>判断</th></tr></thead><tbody>' +
      l.rows.map(function (r) {
        var o = r.order || {};
        return '<tr' + (r.action === 'PASS' ? ' class="pass"' : '') + '><td class="code" data-label="コード">' + esc(short(r.code)) + '</td>' +
          '<td class="name" data-label="銘柄" title="' + esc(r.name || '') + '">' + esc(r.name || '') + '</td>' +
          '<td data-label="行動"><span class="act ' + r.action + '">' + esc(LABELS.action[r.action] || '—') + '</span></td>' +
          '<td class="num-col key" data-label="株数">' + (o.shares ? num(o.shares) + '株' : '—') + '</td>' +
          '<td class="num-col key" data-label="買値">' + yenPrice(o.price) + '</td>' +
          '<td class="num-col" data-label="買う額">' + (o.yen ? yen(o.yen) + '円' : '—') + '</td>' +
          '<td class="num-col" data-label="損切り価格">' + yenStop(o.stopPrice) +
            (o.stopPct !== null && o.stopPct !== undefined ? '(−' + o.stopPct + '%)' : '') + '</td>' +
          '<td class="wrap why" data-label="理由・条件">' + esc(r.reasonText) +
            (r.conditions ? '<div class="cond">' + esc(r.conditions) + '</div>' : '') +
            (r.sizeNote && !o.noteIsTemplate ? '<div class="cond">サイズ: ' + esc(r.sizeNote) + '</div>' : '') + '</td>' +
          '<td data-label="判断"><button class="link" type="button" data-goto-card="' + r.decisionId + ':' + esc(r.code) +
            '" title="この判断のカードへ">#' + r.decisionId + '</button> ' + esc(r.decisionDate.slice(5)) + '</td></tr>';
      }).join('') + '</tbody>' +
      (l.buyCount ? '<tfoot><tr><td colspan="5">買う額の合計(' + l.buyCount + '銘柄' +
        (l.unknownYen ? '。金額の無い ' + l.unknownYen + '銘柄を除く' : '') + ')</td>' +
        '<td class="num-col">' + yen(l.totalYen) + '円</td><td colspan="3"></td></tr></tfoot>' : '');
  }

  /** 表の #番号 から、下の判断のカードへ送る。絞り込みで出ていなければ、その銘柄で絞り直す */
  async function gotoCard(id, code) {
    var find = function () { return document.querySelector('.dentry[data-id="' + id + '"]'); };
    if (diaryView !== 'stock') setDiaryView('stock');   // 日付ごとでは、同じ文の銘柄がまとまっていて1件ずつの行が無い
    if (!find()) {
      $('decisionAction').value = '';
      fillDecisionCodes();
      setCodeSelect($('decisionFilter'), code);
      await loadDecisions();
    }
    var card = find();
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /** カードの見出しの下に出す、株数・買値・損切り価格 */
  function orderHtml(o) {
    if (!o) return '';
    var parts = [];
    if (o.shares) {
      parts.push('<span class="key">' + num(o.shares) + '株' + (o.price ? ' × ' + yenPrice(o.price) : '') + '</span>' +
        (o.yen ? '<span>買う額 ' + yen(o.yen) + '円</span>' : ''));
    }
    if (o.stopPct !== null) parts.push('<span>損切り ' + (o.stopPrice ? yenStop(o.stopPrice) + '(−' + o.stopPct + '%)' : o.stopPct + '%下') + '</span>');
    return '<div class="dorder">' + parts.join('') + '</div>';
  }

  var decisionCache = [];
  var decisionPnl = {};          // 銘柄 → いまの含み損益と、売った約定ごとの損益
  async function loadDecisions() {
    var qs = [];
    var code = $('decisionFilter').value;
    var act = $('decisionAction').value;
    if (code) qs.push('code=' + encodeURIComponent(code));
    if (act) qs.push('latestAction=' + encodeURIComponent(act));
    setStatus('decisionListStatus', '読み込み中…');
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/decisions' + (qs.length ? '?' + qs.join('&') : ''));
      decisionCache = r.rows;
      decisionPnl = r.pnl || {};
      decisionTrades = r.trades || {};
      var codes = {};
      r.rows.forEach(function (d) { codes[d.code] = 1; });
      setStatus('decisionListStatus', r.count + '件(' + Object.keys(codes).length + '銘柄)');
      renderDecisions(r.rows);
    } catch (e) {
      setStatus('decisionListStatus', e.message, true);
    }
  }

  //------------------------------------------------------------------ 判断を日記のように読む
  /*
   * 銘柄ごと: 銘柄の見出し(保有と損益は見出しに1回だけ)の下に、書き込みと売買を新しい順に並べる。
   * 日付ごと: 日付の見出しの下に銘柄と本文。同じ日に同じ文を書いた銘柄は1つにまとめる。
   * 見出しは画面の上に残る。判断したときの値動き・分類・操作は「詳しく」を押したときだけ出す。
   */
  var WD = ['日', '月', '火', '水', '木', '金', '土'];
  var diaryView = 'stock';
  try { if (localStorage.getItem('journal.diaryView') === 'date') diaryView = 'date'; } catch (e) { /* noop */ }
  var decisionTrades = {};       // 銘柄 → 約定 [{d, side, sideRaw, kind, qty, price}]
  var openDetail = {};           // 「詳しく」を開いている判断

  function wdOf(d) { return WD[new Date(d + 'T00:00:00Z').getUTCDay()]; }
  function mdOf(d) { return (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)); }
  /** 今年でない日付には年を付ける */
  function yearOf(d) { return d.slice(0, 4) === meta.today.slice(0, 4) ? '' : d.slice(0, 4) + '年'; }

  /** 詳しく: 株数と損切り、判断したときの値動きとその後、選んだ項目、訂正前の文、操作 */
  function detailHtml(d) {
    var chips = '';
    function chip(k, v) { chips += '<span class="dchip">' + k + '：' + v + '</span>'; }
    if (d.reasonCat) chip('理由の分類', esc(LABELS.reason[d.reasonCat] || d.reasonCat));
    if (d.ideaSource) chip('情報源', esc(LABELS.source[d.ideaSource]));
    if (d.confidence) chip('確信度', d.confidence + '/5');
    if (d.emotion) chip('状態', esc(d.emotion));
    if (d.expectRetPct !== null || d.horizonWeeks !== null) {
      chip('想定', (d.expectRetPct !== null ? d.expectRetPct + '%' : '—') + (d.horizonWeeks !== null ? ' / ' + d.horizonWeeks + '週' : ''));
    }
    // 損切りと株数は上の行に出す。書き足しのあるサイズの考えだけ、ここにも出す
    var o = d.order;
    if (d.plannedStopPct !== null && !(o && o.stopPct !== null)) chip('損切り', d.plannedStopPct + '%下');
    if (d.sizeNote && !(o && o.noteIsTemplate)) chip('サイズ', esc(d.sizeNote));
    var e = d.eval;
    function after(label, ret, topix) {
      return '<span>' + label + ' ' + (ret === null || ret === undefined ? '<span class="pending">まだ</span>'
        : signed(ret, 1, '%') + '(TOPIX ' + signed(topix, 1, '%') + ')') + '</span>';
    }
    var old = '';
    var seen = {};
    for (var p = d; p && p.supersedesId && !seen[p.supersedesId];) {
      seen[p.supersedesId] = 1;
      p = decisionCache.filter(function (x) { return x.decisionId === p.supersedesId; })[0];
      if (p) old += '<div class="dt-old"><span class="pending">訂正前 #' + p.decisionId + '(' + esc(mdOf(p.decisionDate)) + ')</span> ' + esc(p.reasonText) + '</div>';
    }
    return '<div class="dt">' + orderHtml(o) +
      '<div class="dt-row">' +
      (e.baseDate ? '<span>' + esc(mdOf(e.baseDate)) + ' の終値 ' + num(e.baseClose, e.baseClose % 1 ? 1 : 0) + '円</span>' : '') +
      '<span>前の20日 ' + signed(e.ret20Pre, 1, '%') + '</span>' +
      '<span>高値から ' + signed(e.dd250, 1, '%') + '</span>' +
      '<span>日次ボラ ' + (e.vol20 === null ? '—' : num(e.vol20, 1) + '%') + '</span>' +
      '<span>売買代金 ' + (e.turnover20 === null ? '—' : num(e.turnover20, 1) + '億円/日') + '</span></div>' +
      '<div class="dt-row">' + after('その後の20日', e.ret20, e.topix20) + after('その後の60日', e.ret60, e.topix60) + '</div>' +
      (chips ? '<div class="dt-row">' + chips + '</div>' : '') + old +
      '<div class="dactions">' +
      '<button class="link" type="button" data-supersede="' + d.decisionId + '">' + (d.canEdit ? '直す' : '訂正する') + '</button>' +
      (d.hasSnapshot ? '<button class="link" type="button" data-snap="' + d.decisionId + '">判断時の値</button>' : '') +
      '<button class="link" type="button" data-review="' + d.decisionId + '">振り返りを書く</button>' +
      '<button class="link" type="button" data-q-add="decision:' + d.decisionId + ':' + esc(d.code) + '">調べたいことを追加</button>' +
      qLinkHtml('decision', d.decisionId) + '<span class="pending">#' + d.decisionId + (d.lateEntry ? ' ・ 後から記録' : '') + '</span></div>' +
      '<div class="snap-slot"></div><div class="review-slot"></div></div>';
  }

  /** 本文。行動は選んだときだけ小さく出す */
  function bodyHtml(d) {
    return '<div class="diary">' + (d.action ? '<span class="dact">' + esc(LABELS.action[d.action]) + '</span>' : '') + esc(d.reasonText) + '</div>' +
      (d.conditions ? '<div class="diary sub">' + esc(d.conditions) + '</div>' : '') +
      d.reviews.map(function (v) {
        return '<div class="review"><span class="verdict">' + esc(mdOf(v.reviewDate)) + ' 振り返り: ' + esc(LABELS.verdict[v.reasonVerdict] || '') + '</span>' +
          esc(v.outcomeNote || '') + (v.lesson ? '<br><span class="pending">教訓: </span>' + esc(v.lesson) : '') + '</div>';
      }).join('');
  }
  function moreBtn(d) {
    var on = !!openDetail[d.decisionId];
    return '<button class="link dmore" type="button" data-detail="' + d.decisionId + '" aria-expanded="' + on + '">' + (on ? '閉じる' : '詳しく') + '</button>';
  }
  function detailSlot(d) { return '<div class="dt-slot">' + (openDetail[d.decisionId] ? detailHtml(d) : '') + '</div>'; }

  /** 銘柄の見出しの右: 持っていれば 株数・平均取得単価 → 終値・損益率。持っていなければ売却の損益 */
  function heldHtml(p) {
    var price = function (v) { return num(v, v % 1 ? 1 : 0) + '円'; };
    if (p && p.held) {
      var h = p.held;
      return '<span>' + num(h.qty) + '株　' + price(h.cost / h.qty) + (h.close === null ? '' : ' → ' + price(h.close)) + '</span>' +
        (h.pnlPct === null ? '' : '<b title="' + esc(h.closeDate || '') + ' の終値で計算">' + signed(h.pnlPct, 1, '%') + '</b>');
    }
    if (p && p.sells.length) return '<span>売却の損益 ' + signed(p.realizedTotal, 0, '円') + (p.realizedUnknown ? '(不明 ' + p.realizedUnknown + '回を除く)' : '') + '</span>';
    return '<span>持っていない</span>';
  }

  function tradeRow(t) {
    return '<div class="dentry trade"><div class="dday"><b>' + mdOf(t.d) + '</b> <span>' + wdOf(t.d) + (yearOf(t.d) ? ' ' + yearOf(t.d) : '') + '</span></div>' +
      '<div>' + num(t.qty) + '株 ' + (t.kind === 'CASH' ? (t.side === 'B' ? '買い' : '売り') : esc(LABELS.kind[t.kind] + ' ' + (t.sideRaw || ''))) +
      ' ' + num(t.price, t.price % 1 ? 1 : 0) + '円</div></div>';
  }

  function renderByStock(rows) {
    var by = {};
    var order = [];
    rows.forEach(function (d) {
      if (!by[d.code]) { by[d.code] = { code: d.code, name: d.name || '', items: [], last: '', lastId: 0 }; order.push(d.code); }
      var g = by[d.code];
      g.items.push(d);
      if (d.decisionDate > g.last || (d.decisionDate === g.last && d.decisionId > g.lastId)) { g.last = d.decisionDate; g.lastId = d.decisionId; }
    });
    order.sort(function (a, b) { return by[a].last < by[b].last ? 1 : by[a].last > by[b].last ? -1 : by[b].lastId - by[a].lastId; });
    $('diaryNav').innerHTML = order.map(function (c) {
      return '<button type="button" data-jump="c' + esc(c) + '"><span>' + esc(by[c].name || short(c)) + '</span><small>' + mdOf(by[c].last) + '</small></button>';
    }).join('');
    return order.map(function (c) {
      var g = by[c];
      var list = g.items.map(function (d) {
        return { d: d.decisionDate, k: 1, id: d.decisionId, h: '<div class="dentry" data-id="' + d.decisionId + '"><div class="dday"><b>' + mdOf(d.decisionDate) + '</b> <span>' +
          wdOf(d.decisionDate) + (yearOf(d.decisionDate) ? ' ' + yearOf(d.decisionDate) : '') + '</span></div><div class="dcol">' + bodyHtml(d) + detailSlot(d) + '</div>' + moreBtn(d) + '</div>' };
      }).concat((decisionTrades[c] || []).map(function (t) { return { d: t.d, k: 0, id: 0, h: tradeRow(t) }; }));
      list.sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : b.k - a.k || b.id - a.id; });
      return '<section class="dsect" data-key="c' + esc(c) + '"><div class="dtitle"><h3>' + esc(g.name || short(c)) + '</h3>' +
        '<a class="dcode" href="' + BASE_PATH + '/stockchart?code=' + encodeURIComponent(short(c)) + '" target="stockchart" title="個別チャートを開く">' + esc(short(c)) + '</a>' +
        '<span class="spacer"></span>' + heldHtml(decisionPnl[c]) + '</div>' + list.map(function (x) { return x.h; }).join('') + '</section>';
    }).join('');
  }

  function renderByDate(rows) {
    var by = {};
    rows.forEach(function (d) { (by[d.decisionDate] = by[d.decisionDate] || []).push(d); });
    var days = Object.keys(by).sort().reverse();
    $('diaryNav').innerHTML = days.map(function (d) {
      return '<button type="button" data-jump="d' + d + '"><span>' + (yearOf(d) ? yearOf(d) : '') + mdOf(d) + '(' + wdOf(d) + ')</span><small>' + by[d].length + '件</small></button>';
    }).join('');
    return days.map(function (day) {
      var groups = [];
      var idx = {};
      by[day].slice().sort(function (a, b) { return b.decisionId - a.decisionId; }).forEach(function (d) {
        var key = JSON.stringify([d.reasonText, d.conditions, d.action]);
        if (idx[key] === undefined) { idx[key] = groups.length; groups.push([]); }
        groups[idx[key]].push(d);
      });
      return '<section class="dsect" data-key="d' + day + '"><div class="dtitle"><h3 class="big">' + mdOf(day) + '</h3><span>' + wdOf(day) + '曜日' +
        (yearOf(day) ? ' ・ ' + yearOf(day) : '') + '</span></div>' + groups.map(function (g) {
          var d = g[0];
          var names = g.map(function (x) {
            return '<button type="button" class="dname" data-goto-stock="' + esc(x.code) + '" title="この銘柄の書き込みを見る">' + esc(x.name || short(x.code)) + '</button>';
          }).join('<span class="dsep">、</span>');
          return '<div class="dentry bydate" data-id="' + d.decisionId + '"><div class="dcol"><h4' + (g.length > 1 ? ' class="many"' : '') + '>' + names + '</h4>' + bodyHtml(d) +
            (g.length === 1 ? detailSlot(d) : '') + '</div>' + (g.length === 1 ? moreBtn(d) : '') + '</div>';
        }).join('') + '</section>';
    }).join('');
  }

  function renderDecisions(all) {
    Array.prototype.forEach.call(document.querySelectorAll('#diaryView .seg-btn'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.view === diaryView));
    });
    var rows = all.filter(function (d) { return !d.superseded; });   // 訂正前の文は、訂正した行の「詳しく」に出す
    if (!rows.length) {
      $('diaryNav').innerHTML = '';
      $('decisionList').innerHTML = '<p class="empty">まだ判断の記録がありません。</p>';
      return;
    }
    $('decisionList').innerHTML = diaryView === 'date' ? renderByDate(rows) : renderByStock(rows);
  }

  function setDiaryView(v) {
    diaryView = v;
    try { localStorage.setItem('journal.diaryView', v); } catch (e) { /* noop */ }
    renderDecisions(decisionCache);
  }
  /** 見出しは上部バーの下に止まるので、その高さを CSS に渡す(幅が狭いと上部バーは2行以上になる) */
  function syncTopbar() {
    document.documentElement.style.setProperty('--topbar-h', document.querySelector('.topbar').offsetHeight + 'px');
  }
  function jumpTo(key) {
    var el = $('decisionList').querySelector('[data-key="' + key + '"]');
    if (el) el.scrollIntoView({ block: 'start' });
  }
  function toggleDetail(btn, id) {
    var d = decisionCache.filter(function (x) { return x.decisionId === id; })[0];
    if (!d) return;
    openDetail[id] = !openDetail[id];
    btn.closest('.dentry').querySelector('.dt-slot').innerHTML = openDetail[id] ? detailHtml(d) : '';
    btn.textContent = openDetail[id] ? '閉じる' : '詳しく';
    btn.setAttribute('aria-expanded', String(openDetail[id]));
  }

  //------------------------------------------------------------------ 判断時の値(損失回避チェックから記録したとき)
  var SYM = { good: '◎', ok: '〇', bad: '×', na: '-' };
  var ANSWER_LABEL = { 'P-SEMI': '半導体の銘柄数', 'S-SIZE': 'この株数で買うか', 'S-STOP': '損切り' };

  async function toggleSnapshot(card, id) {
    var slot = card.querySelector('.snap-slot');
    if (slot.innerHTML) { slot.innerHTML = ''; return; }
    slot.innerHTML = '<div class="snap"><span class="pending">読み込み中…</span></div>';
    try {
      var p = await api('GET', BASE_PATH + '/api/journal/decisions/' + id + '/snapshot');
      slot.innerHTML = snapshotHtml(p);
    } catch (e) {
      slot.innerHTML = '<div class="snap"><span class="status error">' + esc(e.message) + '</span></div>';
    }
  }

  function symItems(items) {
    return items.map(function (it) {
      return '<span class="snap-item" title="' + esc(it.warn || '') + '"><span class="snap-no">' + esc(it.id || it.no) + '</span>' +
        esc(it.label) + ' <span class="sym-' + esc(it.level) + '">' + (SYM[it.level] || '-') + '</span>' +
        (it.warn ? '<span class="sym-warn">⚠</span>' : '') + '</span>';
    }).join('');
  }

  function snapshotHtml(p) {
    var c = p.check || {};
    var stopAns = c.answers ? c.answers['S-STOP'] : null;
    var h = '<div class="snap">';
    h += '<div class="snap-head">株価 ' + esc(c.asOf || '—') + ' 時点(終値 ' + num(c.lastClose, c.lastClose % 1 ? 1 : 0) + '円)' +
      (p.list ? ' ・ リスト「' + esc(p.list.name) + '」' : '') + (p.run ? ' ・ チェックの記録 #' + p.run.runId : '') +
      ' ・ 記録 ' + esc((p.savedAt || '').slice(0, 10)) + '</div>';

    // 赤信号
    h += '<div class="snap-row"><span class="snap-k">赤信号</span>' + (c.flags || []).map(function (f) {
      return '<span class="snap-flag' + (f.hit ? ' hit' : '') + '">' + esc(f.label) + (f.hit ? ' 要確認' : ' -') + '</span>';
    }).join('') + (c.excluded ? '<span class="snap-flag hit">「外す」にした</span>' : '') + '</div>';

    // 金額と損切り価格
    var buyTxt = num(c.buy, c.buy % 1 ? 1 : 0) + '円' + (c.buyIsDefault ? '(終値)' : '(指定)');
    h += '<div class="snap-row"><span class="snap-k">損切り価格</span>' +
      '<span>買値 ' + buyTxt + (c.shares ? ' × ' + num(c.shares) + '株 = ' + num(Math.round(c.yen || 0), 0) + '円' : '') + '</span>' +
      (c.stops || []).map(function (s) {
        var chosen = stopAns === s.pct + '%';
        return '<span class="snap-stop' + (chosen ? ' chosen' : '') + '">' + s.pct + '%: ' + num(s.price, s.price % 1 ? 1 : 0) + '円' +
          (s.lossYen != null ? '(損失 ' + num(Math.round(s.lossYen), 0) + '円)' : '') + (chosen ? ' ← 選んだ' : '') + '</span>';
      }).join('') + (stopAns === '置かない' ? '<span class="snap-stop chosen">損切りは置かない</span>' : '') + '</div>';

    h += '<div class="snap-row"><span class="snap-k">値動き</span>' +
      '<span>ふつうの1週の動き ' + (c.vol13 != null ? num(c.vol13, 1) + '%' : '—') + '</span>' +
      '<span>高値から ' + signed(c.dd250, 1, '%') + '</span><span>20営業日 ' + signed(c.ret20d, 1, '%') + '</span>' +
      '<span>下方修正 ' + (c.downRevisions && c.downRevisions.length ? c.downRevisions.map(function (r) { return esc(r.discDate); }).join('、') : 'なし') + '</span></div>';

    // F・T
    var f = p.F && p.F.items ? p.F.items : [];
    ['F1', 'F2', 'F3'].forEach(function (g) {
      var its = f.filter(function (it) { return it.group === g; });
      if (its.length) h += '<div class="snap-row"><span class="snap-k">' + g + ' ' + ({ F1: '成長', F2: '割安', F3: '収益・財務' })[g] + '</span>' + symItems(its) + '</div>';
    });
    if (p.T && p.T.items) h += '<div class="snap-row"><span class="snap-k">T 値動き・需給</span>' + symItems(p.T.items) + '</div>';

    // 答え
    var ans = c.answers || {};
    var flagLabel = {};
    (c.flags || []).forEach(function (fl) { flagLabel['R-' + fl.key] = fl.label; });
    var keys = Object.keys(ans).filter(function (k) { return k !== 'R-OUT'; });
    if (keys.length) {
      h += '<div class="snap-row"><span class="snap-k">チェックの答え</span><span class="snap-answers">' + keys.map(function (k) {
        var q = k.replace(/^ALL:/, '');
        return '<span>' + esc(ANSWER_LABEL[q] || flagLabel[q] || q) + ': ' + esc(ans[k]) + '</span>';
      }).join('') + '</span></div>';
    }
    h += '<div class="snap-note">⚠ にマウスを重ねると注意の中身が出ます。値は記録した時点のもので、その後の決算・株価では変わりません。</div>';
    return h + '</div>';
  }

  function openReviewForm(card, id) {
    var slot = card.querySelector('.review-slot');
    if (slot.innerHTML) { slot.innerHTML = ''; return; }
    slot.innerHTML = '<form class="review-form card"><div class="grid">' +
      '<label class="field-label">振り返りの日<input type="date" name="reviewDate" value="' + meta.today + '" max="' + meta.today + '"></label>' +
      '<label class="field-label">理由は当たっていたか(値動きの結果とは分けて)<select name="reasonVerdict">' +
      meta.verdicts.map(function (v) { return '<option value="' + v + '">' + esc(LABELS.verdict[v]) + '</option>'; }).join('') +
      '</select></label></div>' +
      '<label class="field-label">結果<textarea name="outcomeNote" rows="2"></textarea></label>' +
      '<label class="field-label">教訓<textarea name="lesson" rows="2"></textarea></label>' +
      '<div class="submit-row"><button class="btn primary" type="submit">振り返りを記録</button><span class="status"></span></div></form>';
    var form = slot.querySelector('form');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var st = form.querySelector('.status');
      st.textContent = '保存中…';
      try {
        await api('POST', BASE_PATH + '/api/journal/decisions/' + id + '/reviews', formData(form));
        flash('振り返りを記録しました');
        loadDecisions();
      } catch (e) {
        st.textContent = e.message;
        st.className = 'status error';
      }
    });
  }

  function startSupersede(id) {
    var d = decisionCache.filter(function (x) { return x.decisionId === id; })[0];
    if (!d) return;
    var f = $('decisionForm');
    f.elements.decisionDate.value = d.decisionDate;
    f.elements.code.value = short(d.code);
    f.elements.code.dispatchEvent(new Event('blur'));
    f.elements.action.value = d.action || '';
    f.elements.reasonCat.value = d.reasonCat || '';
    f.elements.ideaSource.value = d.ideaSource || '';
    f.elements.reasonText.value = d.reasonText;
    f.elements.invalidation.value = d.invalidation || '';
    f.elements.expectRetPct.value = d.expectRetPct === null ? '' : d.expectRetPct;
    f.elements.horizonWeeks.value = d.horizonWeeks === null ? '' : d.horizonWeeks;
    f.elements.plannedStopPct.value = d.plannedStopPct === null ? '' : d.plannedStopPct;
    f.elements.sizeNote.value = d.sizeNote || '';
    Array.prototype.forEach.call(f.querySelectorAll('input[name="confidence"]'), function (r) {
      r.checked = Number(r.value) === d.confidence;
    });
    var em = (d.emotion || '').split(',');
    document.querySelectorAll('#emotionChips .chip').forEach(function (b) {
      b.setAttribute('aria-pressed', em.indexOf(b.dataset.emotion) >= 0 ? 'true' : 'false');
    });
    // 任意の項目に値があれば「その他の項目」を開く
    $('decisionMore').open = !!(d.action || d.reasonCat || d.invalidation || d.ideaSource || d.expectRetPct !== null || d.horizonWeeks !== null || d.plannedStopPct !== null ||
      d.sizeNote || d.confidence || d.emotion);
    setSupersede(d);
    f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  //================================================================== メモ
  function initNoteForm() {
    var f = $('noteForm');
    fillSelect(f.elements.ideaSource, meta.sources, LABELS.source, true);
    f.elements.noteDate.value = meta.today;
    f.elements.noteDate.max = meta.today;
    $('workDir').textContent = meta.workDir;
    $('noteImages').addEventListener('change', onPickImages);
    f.addEventListener('submit', submitNote);
    $('noteCancel').addEventListener('click', resetNoteForm);
  }

  function resetNoteForm() {
    var f = $('noteForm');
    f.reset();
    f.elements.noteDate.value = meta.today;
    pendingImages = [];
    renderThumbs();
    pendingQ.note = [];
    renderPendingQ('note');
    editingNoteId = null;
    $('noteEditBanner').hidden = true;
    $('noteCancel').hidden = true;
    $('noteSubmit').textContent = 'メモを保存';
  }

  /** 写真を長辺1600pxのJPEGに縮める。canvas で描き直すので EXIF(位置情報など)は残らない */
  function resizeImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 1600;
        var w = img.naturalWidth;
        var h = img.naturalHeight;
        var s = Math.min(1, max / Math.max(w, h));
        var cw = Math.round(w * s);
        var ch = Math.round(h * s);
        var canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        URL.revokeObjectURL(url);
        var dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        var b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        resolve({
          fileName: file.name.replace(/\.(heic|heif|png|jpe?g)$/i, '') + '.jpg',
          dataBase64: b64, width: cw, height: ch, preview: dataUrl,
          bytes: Math.floor(b64.length * 3 / 4)
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error(file.name + ' を読めませんでした' +
          (/hei[cf]$/i.test(file.name) ? '(HEIC は Safari なら読めます。または写真を JPEG で共有してください)' : '')));
      };
      img.src = url;
    });
  }

  async function onPickImages(ev) {
    var files = Array.prototype.slice.call(ev.target.files || []);
    setStatus('noteStatus', files.length ? '写真を縮小中…' : '');
    for (var i = 0; i < files.length; i++) {
      try {
        pendingImages.push(await resizeImage(files[i]));
      } catch (e) {
        flash(e.message, true);
      }
    }
    ev.target.value = '';
    setStatus('noteStatus', '');
    renderThumbs();
  }

  function renderThumbs() {
    $('noteThumbs').innerHTML = pendingImages.map(function (p, i) {
      return '<div class="thumb"><img src="' + p.preview + '" alt=""><button class="btn" type="button" data-unpick="' + i +
        '" title="外す">×</button><span class="sz">' + p.width + '×' + p.height + ' ・ ' + Math.round(p.bytes / 1024) + 'KB</span></div>';
    }).join('');
  }

  async function submitNote(ev) {
    ev.preventDefault();
    var f = ev.target;
    var d = formData(f);
    d.images = pendingImages.map(function (p) {
      return { fileName: p.fileName, dataBase64: p.dataBase64, width: p.width, height: p.height };
    });
    d.questions = pendingQ.note.slice();
    setStatus('noteStatus', '保存中…');
    try {
      if (editingNoteId) {
        var u = await api('PUT', BASE_PATH + '/api/journal/notes/' + editingNoteId, d);
        flash('メモ #' + editingNoteId + ' を更新しました' + (u.questionIds.length ? '(調べたいこと ' + u.questionIds.length + '件)' : ''));
      } else {
        var r = await api('POST', BASE_PATH + '/api/journal/notes', d);
        flash('メモ #' + r.noteId + ' を保存しました' + (r.questionIds.length ? '(調べたいこと ' + r.questionIds.length + '件)' : ''));
      }
      if (d.questions.length) { refreshQuestionMeta(); loaded.questions = false; }
      loaded.positions = false;
      pendingQ.note = [];
      renderPendingQ('note');
      setStatus('noteStatus', '');
      resetNoteForm();
      loadNotes();
      refreshCodeOptions();
    } catch (e) {
      setStatus('noteStatus', e.message, true);
    }
  }

  var noteCache = [];
  async function loadNotes() {
    var q = $('noteQ').value.trim();
    var code = $('noteCode').value;
    var qs = [];
    if (q) qs.push('q=' + encodeURIComponent(q));
    if (code) qs.push('code=' + encodeURIComponent(code));
    setStatus('noteListStatus', '読み込み中…');
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/notes' + (qs.length ? '?' + qs.join('&') : ''));
      noteCache = r.rows;
      setStatus('noteListStatus', r.count + '件');
      renderNotes(r.rows);
    } catch (e) {
      setStatus('noteListStatus', e.message, true);
    }
  }

  function renderNotes(rows) {
    if (!rows.length) {
      $('noteList').innerHTML = '<p class="empty">メモはまだありません。</p>';
      return;
    }
    var prev = null;
    $('noteList').innerHTML = rows.map(function (n) {
      // 日付の見出しは、日が変わったときだけ出す
      var head = n.noteDate === prev ? '' : '<div class="dtitle"><h3 class="big">' + mdOf(n.noteDate) + '</h3><span>' + wdOf(n.noteDate) + '曜日' +
        (yearOf(n.noteDate) ? ' ・ ' + yearOf(n.noteDate) : '') + '</span></div>';
      prev = n.noteDate;
      return head + '<div class="nentry" data-note="' + n.noteId + '">' +
        (n.body ? '<div class="diary">' + esc(n.body) + '</div>' : '') +
        (n.images.length ? '<div class="nimgs">' + n.images.map(function (im) {
          return '<div class="nimg"><a href="' + BASE_PATH + '/api/journal/images/' + im.imageId + '" target="_blank" rel="noopener">' +
            '<img loading="lazy" src="' + BASE_PATH + '/api/journal/images/' + im.imageId + '" alt="写真 #' + im.imageId + '"></a>' +
            '<textarea rows="3" data-trans="' + im.imageId + '" placeholder="文字起こし(未)">' + esc(im.transcription || '') + '</textarea>' +
            '<div class="row"><button class="link" type="button" data-save-trans="' + im.imageId + '">文字起こしを保存</button>' +
            '<button class="link" type="button" data-del-img="' + im.imageId + '">写真を削除</button>' +
            '<span>#' + im.imageId + (im.transcribedAt ? '' : ' ・ 未') + '</span></div></div>';
        }).join('') + '</div>' : '') +
        '<div class="dactions">' +
        (n.codes.length ? '<span class="pending">' + n.codes.map(function (c) { return esc(short(c)); }).join(', ') + '</span>' : '') +
        (n.ideaSource ? '<span class="pending">' + esc(LABELS.source[n.ideaSource]) + '</span>' : '') +
        '<button class="link" type="button" data-edit-note="' + n.noteId + '">編集</button>' +
        '<button class="link" type="button" data-q-add="note:' + n.noteId + ':' + esc(n.codes.join(',')) + '">調べたいことを追加</button>' +
        qLinkHtml('note', n.noteId) +
        '<button class="link" type="button" data-del-note="' + n.noteId + '">削除</button></div></div>';
    }).join('');
  }

  function startEditNote(id) {
    var n = noteCache.filter(function (x) { return x.noteId === id; })[0];
    if (!n) return;
    var f = $('noteForm');
    f.elements.noteDate.value = n.noteDate;
    f.elements.codes.value = n.codes.map(short).join(', ');
    f.elements.ideaSource.value = n.ideaSource || '';
    f.elements.body.value = n.body;
    pendingImages = [];
    renderThumbs();
    editingNoteId = id;
    var b = $('noteEditBanner');
    b.hidden = false;
    b.textContent = 'メモ #' + id + ' を編集中。写真を選ぶと追加されます(既存の写真は下の一覧で削除できます)。';
    $('noteCancel').hidden = false;
    $('noteSubmit').textContent = 'メモを更新';
    f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  //================================================================== 調べたいこと
  function qLinkHtml(kind, id) {
    var list = qLinks.filter(function (x) { return kind === 'decision' ? x.decisionId === id : x.noteId === id; });
    if (!list.length) return '';
    var open = list.filter(function (x) { return x.open; }).length;
    return '<button class="link" type="button" data-q-filter="' + kind + ':' + id + '">調べたいこと ' + list.length + '件' +
      (open ? '(未完了 ' + open + ')' : '') + '</button>';
  }

  async function refreshQuestionMeta() {
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/questions/links');
      qLinks = r.rows;
      var badge = $('qBadge');
      badge.textContent = r.openCount;
      badge.hidden = r.openCount === 0;
      if (decisionCache.length) renderDecisions(decisionCache);
      if (noteCache.length) renderNotes(noteCache);
    } catch (e) {
      // 表がまだ無い(ddl/50 未適用)ときも他の画面は動かす
      $('qBadge').hidden = true;
    }
  }

  function addPendingQ(kind) {
    var box = document.querySelector('[data-qinline="' + kind + '"]');
    var text = box.querySelector('.qinline-text');
    var v = text.value.trim();
    if (!v) {
      flash('調べたいことを入力してから「追加」を押してください', true);
      text.focus();
      return;
    }
    pendingQ[kind].push({ question: v, assignee: box.querySelector('.qinline-assignee').value });
    text.value = '';
    renderPendingQ(kind);
    text.focus();
  }

  function renderPendingQ(kind) {
    var el = document.querySelector('[data-qinline-list="' + kind + '"]');
    el.innerHTML = pendingQ[kind].map(function (q, i) {
      return '<div class="qpending"><span class="qwho ' + q.assignee + '">' + esc(LABELS.assignee[q.assignee]) + '</span>' +
        '<span>' + esc(q.question) + '</span><span class="spacer"></span>' +
        '<button class="link" type="button" data-qinline-del="' + kind + ':' + i + '">外す</button></div>';
    }).join('');
  }

  function initQuestions() {
    document.querySelectorAll('.qinline-text').forEach(function (inp) {
      inp.addEventListener('keydown', function (ev) {
        // 日本語変換の確定の Enter で送信しない
        if (ev.key === 'Enter' && !ev.isComposing) {
          ev.preventDefault();
          addPendingQ(inp.closest('[data-qinline]').dataset.qinline);
        }
      });
    });
    var f = $('questionForm');
    f.elements.askedDate.value = meta.today;
    f.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var d = formData(f);
      if (qLinkCtx) {
        if (qLinkCtx.decisionId) d.decisionId = qLinkCtx.decisionId;
        if (qLinkCtx.noteId) d.noteId = qLinkCtx.noteId;
      }
      setStatus('questionStatus', '保存中…');
      try {
        var r = await api('POST', BASE_PATH + '/api/journal/questions', d);
        setStatus('questionStatus', '');
        flash('調べたいこと ' + r.no + ' を書き留めました');
        var cat = f.elements.categoryNo.value;
        f.reset();
        f.elements.categoryNo.value = cat;
        f.elements.askedDate.value = meta.today;
        setQLinkCtx(null);
        await reloadQuestions();
        showQuestion(r.questionId);
      } catch (e) {
        setStatus('questionStatus', e.message, true);
      }
    });
    fillSelect($('qStatusSel'), meta.questionStatuses, LABELS.qstatus, false);
    $('qStatusSel').insertAdjacentHTML('afterbegin', '<option value="" selected>今の状態: すべて</option>');
    ['qCategory', 'qStatusSel', 'qAssignee'].forEach(function (id) { $(id).onchange = renderQuestions; });
    $('qSearch').addEventListener('input', renderQuestions);
    $('importAnswersBtn').onclick = async function () {
      setStatus('answersStatus', '取込中…');
      try {
        var r = await api('POST', BASE_PATH + '/api/journal/questions/import-answers');
        setStatus('answersStatus', r.added + '件のコメント・結果を入れました' + (r.questions ? '(新しい調べたいこと ' + r.questions + '件)' : '') +
          (r.skipped ? '。もう入っている ' + r.skipped + '件は飛ばしました' : ''));
        reloadQuestions();
      } catch (e) { setStatus('answersStatus', e.message, true); }
    };
  }

  function setQLinkCtx(ctx) {
    qLinkCtx = ctx;
    var b = $('questionLinkBanner');
    if (!ctx) { b.hidden = true; return; }
    b.hidden = false;
    b.innerHTML = esc(ctx.label) + ' から出た問いとして書き留めます。 <button class="link" type="button" id="qLinkCancel">紐付けをやめる</button>';
    $('qLinkCancel').onclick = function () { setQLinkCtx(null); };
  }

  function setQFilter(ctx) {
    qFilterCtx = ctx;
    var b = $('qFilterBanner');
    if (!ctx) { b.hidden = true; } else {
      b.hidden = false;
      b.innerHTML = esc(ctx.label) + ' の問いだけ表示 <button class="link" type="button" id="qFilterClear">解除</button>';
      $('qFilterClear').onclick = function () { setQFilter(null); renderQuestions(); };
    }
  }

  /*
   * 判断と同じ読み方をする。銘柄名の位置に「調べたいこと」、本文の位置にコメントと結果が入る。
   * 調べたいことごと: カテゴリー → 調べたいこと → コメント(新しい順)。日付ごと: 日付 → コメント。
   * 番号(1 / 1-3 / 1-3-2)は DB に保存した番号で、並べ替えや絞り込みでは変わらない。
   * 「条件と表」は長いので、押したときに1件ずつ取りに行く。
   */
  var qData = { categories: [], questions: [] };
  var qView = 'question';
  try { if (localStorage.getItem('journal.questionView') === 'date') qView = 'date'; } catch (e) { /* noop */ }
  var qDetails = {};             // 取ってきた「条件と表」 logId → 文
  var qNavOpen = {};             // 目次で開いているカテゴリー。最初はすべて閉じておく
  var qOpen = {};                // 「条件と表」を開いている logId

  async function loadQuestions() {
    setStatus('questionListStatus', '読み込み中…');
    try {
      qData = await api('GET', BASE_PATH + '/api/journal/questions');
      qDetails = {};
      fillCategories();
      renderQuestions();
      await Promise.all(Object.keys(qOpen).map(function (id) { return openQDetail(Number(id)); }));
    } catch (e) {
      setStatus('questionListStatus', e.message, true);
      $('questionList').innerHTML = '';
      $('qNav').innerHTML = '';
    }
  }
  /** 書いたあとの取り直し。一覧、タブの件数、判断・メモの件数 */
  function reloadQuestions() { refreshQuestionMeta(); return loadQuestions(); }

  function categoryOptions() {
    return qData.categories.map(function (c) {
      return '<option value="' + c.categoryNo + '">' + c.categoryNo + ' ' + esc(c.name) + '</option>';
    }).join('');
  }
  function fillCategories() {
    var opts = categoryOptions();
    var a = $('qCategory'), b = $('questionForm').elements.categoryNo, av = a.value, bv = b.value;
    a.innerHTML = '<option value="">カテゴリー: すべて</option>' + opts;
    a.value = av;
    b.innerHTML = opts;
    var def = qData.categories.filter(function (c) { return c.isDefault; })[0];
    b.value = bv || (def ? def.categoryNo : '');
  }

  /** 番号の文字だけなら [1,3,2] の形。文なら null */
  function parseNo(s) {
    var v = s.normalize('NFKC').replace(/[‐−–—ー]/g, '-').trim();
    return /^\d+(-\d+){0,2}-?$/.test(v) ? v.split('-').filter(Boolean).map(Number) : null;
  }

  function filteredQuestions() {
    var cat = $('qCategory').value, st = $('qStatusSel').value, who = $('qAssignee').value, text = $('qSearch').value.trim();
    var no = text && parseNo(text);
    var words = no ? [] : text.toLowerCase().split(/\s+/).filter(Boolean);
    return qData.questions.filter(function (q) {
      if (qFilterCtx) return qFilterCtx.decisionId ? q.decisionId === qFilterCtx.decisionId : q.noteId === qFilterCtx.noteId;
      if (cat && String(q.categoryNo) !== cat) return false;
      if (st && q.status !== st) return false;
      if (who && q.assignee !== who) return false;
      if (no) return q.categoryNo === no[0] && (no.length < 2 || q.questionNo === no[1]);
      if (!words.length) return true;
      var hay = (q.question + ' ' + q.codes.map(short).join(' ') + ' ' + q.logs.map(function (l) { return l.body; }).join(' ')).toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) >= 0; });
    });
  }

  /** 状態の札。未着手は、結果の行(グレーの背景)が無いことで分かるので出さない */
  function qStatusHtml(st) { return st === 'OPEN' ? '' : '<span class="qstatus ' + st + '">' + esc(LABELS.qstatus[st]) + '</span>'; }

  /** コメント・結果の1件。byDate では日付の欄の代わりに、調べたいことを見出しに出す */
  function logHtml(l, q, byDate) {
    var open = qOpen[l.logId];
    return '<div class="dentry qlog' + (byDate ? ' bydate' : '') + (l.kind === 'RESULT' ? ' result' : '') + '" data-log="' + l.logId + '">' +
      (byDate ? '' : '<div class="dday">' + esc(yearOf(l.logDate)) + '<b>' + esc(mdOf(l.logDate)) + '</b>(' + wdOf(l.logDate) + ')<span class="qno" title="' + esc(l.no) + '">#' + l.logNo + '</span></div>') +
      '<div>' + (byDate ? '<h4><span class="dcode">' + esc(l.no) + '</span> <button class="dname" type="button" data-q-show="' + q.questionId + '">' + esc(q.question) + '</button></h4>' : '') +
      '<div class="diary">' + esc(l.body) + '</div>' +
      '<div class="qmeta">' + (l.status === 'DONE' ? '' : qStatusHtml(l.status)) +
      (l.hasDetail ? '<button class="link" type="button" data-q-detail="' + l.logId + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? '閉じる' : '条件と表') + '</button>' : '') +
      (l.ref ? '<span class="qref">' + refHtml(l.ref) + '</span>' : '') + '</div>' +
      '<div class="qdetail"' + (open ? '' : ' hidden') + '>' + (open && qDetails[l.logId] ? mdHtml(qDetails[l.logId]) : '') + '</div><div class="qslot"></div></div>' +
      (byDate ? '' : '<button class="link qedit dmore" type="button" data-q-editlog="' + l.logId + '">編集</button>') + '</div>';
  }

  function renderQuestions() {
    if (!meta) return;
    var rows = filteredQuestions();
    document.querySelectorAll('#qView [data-qview]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.qview === qView ? 'true' : 'false'); });
    setStatus('questionListStatus', rows.length + '件');
    var nav = '', h = '';
    if (qView === 'date') {
      var days = {};
      rows.forEach(function (q) { q.logs.forEach(function (l) { (days[l.logDate] = days[l.logDate] || []).push([l, q]); }); });
      Object.keys(days).sort().reverse().forEach(function (d) {
        nav += '<button type="button" data-qjump="qd' + d + '"><span>' + esc(yearOf(d) + mdOf(d)) + '(' + wdOf(d) + ')</span><small>' + days[d].length + '</small></button>';
        h += '<section class="dsect" id="qd' + d + '"><div class="dtitle"><h3 class="big">' + esc(yearOf(d) + mdOf(d)) + '(' + wdOf(d) + ')</h3></div>' +
          days[d].map(function (x) { return logHtml(x[0], x[1], true); }).join('') + '</section>';
      });
    } else {
      qData.categories.forEach(function (c) {
        var list = rows.filter(function (q) { return q.categoryNo === c.categoryNo; });
        // 絞り込んでいないときだけ、まだ何も入っていないカテゴリーも見せる
        if (!list.length && rows.length !== qData.questions.length) return;
        nav += '<button type="button" class="qnav-cat" data-qnav="' + c.categoryNo + '" aria-expanded="' + (qNavOpen[c.categoryNo] ? 'true' : 'false') + '">' +
          '<span>' + c.categoryNo + ' ' + esc(c.name) + '</span><small>' + list.length + '</small></button><div class="qnav-items"' + (qNavOpen[c.categoryNo] ? '' : ' hidden') + '>';
        h += '<div class="qcat"><h2><span class="qcat-no">' + c.categoryNo + '</span>' + esc(c.name) + '</h2></div>';
        list.forEach(function (q) {
          nav += '<button type="button" data-qjump="q' + q.questionId + '"><small>' + esc(q.no) + '</small><span>' + esc(q.question) + '</span></button>';
          var sub = [];
          if (q.codes.length) sub.push(q.codes.map(function (x) { return esc(short(x)); }).join(', '));
          if (q.parentNo) sub.push('もとの調査 <button class="link" type="button" data-q-showno="' + esc(q.parentNo) + '">' + esc(q.parentNo) + '</button>');
          if (q.decisionId) sub.push('判断 #' + q.decisionId + ' から');
          if (q.noteId) sub.push('メモ #' + q.noteId + ' から');
          if (q.assignee === 'CLAUDE' && (q.status === 'OPEN' || q.status === 'DOING')) sub.push('担当 Claude');
          h += '<section class="dsect" id="q' + q.questionId + '" data-qid="' + q.questionId + '"><div class="dtitle"><span class="dcode">' + esc(q.no) + '</span>' +
            '<h3>' + esc(q.question) + '</h3>' + qStatusHtml(q.status) + (sub.length ? '<span>' + sub.join(' ・ ') + '</span>' : '') +
            '<span class="qacts"><button class="link qedit" type="button" data-q-write="' + q.questionId + '">追加</button>' +
            '<button class="link qedit" type="button" data-q-edit="' + q.questionId + '">編集</button></span></div><div class="qslot"></div>' +
            q.logs.slice().reverse().map(function (l) { return logHtml(l, q, false); }).join('') + '</section>';
        });
        nav += '</div>';
      });
      h += '<div class="qcat-edit"><button class="link qedit" type="button" data-q-cats>カテゴリーの編集</button><div class="qslot"></div></div>';
    }
    $('qNav').innerHTML = nav;
    $('questionList').innerHTML = h || '<p class="empty">該当する調べたいことはありません。</p>';
  }

  function setQView(v) {
    qView = v;
    try { localStorage.setItem('journal.questionView', v); } catch (e) { /* noop */ }
    renderQuestions();
  }

  /** その調べたいことの場所へ送る。絞り込みで出ていなければ、絞り込みを外す */
  function showQuestion(id) {
    if (qView !== 'question') setQView('question');
    if (!$('q' + id)) {
      ['qCategory', 'qStatusSel', 'qAssignee', 'qSearch'].forEach(function (x) { $(x).value = ''; });
      setQFilter(null);
      renderQuestions();
    }
    if ($('q' + id)) $('q' + id).scrollIntoView({ block: 'start' });
  }

  function findQuestion(id) { return qData.questions.filter(function (q) { return q.questionId === id; })[0]; }
  function findLog(id) {
    var hit = null;
    qData.questions.forEach(function (q) { q.logs.forEach(function (l) { if (l.logId === id) hit = l; }); });
    return hit;
  }

  async function openQDetail(id) {
    var entry = document.querySelector('.qlog[data-log="' + id + '"]');
    if (!entry) return;
    var btn = entry.querySelector('[data-q-detail]'), box = entry.querySelector('.qdetail');
    qOpen[id] = 1;
    box.hidden = false;
    btn.textContent = '閉じる';
    btn.setAttribute('aria-expanded', 'true');
    if (!qDetails[id]) {
      box.textContent = '読み込み中…';
      try { qDetails[id] = (await api('GET', BASE_PATH + '/api/journal/question-logs/' + id + '/detail')).detail || ''; } catch (e) { box.textContent = e.message; return; }
    }
    box.innerHTML = mdHtml(qDetails[id]);
  }
  function toggleQDetail(btn, id) {
    if (!qOpen[id]) { openQDetail(id); return; }
    delete qOpen[id];
    btn.closest('.qlog').querySelector('.qdetail').hidden = true;
    btn.textContent = '条件と表';
    btn.setAttribute('aria-expanded', 'false');
  }

  /** 出典。1行に1つ。会話のURLは「元の会話」というリンクにする */
  function refHtml(ref) {
    return String(ref).split('\n').map(function (s) { return s.trim(); }).filter(Boolean).map(function (s) {
      if (!/^https?:\/\/\S+$/.test(s)) return esc(s);
      return '<a href="' + esc(s) + '" target="_blank" rel="noopener">' + (/^https:\/\/claude\.ai\/chat\//.test(s) ? '元の会話' : esc(s)) + '</a>';
    }).join(' ・ ');
  }

  /** 「条件と表」の書き方のうち、見出し・箇条書き・表・太字だけを形にする。ほかはそのままの文で出す */
  function mdHtml(text) {
    function inl(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>'); }
    function cells(s) { return s.trim().replace(/^\||\|$/g, '').split('|').map(function (x) { return x.trim(); }); }
    var lines = String(text).replace(/\r/g, '').split('\n'), h = '', i = 0;
    while (i < lines.length) {
      var s = lines[i], m;
      if (!s.trim()) { i++; continue; }
      if ((m = /^#{1,6}\s+(.*)/.exec(s))) { h += '<h5>' + inl(m[1]) + '</h5>'; i++; continue; }
      if (/^\s*\|/.test(s) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].indexOf('-') >= 0) {
        var head = cells(s), body = [];
        for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) body.push(cells(lines[i]));
        // 1行目が数字の列は、見出しも一緒に右にそろえる
        var cls = head.map(function (_, k) { return body.length && /^[+\-−±]?[\d,.]+\s*(%|pt|件|円|倍|日分)?$/.test(body[0][k] || '') ? ' class="num-col"' : ''; });
        var row = function (tag) { return function (r) { return '<tr>' + r.map(function (c, k) { return '<' + tag + (cls[k] || '') + '>' + inl(c) + '</' + tag + '>'; }).join('') + '</tr>'; }; };
        h += '<div class="qtable"><table><thead>' + row('th')(head) + '</thead><tbody>' + body.map(row('td')).join('');
        h += '</tbody></table></div>';
        continue;
      }
      if (/^\s*[-*・]\s*\S/.test(s) && !/^\*\*/.test(s)) {
        h += '<ul>';
        for (; i < lines.length && /^\s*[-*・]\s*\S/.test(lines[i]) && !/^\*\*/.test(lines[i]); i++) h += '<li>' + inl(lines[i].replace(/^\s*[-*・]\s*/, '')) + '</li>';
        h += '</ul>';
        continue;
      }
      h += '<p>' + inl(s) + '</p>';
      i++;
    }
    return h;
  }

  /** 小さい入力欄を開く。同じ欄をもう一度押すと閉じる。save(値) が成功したら一覧を取り直す */
  function openQForm(slot, key, html, save) {
    var sec = slot.parentNode.classList.contains('dsect') ? slot.parentNode : null;   // 見出しの下の欄のとき
    function close() {
      slot.innerHTML = '';
      slot.dataset.form = '';
      if (sec) sec.classList.remove('editing');
    }
    if (slot.dataset.form === key) { close(); return; }
    slot.dataset.form = key;
    // 見出しの「編集」を開いている間だけ、その調べたいことのコメントにも「編集」を出す(CSS の .editing)
    if (sec) sec.classList.toggle('editing', key === 'question');
    slot.innerHTML = '<form class="form qform" autocomplete="off">' + html + '<div class="submit-row"><button class="btn primary" type="submit">保存</button>' +
      '<button class="link" type="button" data-q-cancel>やめる</button><span class="status"></span></div></form>';
    var form = slot.querySelector('form');
    form.querySelector('[data-q-cancel]').onclick = close;
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var st = form.querySelector('.status');
      st.className = 'status';
      st.textContent = '保存中…';
      try {
        flash(await save(formData(form)));
        await reloadQuestions();
      } catch (e) { st.textContent = e.message; st.className = 'status error'; }
    });
    (form.querySelector('textarea') || form.querySelector('input')).focus({ preventScroll: true });
    // 見出しは画面の上に残るので、下のほうを読んでいるときに押すと欄が見出しの裏に開く。そのときは欄まで戻す
    if (sec && slot.getBoundingClientRect().top < sec.querySelector('.dtitle').getBoundingClientRect().bottom - 1) sec.scrollIntoView({ block: 'start' });
  }
  function options(values, labels, cur) {
    return values.map(function (v) { return '<option value="' + v + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(labels[v]) + '</option>'; }).join('');
  }
  function logFormHtml(l) {
    return '<textarea name="body" class="diary" rows="4" required aria-label="コメント">' + esc(l.body) + '</textarea><div class="grid">' +
      '<label>日付<input type="date" name="logDate" value="' + esc(l.logDate) + '" max="' + meta.today + '" required></label>' +
      '<label>状態<select name="status">' + options(meta.questionStatuses, LABELS.qstatus, l.status) + '</select></label></div>';
  }
  function openLogForm(btn, id) {
    var l = findLog(id);
    openQForm(btn.closest('.qlog').querySelector('.qslot'), 'edit', logFormHtml(l), async function (d) {
      await api('PUT', BASE_PATH + '/api/journal/question-logs/' + id, d);
      return l.no + ' を直しました';
    });
  }
  function openWriteForm(btn, id) {
    var q = findQuestion(id);
    openQForm(btn.closest('.dsect').querySelector('.qslot'), 'write', logFormHtml({ body: '', logDate: meta.today, status: q.status }), async function (d) {
      return (await api('POST', BASE_PATH + '/api/journal/questions/' + id + '/logs', d)).no + ' を書きました';
    });
  }
  function openQuestionEdit(btn, id) {
    var q = findQuestion(id);
    var catLabels = {};
    qData.categories.forEach(function (c) { catLabels[c.categoryNo] = c.categoryNo + ' ' + c.name; });
    openQForm(btn.closest('.dsect').querySelector('.qslot'), 'question',
      '<label class="wide">調べたいこと<input type="text" name="question" value="' + esc(q.question) + '" required></label><div class="grid">' +
      '<label>カテゴリー<select name="categoryNo">' + options(Object.keys(catLabels), catLabels, q.categoryNo) + '</select><span class="hint">変えると、移った先の新しい番号になります</span></label>' +
      '<label>関連銘柄<input type="text" name="codes" value="' + esc(q.codes.map(short).join(', ')) + '"></label>' +
      '<label>もとの調査の番号<input type="text" name="parentNo" value="' + esc(q.parentNo || '') + '" placeholder="1-3"></label>' +
      '<label>担当<select name="assignee">' + options(meta.assignees, LABELS.assignee, q.assignee) + '</select></label>' +
      '<label>優先度<select name="priority">' + options([1, 2, 3], LABELS.priority, q.priority) + '</select></label></div>',
      async function (d) {
        var no = (await api('PUT', BASE_PATH + '/api/journal/questions/' + id, d)).no;
        return no === q.no ? no + ' を直しました' : q.no + ' を ' + no + ' に移しました';
      });
  }

  /** カテゴリーの名前の変更と追加を、1つの欄でまとめて行う */
  function openCategoryForm(btn) {
    openQForm(btn.closest('.qcat-edit').querySelector('.qslot'), 'category', qData.categories.map(function (c) {
      return '<label>' + c.categoryNo + '<input type="text" name="c' + c.categoryNo + '" value="' + esc(c.name) + '" maxlength="100" required></label>';
    }).join('') + '<label>足すカテゴリー<input type="text" name="add" maxlength="100"></label>', async function (d) {
      var url = BASE_PATH + '/api/journal/question-categories';
      var msg = [];
      for (var i = 0; i < qData.categories.length; i++) {
        var c = qData.categories[i], name = d['c' + c.categoryNo].trim();
        if (name === c.name) continue;
        await api('PUT', url + '/' + c.categoryNo, { name: name });
        msg.push('カテゴリー ' + c.categoryNo + ' の名前を変えました');
      }
      if (d.add.trim()) msg.push('カテゴリー ' + (await api('POST', url, { name: d.add })).categoryNo + ' を足しました');
      return msg.join('。') || '変更はありません';
    });
  }

  //================================================================== 取込
  function initImport() {
    $('csvFile').addEventListener('change', async function (ev) {
      var file = ev.target.files[0];
      if (!file) return;
      var buf = await file.arrayBuffer();
      importBuffer = { name: file.name, b64: arrayToB64(buf) };
      runImport(false);
    });
  }

  function arrayToB64(buf) {
    var bytes = new Uint8Array(buf);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function runImport(commit) {
    if (!importBuffer) return;
    setStatus('importStatus', commit ? '取込中…' : 'プレビューを作成中…');
    try {
      var r = await api('POST', BASE_PATH + '/api/journal/import', { fileName: importBuffer.name, dataBase64: importBuffer.b64, commit: commit });
      setStatus('importStatus', '');
      if (commit) {
        var ts = tagSyncText(r.tagSync);
        flash(r.inserted + '件を取り込みました(重複 ' + r.duplicate + '件は飛ばしました)' + (ts.text ? '。' + ts.text : ''), ts.isError);
        importBuffer = null;
        $('csvFile').value = '';
        $('importPreview').innerHTML = '';
        loadImports();
        loaded.positions = false;
        showBoughtRemoved(r.boughtRemoved);
        if (loaded.decisions) loadBuyLists();   // 購入済みの銘柄が表から消える
        return;
      }
      renderImportPreview(r);
    } catch (e) {
      setStatus('importStatus', e.message, true);
      $('importPreview').innerHTML = '';
    }
  }

  /** 購入が確認されて購入検討リストから外れた銘柄を、取込の欄に残して知らせる */
  function showBoughtRemoved(b) {
    if (!b) return;
    if (b.error) { setStatus('importStatus', '購入した銘柄を購入検討リストから外せませんでした: ' + b.error, true); return; }
    if (!b.rows.length) return;
    var byList = {};
    var order = [];
    b.rows.forEach(function (x) {
      if (!byList[x.listId]) { byList[x.listId] = { name: x.listName, items: [] }; order.push(x.listId); }
      byList[x.listId].items.push(short(x.code) + (x.name ? ' ' + x.name : ''));
    });
    setStatus('importStatus', '購入を確認したので、購入検討リストから外しました。' + order.map(function (id) {
      return '「' + byList[id].name + '」: ' + byList[id].items.join('、');
    }).join(' / '));
    window.PurchasePane.onBought(b.rows);
  }

  function renderImportPreview(r) {
    var canCommit = r.inserted > 0 && r.errors.length === 0;
    var html = '<div class="counts"><span>文字コード <b>' + esc(r.encoding) + '</b></span>' +
      '<span>約定 <b>' + r.total + '</b> 件</span><span>新規 <b>' + r.inserted + '</b> 件</span>' +
      '<span>取込済み(重複) <b>' + r.duplicate + '</b> 件</span>' +
      '<span>解釈できない行 <b class="' + (r.errors.length ? 'neg' : '') + '">' + r.errors.length + '</b> 件</span></div>';
    if (r.unknownHeaders.length) {
      html += '<p class="unit">使っていない列(元の行はそのまま保存します): ' + r.unknownHeaders.map(esc).join('、') + '</p>';
    }
    if (r.errors.length) {
      html += '<div class="warn"><strong>解釈できない行があるため取り込めません</strong><ul>' +
        r.errors.slice(0, 30).map(function (e) { return '<li>' + e.line + '行目: ' + esc(e.message) + '</li>'; }).join('') + '</ul></div>';
    }
    html += '<div class="submit-row"><button class="btn primary" id="commitImportBtn" type="button"' + (canCommit ? '' : ' disabled') + '>' +
      r.inserted + '件を取り込む</button>' + (r.inserted === 0 && !r.errors.length ? '<span class="unit">新しい約定はありません</span>' : '') + '</div>';
    html += '<div class="table-wrap"><table><thead><tr><th></th><th>行</th><th>約定日</th><th>口座</th><th>取引</th><th>売買</th><th>解釈</th>' +
      '<th>コード</th><th>銘柄</th><th class="num-col">数量</th><th class="num-col">単価</th><th class="num-col">手数料</th>' +
      '<th class="num-col">税</th><th class="num-col">受渡金額</th></tr></thead><tbody>' +
      r.rows.map(function (t) {
        return '<tr class="' + (t.duplicate ? 'dup' : '') + '"><td>' + (t.duplicate ? '<span class="dup-badge">取込済み</span>' : '<span class="new-badge">新規</span>') +
          '</td><td class="dim">' + t.line + '</td><td>' + esc(t.tradeDate) + '</td><td>' + esc(t.accountType || '') + '</td><td>' +
          esc(t.tradeType || '') + '</td><td>' + esc(t.sideRaw || '') + '</td><td class="kind">' + esc(LABELS.kind[t.positionKind]) + '・' +
          esc(LABELS.effect[t.positionEffect]) + '</td><td class="code">' + esc(short(t.code)) + '</td><td class="name">' + esc(t.name || '') +
          '</td><td class="num-col">' + num(t.qty) + '</td><td class="num-col">' + num(t.price, 1) + '</td><td class="num-col">' + yen(t.fee) +
          '</td><td class="num-col">' + yen(t.tax) + '</td><td class="num-col">' + yen(t.settleAmount) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    $('importPreview').innerHTML = html;
    var btn = $('commitImportBtn');
    if (btn) btn.onclick = function () { btn.disabled = true; runImport(true); };
  }

  async function loadImports() {
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/imports');
      $('importHistory').innerHTML = r.rows.length
        ? '<thead><tr><th>#</th><th>取込日時</th><th>ファイル</th><th>文字コード</th><th class="num-col">行</th>' +
          '<th class="num-col">新規</th><th class="num-col">重複</th></tr></thead><tbody>' +
          r.rows.map(function (b) {
            return '<tr><td class="dim">' + b.batchId + '</td><td>' + esc(new Date(b.importedAt).toLocaleString('ja-JP')) + '</td><td>' +
              esc(b.fileName || '') + '</td><td>' + esc(b.encoding || '') + '</td><td class="num-col">' + b.total + '</td><td class="num-col">' +
              b.inserted + '</td><td class="num-col">' + b.duplicate + '</td></tr>';
          }).join('') + '</tbody>'
        : '<tbody><tr><td class="dim">まだ取り込んでいません</td></tr></tbody>';
    } catch (e) {
      $('importHistory').innerHTML = '<tbody><tr><td class="dim">' + esc(e.message) + '</td></tr></tbody>';
    }
  }

  //================================================================== 口座(元手。src/capital.js)
  function initCapitalForm() {
    var f = $('capForm');
    f.elements.effectiveDate.value = meta.today;
    f.elements.effectiveDate.max = meta.today;
    f.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      setStatus('capStatus', '保存中…');
      try {
        await api('POST', BASE_PATH + '/api/journal/capital', formData(f));
        setStatus('capStatus', '');
        flash('元手を記録しました');
        loadAccount();
        loaded.positions = false;
      } catch (e) {
        setStatus('capStatus', e.message, true);
      }
    });
  }

  async function loadAccount() {
    var cap;
    try {
      cap = await api('GET', BASE_PATH + '/api/journal/capital');
    } catch (e) {
      $('capCurrent').textContent = '元手を読み込めませんでした: ' + e.message +
        '(ddl/30_journal_capital.sql を実行していない可能性があります)';
      $('capNow').innerHTML = '';
      $('capTable').innerHTML = '';
      loadOldSnapshots();
      return;
    }
    var cur = cap.current;
    $('capCurrent').innerHTML = cur
      ? '元手 <b>' + yen(cur.amount) + '</b>円(' + esc(cur.effectiveDate) + ' から)'
      : '<span class="pending">元手がまだ記録されていません。下の欄で記録してください</span>';

    // 株の時価は保有の計算と同じもの(参考)
    var stockValue = null;
    try {
      var r = lastPositions || await api('GET', BASE_PATH + '/api/journal/positions');
      lastPositions = r;
      stockValue = r.totals.cashStockValue;
    } catch (e) { /* 時価が出なくても他は出す */ }

    var fl = cap.flows;
    $('capNowNote').textContent = fl.firstTradeDate ? '約定 ' + fl.firstTradeDate + '〜' + fl.lastTradeDate + '(現物のみ)' : '約定がまだありません';
    $('capNow').innerHTML = '<div class="acc-now">' +
      '<span>取得額の累計</span><span class="v">' + yen(fl.buyTotal) + '円</span><span class="sub">買付 ' + fl.buyCount + '件の受渡金額</span>' +
      '<span>売却額の累計</span><span class="v">' + yen(fl.sellTotal) + '円</span><span class="sub">売付 ' + fl.sellCount + '件の受渡金額</span>' +
      '<span>株に入れた正味の額</span><span class="v">' + yen(cap.netInvested) + '円</span><span class="sub">取得額の累計 − 売却額の累計</span>' +
      '<span class="key">まだ使っていない元手</span><span class="v key">' + (cap.unused === null ? '—' : yen(cap.unused) + '円') + '</span>' +
      '<span class="sub key">元手 − 株に入れた正味の額' + (cap.unused === null ? '(元手が未記録)' : '') + '</span>' +
      '<span>参考: 株の時価</span><span class="v">' + (stockValue === null ? '—' : yen(stockValue) + '円') + '</span>' +
      '<span class="sub">今持っている現物 × 最新の終値(保有タブと同じ)</span>' +
      '<span>参考: トータルの差益</span><span class="v">' +
      (stockValue === null ? '—' : signed(stockValue - cap.netInvested, 0, '円')) + '</span>' +
      '<span class="sub">株の時価 − 株に入れた正味の額(= 実現損益 + 含み損益。配当は含まない)</span>' +
      '</div>';

    $('capTable').innerHTML = cap.history.length
      ? '<thead><tr><th>日付</th><th class="num-col">元手</th><th>メモ</th><th>更新</th><th></th></tr></thead><tbody>' +
        cap.history.map(function (h, i) {
          return '<tr' + (i === 0 ? ' class="active-row"' : '') + '><td>' + esc(h.effectiveDate) +
            (i === 0 ? '<span class="active-badge">今有効</span>' : '') + '</td><td class="num-col">' + yen(h.amount) +
            '</td><td class="wrap">' + esc(h.note || '') + '</td><td class="dim">' + esc(h.updatedAt || '') +
            '</td><td><button class="link" type="button" data-del-capital="' + h.capitalId + '" data-label="' + esc(h.effectiveDate) + '">削除</button></td></tr>';
        }).join('') + '</tbody>'
      : '<tbody><tr><td class="dim">まだ記録がありません</td></tr></tbody>';
    loadOldSnapshots();
  }

  /** 以前の週次記録(今は使っていない。参照と削除だけ) */
  async function loadOldSnapshots() {
    try {
      var r = await api('GET', BASE_PATH + '/api/journal/snapshots');
      $('snapTable').innerHTML = r.rows.length
        ? '<thead><tr><th>日付</th><th class="num-col">現金</th><th class="num-col">株式評価額</th>' +
          '<th class="num-col">入金</th><th class="num-col">出金</th><th>メモ</th><th></th></tr></thead><tbody>' +
          r.rows.map(function (s) {
            return '<tr><td>' + esc(s.snapDate) + '</td><td class="num-col">' + yen(s.cash) + '</td><td class="num-col">' + yen(s.stock) +
              '</td><td class="num-col">' + yen(s.deposit) + '</td><td class="num-col">' + yen(s.withdrawal) + '</td><td class="wrap">' + esc(s.note || '') +
              '</td><td><button class="link" type="button" data-del-snap="' + esc(s.snapDate) + '">削除</button></td></tr>';
          }).join('') + '</tbody>'
        : '<tbody><tr><td class="dim">記録はありません</td></tr></tbody>';
    } catch (e) {
      $('snapTable').innerHTML = '<tbody><tr><td class="dim">' + esc(e.message) + '</td></tr></tbody>';
    }
  }

  //================================================================== イベントの委譲
  document.addEventListener('click', async function (ev) {
    var t = ev.target;
    var el;
    if ((el = t.closest('#tabs .tab'))) { showTab(el.dataset.tab); return; }
    if ((el = t.closest('[data-decide]'))) {
      showTab('decisions');
      var f = $('decisionForm');
      f.elements.code.value = short(el.dataset.decide);
      f.elements.code.dispatchEvent(new Event('blur'));
      buyListsReady.then(function () { f.scrollIntoView({ behavior: 'smooth' }); });
      return;
    }
    if ((el = t.closest('[data-goto-card]'))) {
      var gc = el.dataset.gotoCard.split(':');
      gotoCard(Number(gc[0]), gc[1]);
      return;
    }
    if ((el = t.closest('[data-goto-decisions]'))) {
      $('decisionAction').value = '';
      fillDecisionCodes();
      setCodeSelect($('decisionFilter'), el.dataset.gotoDecisions);
      var wasD = loaded.decisions;
      showTab('decisions');
      if (wasD) loadDecisions();
      buyListsReady.then(function () { $('decisionList').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      return;
    }
    if ((el = t.closest('[data-goto-notes]'))) {
      setCodeSelect($('noteCode'), el.dataset.gotoNotes);
      $('noteQ').value = '';
      var wasN = loaded.notes;
      showTab('notes');
      if (wasN) loadNotes();
      $('noteList').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if ((el = t.closest('#diaryView [data-view]'))) { setDiaryView(el.dataset.view); return; }
    if ((el = t.closest('[data-jump]'))) { jumpTo(el.dataset.jump); return; }
    if ((el = t.closest('[data-goto-stock]'))) { setDiaryView('stock'); jumpTo('c' + el.dataset.gotoStock); return; }
    if ((el = t.closest('[data-detail]'))) { toggleDetail(el, Number(el.dataset.detail)); return; }
    if ((el = t.closest('[data-snap]'))) { toggleSnapshot(el.closest('.dentry'), Number(el.dataset.snap)); return; }
    if ((el = t.closest('[data-review]'))) { openReviewForm(el.closest('.dentry'), Number(el.dataset.review)); return; }
    if ((el = t.closest('[data-supersede]'))) { startSupersede(Number(el.dataset.supersede)); return; }
    if ((el = t.closest('[data-qinline-add]'))) { addPendingQ(el.dataset.qinlineAdd); return; }
    if ((el = t.closest('[data-qinline-del]'))) {
      var pp = el.dataset.qinlineDel.split(':');
      pendingQ[pp[0]].splice(Number(pp[1]), 1);
      renderPendingQ(pp[0]);
      return;
    }
    if ((el = t.closest('[data-q-add]'))) {
      var qa = el.dataset.qAdd.split(':');
      var ctx = qa[0] === 'decision'
        ? { decisionId: Number(qa[1]), label: '判断 #' + qa[1] }
        : { noteId: Number(qa[1]), label: 'メモ #' + qa[1] };
      showTab('questions');
      $('questionFormBox').open = true;
      setQLinkCtx(ctx);
      $('questionForm').elements.codes.value = (qa[2] || '').split(',').filter(Boolean).map(short).join(', ');
      $('questionForm').elements.question.focus();
      $('questionForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if ((el = t.closest('[data-q-filter]'))) {
      var qf = el.dataset.qFilter.split(':');
      setQFilter(qf[0] === 'decision'
        ? { decisionId: Number(qf[1]), label: '判断 #' + qf[1] }
        : { noteId: Number(qf[1]), label: 'メモ #' + qf[1] });
      setQView('question');
      showTab('questions');
      return;
    }
    if ((el = t.closest('[data-qnav]'))) {
      var on = !qNavOpen[el.dataset.qnav];
      qNavOpen[el.dataset.qnav] = on;
      el.setAttribute('aria-expanded', String(on));
      el.nextElementSibling.hidden = !on;
      return;
    }
    if ((el = t.closest('[data-qjump]'))) { $(el.dataset.qjump).scrollIntoView({ block: 'start' }); return; }
    if ((el = t.closest('#qView [data-qview]'))) { setQView(el.dataset.qview); return; }
    if ((el = t.closest('[data-q-detail]'))) { toggleQDetail(el, Number(el.dataset.qDetail)); return; }
    if ((el = t.closest('[data-q-write]'))) { openWriteForm(el, Number(el.dataset.qWrite)); return; }
    if ((el = t.closest('[data-q-edit]'))) { openQuestionEdit(el, Number(el.dataset.qEdit)); return; }
    if ((el = t.closest('[data-q-editlog]'))) { openLogForm(el, Number(el.dataset.qEditlog)); return; }
    if ((el = t.closest('[data-q-show]'))) { showQuestion(Number(el.dataset.qShow)); return; }
    if ((el = t.closest('[data-q-showno]'))) {
      var want = el.dataset.qShowno;
      var par = qData.questions.filter(function (q) { return q.no === want; })[0];
      if (par) showQuestion(par.questionId);
      return;
    }
    if ((el = t.closest('[data-q-cats]'))) { openCategoryForm(el); return; }
    if ((el = t.closest('[data-unpick]'))) { pendingImages.splice(Number(el.dataset.unpick), 1); renderThumbs(); return; }
    if ((el = t.closest('[data-edit-note]'))) { startEditNote(Number(el.dataset.editNote)); return; }
    if ((el = t.closest('[data-del-note]'))) {
      if (!window.confirm('メモ #' + el.dataset.delNote + ' を写真ごと削除します。よろしいですか?')) return;
      try { await api('DELETE', BASE_PATH + '/api/journal/notes/' + el.dataset.delNote); flash('削除しました'); loadNotes(); refreshCodeOptions(); loaded.positions = false; } catch (e) { flash(e.message, true); }
      return;
    }
    if ((el = t.closest('[data-del-img]'))) {
      if (!window.confirm('写真 #' + el.dataset.delImg + ' を削除します。よろしいですか?')) return;
      try { await api('DELETE', BASE_PATH + '/api/journal/images/' + el.dataset.delImg); flash('削除しました'); loadNotes(); } catch (e) { flash(e.message, true); }
      return;
    }
    if ((el = t.closest('[data-save-trans]'))) {
      var id = el.dataset.saveTrans;
      var ta = document.querySelector('[data-trans="' + id + '"]');
      try { await api('PUT', BASE_PATH + '/api/journal/images/' + id + '/transcription', { text: ta.value }); flash('文字起こしを保存しました'); } catch (e) { flash(e.message, true); }
      return;
    }
    if ((el = t.closest('[data-del-capital]'))) {
      if (!window.confirm(el.dataset.label + ' の元手の記録を削除します。よろしいですか?')) return;
      try { await api('DELETE', BASE_PATH + '/api/journal/capital/' + el.dataset.delCapital); loadAccount(); loaded.positions = false; } catch (e) { flash(e.message, true); }
      return;
    }
    if ((el = t.closest('[data-del-snap]'))) {
      if (!window.confirm(el.dataset.delSnap + ' の記録を削除します。よろしいですか?')) return;
      try { await api('DELETE', BASE_PATH + '/api/journal/snapshots/' + el.dataset.delSnap); loadOldSnapshots(); } catch (e) { flash(e.message, true); }
      return;
    }
  });

  //================================================================== 起動
  async function init() {
    try {
      meta = await api('GET', BASE_PATH + '/api/journal/meta');
    } catch (e) {
      flash('初期化に失敗しました: ' + e.message, true);
      return;
    }
    initDecisionForm();
    initNoteForm();
    initImport();
    initCapitalForm();
    initQuestions();
    $('syncTagsBtn').onclick = syncTags;
    refreshQuestionMeta();
    $('dataMeta').textContent = '';
    fillSelect($('decisionAction'), meta.actions, LABELS.action, false);
    $('decisionAction').insertAdjacentHTML('afterbegin', '<option value="" selected>最新の行動で絞る(すべて)</option>');
    syncTopbar();
    window.addEventListener('resize', syncTopbar);
    refreshCodeOptions();
    $('buyListSel').onchange = renderBuyList;
    // 損失回避チェックからの判断は別タブで書くので、このタブに戻ったときに一覧を取り直す
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !loaded.decisions) return;
      loadBuyLists();
      if (!document.querySelector('.review-form')) loadDecisions();   // 個別チャートの欄で書いた分。振り返りの書きかけは消さない
    });
    // 銘柄購入タブでリストの名前を変えたら、リスト名の出ている表を取り直す
    document.addEventListener('purchase-list-renamed', function () { if (loaded.decisions) loadBuyLists(); });
    $('decisionAction').onchange = onDecisionActionChange;
    $('decisionFilter').onchange = onDecisionFilterChange;
    $('noteCode').onchange = loadNotes;
    $('noteSearchBtn').onclick = loadNotes;
    $('noteSearchClear').onclick = function () { $('noteQ').value = ''; $('noteCode').value = ''; loadNotes(); };
    $('exportImagesBtn').onclick = async function () {
      setStatus('transStatus', '書き出し中…');
      try {
        var r = await api('POST', BASE_PATH + '/api/journal/transcriptions/export');
        setStatus('transStatus', r.count + '枚を書き出しました');
      } catch (e) { setStatus('transStatus', e.message, true); }
    };
    $('importTransBtn').onclick = async function () {
      setStatus('transStatus', '取込中…');
      try {
        var r = await api('POST', BASE_PATH + '/api/journal/transcriptions/import');
        setStatus('transStatus', r.updated + '枚に反映しました' + (r.skipped.length ? '(飛ばした写真: ' + r.skipped.join(', ') + ')' : ''));
        loadNotes();
      } catch (e) { setStatus('transStatus', e.message, true); }
    };
    var tab = (location.hash || '').replace('#', '');
    showTab(['positions', 'purchase', 'decisions', 'notes', 'questions', 'import', 'account'].indexOf(tab) >= 0 ? tab : 'decisions');
    applyFromCheck();
  }

  init();
})();
