'use strict';

/**
 * 大福帳 Webアプリのフロントエンド。
 * 依存ライブラリなし(サーバー側と同じ方針)。
 */
(function () {
  var meta = null;          // /api/meta の結果
  var rows = [];            // 現在表示中の騰落率一覧
  var maxAbsPct = 1;        // 横棒のスケール
  var selected = new Set(); // チェックした銘柄コード
  var sortKey = 'changePct';
  var sortAsc = false;
  var targetTab = 'tag';    // 絞り込みのタブ('sector' | 'tag' | 'code' | 'sectorChart' | 'volume')。開いているタブの選択だけを使う。
                            // 'sectorChart' は銘柄の一覧ではなく33業種の横棒グラフを出す
                            // 'volume' は騰落率ではなく出来高の一覧を出す(33業種はタブの中のチェックで絞る。2026-12-04)
  var vol = { rows: [], cal: null, sortKey: 'volume', sortAsc: false }; // 出来高一覧

  var $ = function (id) { return document.getElementById(id); };

  //---------------------------------------------------------------- 整形
  function fmtNum(v, digits) {
    if (v === null || v === undefined) return '—';
    return Number(v).toLocaleString('ja-JP', {
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
  }
  function fmtPct(v) {
    if (v === null || v === undefined) return '—';
    return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
  }
  function pctClass(v) {
    if (v === null || v === undefined) return 'flat';
    return v > 0.005 ? 'up' : (v < -0.005 ? 'down' : 'flat');
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // 銘柄コードは4桁で出す(J-Quants の5桁 67520 → 6752。285A0 → 285A)。CSV はデータのままの5桁
  function short(code) { return code && code.length === 5 && code[4] === '0' ? code.slice(0, 4) : code; }
  // 銘柄コードのセル。株予報Pro(IFIS)のその銘柄のアナリスト予想のページへのリンク(数字は取り込まず、開いて見るだけ)
  function codeCell(code) {
    var c = short(code);
    return '<td class="code"><a class="ifis" href="' + esc('https://kabuyoho.jp/reportAnalyst?bcode=' + encodeURIComponent(c)) +
      '" target="_blank" rel="noopener noreferrer" title="株予報Proのアナリスト予想を開く">' + esc(c) + '</a></td>';
  }
  /** 銘柄名のセル。押すとその銘柄の個別チャートを開く。一覧の結果を残すため別のタブで開き、次からは同じタブを使い回す */
  function nameCell(r, badge) {
    return '<td class="name" title="' + esc(r.name) + '"><a class="chart-link" href="' +
      esc(BASE_PATH + '/stockchart?code=' + encodeURIComponent(short(r.code))) + '" target="stockchart">' + esc(r.name) + '</a>' + badge + '</td>';
  }

  function isoToday() { return new Date().toISOString().slice(0, 10); }

  function shiftMonths(iso, months) {
    var p = iso.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  }

  function collapseFilter(on) {
    $('filterPanel').classList.toggle('collapsed', on);
    $('panelSummary').hidden = !on;
  }

  function summarize(params) {
    var opt = [];
    if (params.minDays > 0) opt.push('最低' + params.minDays + '営業日');
    if (!params.excludeFund) opt.push('ETF含む');
    if (!params.excludeDelisted) opt.push('上場廃止含む');

    var shown;
    if (params.allStocks) {
      shown = '全銘柄(絞り込みなし)';
    } else if (params.stocks && params.stocks.length) {
      var cs = params.stocks.map(short);
      shown = '銘柄コード: ' + cs.slice(0, 6).join(', ') + (cs.length > 6 ? ' ほか' + (cs.length - 6) : '');
    } else if (params.sectors && params.sectors.length) {
      var names = {};
      (meta ? meta.sectors : []).forEach(function (s) { names[s.code] = s.name; });
      var secs = params.sectors.map(function (c) { return names[c] || c; });
      shown = '33業種: ' + secs.slice(0, 4).join('・') + (secs.length > 4 ? ' ほか' + (secs.length - 4) : '');
    } else {
      var labels = {};
      (meta ? meta.tags : []).forEach(function (t) { labels[t.tagName] = t.label; });
      var tags = params.tags.map(function (t) { return labels[t] || t; });
      shown = tags.slice(0, 4).join('・') + (tags.length > 4 ? ' ほか' + (tags.length - 4) : '');
    }
    return shown + '　/　' + params.from + ' 〜 ' + params.to +
      (opt.length ? '　/　' + opt.join('・') : '');
  }

  function setStatus(msg, isError) {
    var el = $('status');
    el.textContent = msg || '';
    el.className = 'status' + (isError ? ' error' : '');
  }

  //---------------------------------------------------------------- 初期化
  function init() {
    fetch(BASE_PATH + '/api/meta')
      .then(function (r) { return r.ok ? r.json() : r.json().then(function (e) { throw new Error(e.error); }); })
      .then(function (m) {
        meta = m;
        $('dataMeta').textContent =
          '取込済みデータの最新営業日: ' + (m.latestDate || '—') +
          ' ・タグ ' + m.tags.length + '件';
        renderTagGroups(m.tags);
        renderSectors(m.sectors || []);
        $('dTo').value = m.latestDate || isoToday();
        // 期間の初期値は「1日」(前営業日比)。前営業日が取れるまでの仮の値として1年を入れておく
        $('dFrom').value = shiftMonths($('dTo').value, 12);
        setPrevDay($('dTo').value);
        $('chartLimit').max = m.limits.chartMaxCodes;
        fillExtSelects(m.extSeries || []);
      })
      .catch(function (e) {
        $('dataMeta').textContent = '接続エラー';
        setStatus('メタ情報を取得できませんでした: ' + e.message, true);
      });

    bindEvents();
  }

  //---------------------------------------------------------------- タグ選択
  function renderTagGroups(tags) {
    var groups = [];
    var byMajor = {};
    tags.forEach(function (t) {
      // 番号なし(THEME)でも大分類名があるもの(例: 売買記録の jnl_* タグ、ddl/28)は別のグループにする
      var key = t.majorCode || (t.majorLabel ? 'label:' + t.majorLabel : 'theme');
      if (!byMajor[key]) {
        byMajor[key] = { key: key, label: t.majorLabel || 'テーマ(番号なし)', items: [] };
        groups.push(byMajor[key]);
      }
      byMajor[key].items.push(t);
    });

    var html = groups.map(function (g) {
      var items = g.items.map(function (t) {
        return '<label class="tag-item' + (t.count === 0 ? ' zero' : '') + '">' +
          '<input type="checkbox" class="tagcb" value="' + esc(t.tagName) + '">' +
          '<span class="tag-code">' + esc(t.tagCode || '') + '</span>' +
          '<span class="tag-name" title="' + esc(t.tagName) + '">' + esc(t.label) + '</span>' +
          '<span class="tag-count">' + t.count + '</span>' +
          '</label>';
      }).join('');
      return '<div class="tag-group">' +
        '<div class="tag-group-head"><span>' + esc(g.label) + '</span>' +
        '<button class="link grp" type="button" data-group="' + esc(g.key) + '">全選択</button></div>' +
        '<div class="tag-list">' + items + '</div></div>';
    }).join('');

    $('tagGroups').innerHTML = html;

    Array.prototype.forEach.call(document.querySelectorAll('.grp'), function (b) {
      b.addEventListener('click', function () {
        var box = b.closest('.tag-group');
        var cbs = box.querySelectorAll('.tagcb');
        // 1つでも未チェックがあれば全部オン、全部オンなら全部オフにする
        var allOn = Array.prototype.every.call(cbs, function (c) { return c.checked; });
        Array.prototype.forEach.call(cbs, function (c) { c.checked = !allOn; });
      });
    });
  }

  //---------------------------------------------------------------- 33業種選択
  function renderSectors(sectors) {
    $('sectorBox').innerHTML = sectors.map(function (s) {
      return '<label class="sector-item"><input type="checkbox" class="seccb" value="' + esc(s.code) +
        '"><span>' + esc(s.name) + '</span>' +
        '<span class="sector-count">' + s.count + '</span></label>';
    }).join('');
    // 出来高一覧のタブの33業種(33業種のタブとは別の選択にする)
    $('volSectorGrid').innerHTML = sectors.map(function (s) {
      return '<label class="sector-item"><input type="checkbox" class="volseccb" value="' + esc(s.code) +
        '"><span>' + esc(s.name) + '</span>' +
        '<span class="sector-count">' + s.count + '</span></label>';
    }).join('');
  }

  function selectedSectors() {
    return Array.prototype.map.call(
      document.querySelectorAll('.seccb:checked'), function (c) { return c.value; }
    );
  }

  function showTargetTab(name) {
    targetTab = name;
    Array.prototype.forEach.call(document.querySelectorAll('#targetTabs .tab'), function (t) {
      t.setAttribute('aria-selected', t.dataset.target === name ? 'true' : 'false');
    });
    $('sectorBox').hidden = name !== 'sector';
    $('sectorHead').hidden = name !== 'sector';
    $('tagGroups').hidden = name !== 'tag';
    $('codeBox').hidden = name !== 'code';
    $('sectorChartBox').hidden = name !== 'sectorChart';
    $('volumeBox').hidden = name !== 'volume';
    // 33業種のグラフは銘柄を選ばないので、「絞り込みなし(全銘柄)」「選択を外す」「必須」とオプション(銘柄の除外条件)は使わない。
    // 出来高一覧は33業種をタブの中で選ぶ(選ばなければ全銘柄)ので、「絞り込みなし(全銘柄)」「必須」は使わない。オプションは使う
    $('targetActions').hidden = name === 'sectorChart' || name === 'volume';
    $('optsField').classList.toggle('disabled', name === 'sectorChart');
    $('tagReq').hidden = name === 'sectorChart' || name === 'volume' || $('optAllStocks').checked;
    if (name === 'code' && !$('optAllStocks').checked) $('codeInput').focus();
  }

  /** 入力欄の銘柄コード。カンマ(全角・読点も)・空白で区切る。形の検査はサーバーで行う */
  function enteredCodes() {
    return $('codeInput').value.split(/[,，、\s]+/).map(function (c) { return c.trim(); }).filter(Boolean);
  }

  function selectedTags() {
    return Array.prototype.map.call(
      document.querySelectorAll('.tagcb:checked'), function (c) { return c.value; }
    );
  }

  //---------------------------------------------------------------- 期間プリセット
  // key は 'd1'(日) / 'm12'(月) / 'ytd' / null(手入力)
  function presetKey(c) {
    return c.dataset.days ? 'd' + c.dataset.days : (c.dataset.months ? 'm' + c.dataset.months : 'ytd');
  }
  function markPreset(key) {
    Array.prototype.forEach.call(document.querySelectorAll('#presets .chip'), function (c) {
      c.setAttribute('aria-pressed', key !== null && presetKey(c) === key ? 'true' : 'false');
    });
  }

  // 期間「1日」: 前営業日を開始日にする。土日・祝日をまたぐので、カレンダーで1日戻すのではなくサーバーに聞く
  function setPrevDay(to) {
    return fetch(BASE_PATH + '/api/prev-trading-date?to=' + encodeURIComponent(to))
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error); return j; }); })
      .then(function (j) { $('dFrom').value = j.date; markPreset('d1'); })
      .catch(function (e) { setStatus('前営業日を取得できませんでした: ' + e.message, true); });
  }

  function shiftDays(iso, days) {
    var p = iso.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  }

  //---------------------------------------------------------------- 取得と描画
  function buildParams() {
    if (targetTab === 'sectorChart' || targetTab === 'volume') {
      throw new Error('「33業種のグラフ」「出来高一覧」のタブを開いている間は騰落率の一覧・チャートを出せません。ほかのタブに切り替えてください');
    }
    var allStocks = $('optAllStocks').checked;
    var p = new URLSearchParams();
    if (allStocks) {
      p.set('all', '1');
    } else if (targetTab === 'code') {
      var codes = enteredCodes();
      if (codes.length === 0) {
        throw new Error('銘柄コードを1つ以上入力するか、「絞り込みなし(全銘柄)」にチェックしてください');
      }
      p.set('stocks', codes.join(','));
    } else if (targetTab === 'sector') {
      var secs = selectedSectors();
      if (secs.length === 0) {
        throw new Error('33業種を1つ以上選択するか、「絞り込みなし(全銘柄)」にチェックしてください');
      }
      p.set('sectors', secs.join(','));
    } else {
      var tags = selectedTags();
      if (tags.length === 0) {
        throw new Error('タグを1つ以上選択するか、「絞り込みなし(全銘柄)」にチェックしてください');
      }
      p.set('tags', tags.join(','));
    }
    p.set('from', $('dFrom').value);
    p.set('to', $('dTo').value);
    p.set('minDays', $('optMinDays').value || '0');
    p.set('excludeFund', $('optFund').checked ? '1' : '0');
    p.set('excludeDelisted', $('optDelisted').checked ? '1' : '0');
    return p;
  }

  function run() {
    if (targetTab === 'sectorChart') { runSector(); return; }
    if (targetTab === 'volume') { runVolume(); return; }
    var p;
    try { p = buildParams(); } catch (e) { setStatus(e.message, true); return; }

    setStatus('取得中…');
    $('runBtn').disabled = true;

    fetch(BASE_PATH + '/api/performance?' + p.toString())
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function (j) {
        rows = j.rows;
        selected.clear();
        maxAbsPct = 1;
        rows.forEach(function (r) {
          var a = Math.abs(r.changePct || 0);
          if (a > maxAbsPct) maxAbsPct = a;
        });
        sortKey = 'changePct'; sortAsc = false;
        updateSortIndicators();
        renderTable();

        $('empty').hidden = true;
        $('paneSector').hidden = true;
        $('paneVolume').hidden = true;
        $('tabs').hidden = false;
        showTab('table');

        $('summaryText').textContent = summarize(j.params);
        collapseFilter(true);

        var up = rows.filter(function (r) { return r.changePct > 0; }).length;
        $('resultCount').textContent =
          j.count + '銘柄 ・' + j.params.from + ' 〜 ' + j.params.to +
          ' ・上昇 ' + up + ' / 下落 ' + (j.count - up);
        setStatus(j.notice && j.notice.length ? j.notice.join(' ') : '');

        // チャート側の条件も同期しておく(タブを切り替えたときすぐ見られるように)
        prepareChartUrl(p, 'desc');
      })
      .catch(function (e) { setStatus(e.message, true); })
      .finally(function () { $('runBtn').disabled = false; });
  }

  //---------------------------------------------------------------- 33業種のグラフ
  // 東証業種別株価指数の期間騰落率(期間内の最初の営業日の終値 → 最後の営業日の終値)を高い順の横棒で出す。
  // 横軸は0とすべての値(TOPIX・銘柄の中央値を含む)が入る幅。0の線は実線、TOPIX の騰落率は点線。
  // 各行は太い棒 = 指数、その下の細い棒 = その業種の銘柄の騰落率の中央値(2026-10-23 追加)
  function runSector() {
    var from = $('dFrom').value, to = $('dTo').value;
    if (!from || !to) { setStatus('開始日と終了日を入れてください', true); return; }
    var p = new URLSearchParams();
    p.set('from', from);
    p.set('to', to);

    setStatus('取得中…');
    $('runBtn').disabled = true;
    fetch(BASE_PATH + '/api/sector-performance?' + p.toString())
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function (j) {
        renderSectorChart(j);
        if (sectorView === 'line') loadSectorFrame();
        $('empty').hidden = true;
        $('tabs').hidden = true;
        $('paneTable').hidden = true;
        $('paneChart').hidden = true;
        $('paneVolume').hidden = true;
        $('paneSector').hidden = false;
        $('summaryText').textContent =
          '33業種のグラフ(東証業種別株価指数)　/　' + j.params.from + ' 〜 ' + j.params.to;
        collapseFilter(true);
        setStatus(j.notice && j.notice.length ? j.notice.join(' ') : '');
      })
      .catch(function (e) { setStatus(e.message, true); })
      .finally(function () { $('runBtn').disabled = false; });
  }

  function renderSectorChart(j) {
    var secs = j.sectors || [];
    var topix = j.topix && j.topix.changePct !== null ? j.topix : null;
    var vals = secs.map(function (s) { return s.changePct; }).filter(function (v) { return v !== null; });
    var medVals = secs.map(function (s) { return s.medianPct; }).filter(function (v) { return v !== null && v !== undefined; });
    if (topix) vals.push(topix.changePct);
    vals = vals.concat(medVals);
    var lo = Math.min.apply(null, [0].concat(vals));
    var hi = Math.max.apply(null, [0].concat(vals));
    if (hi - lo < 0.01) { hi = lo + 1; }
    var x = function (v) { return (v - lo) / (hi - lo) * 100; };
    var x0 = x(0);
    var lines = '<b class="sc-zero" style="left:' + x0.toFixed(2) + '%"></b>' +
      (topix ? '<b class="sc-topix" style="left:' + x(topix.changePct).toFixed(2) + '%"></b>' : '');

    // 見出しの行: 0 と TOPIX の線のラベル。端に寄ったときははみ出さないよう寄せる
    function label(text, pos, cls) {
      var align = pos < 12 ? 'translateX(0)' : (pos > 88 ? 'translateX(-100%)' : 'translateX(-50%)');
      return '<span class="sc-label ' + cls + '" style="left:' + pos.toFixed(2) + '%;transform:' + align + '">' + esc(text) + '</span>';
    }
    var head = '<div class="sc-row sc-head"><span></span><span class="sc-bar">' +
      (topix ? label('TOPIX ' + fmtPct(topix.changePct), x(topix.changePct), 'topix') : '') +
      '</span><span class="sc-colhead">指数</span><span class="sc-colhead">中央値</span></div>';

    function barOf(v, cls) {
      if (v === null || v === undefined || v === 0) return '';
      var left = v > 0 ? x0 : x(v);
      var w = Math.abs(x(v) - x0);
      return '<i class="' + cls + ' ' + (v > 0 ? 'up' : 'down') + '" style="left:' + left.toFixed(2) + '%;width:' + w.toFixed(2) + '%"></i>';
    }

    var body = secs.map(function (s) {
      var v = s.changePct, m = s.medianPct;
      var tip = s.name + '\n指数 ' + (s.d1 || '') + ' ' + fmtNum(s.p1, 2) + ' → ' + (s.d2 || '') + ' ' + fmtNum(s.p2, 2) +
        '\n銘柄 ' + (s.stockCount || 0) + '社(上昇 ' + (s.upCount || 0) + '社)の中央値 ' + fmtPct(m);
      return '<div class="sc-row" title="' + esc(tip) + '">' +
        '<span class="sc-name">' + esc(s.name) + '</span>' +
        '<span class="sc-bar">' + barOf(v, 'idx') + barOf(m, 'med') + lines + '</span>' +
        '<span class="sc-val pct ' + pctClass(v) + '">' + fmtPct(v) + '</span>' +
        '<span class="sc-val pct ' + pctClass(m) + '">' + fmtPct(m) + '</span></div>';
    }).join('');
    $('sectorChart').innerHTML = secs.length ? head + body : '';

    var up = vals.length ? secs.filter(function (s) { return s.changePct > 0; }).length : 0;
    var down = secs.filter(function (s) { return s.changePct < 0; }).length;
    var base = topix || secs[0];
    $('sectorCaption').textContent = secs.length
      ? '33業種 ・' + base.d1 + ' の終値 → ' + base.d2 + ' の終値 ・上昇 ' + up + ' / 下落 ' + down
      : '';
  }

  //---------------------------------------------------------------- 出来高一覧
  // 銘柄ごとの期間の出来高(起点の翌営業日〜期間末の合計)と、普段(起点までの20営業日)の1日平均との比。
  // 期間「1日」のときだけ「普段の◯倍以上だけ」で絞れる。絞り込みは画面側だけで行う(しきい値を変えてもDBを引かない)
  function selectedVolSectors() {
    return Array.prototype.map.call(
      document.querySelectorAll('.volseccb:checked'), function (c) { return c.value; }
    );
  }

  function runVolume() {
    var from = $('dFrom').value, to = $('dTo').value;
    if (!from || !to) { setStatus('開始日と終了日を入れてください', true); return; }
    var p = new URLSearchParams();
    var secs = selectedVolSectors();
    if (secs.length) p.set('sectors', secs.join(','));
    p.set('from', from);
    p.set('to', to);
    p.set('minDays', $('optMinDays').value || '0');
    p.set('excludeFund', $('optFund').checked ? '1' : '0');
    p.set('excludeDelisted', $('optDelisted').checked ? '1' : '0');

    setStatus('取得中…');
    $('runBtn').disabled = true;
    fetch(BASE_PATH + '/api/volume?' + p.toString())
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
          return j;
        });
      })
      .then(function (j) {
        vol.rows = j.rows;
        vol.cal = j.cal;
        vol.sortKey = 'volume'; vol.sortAsc = false;
        updateVolSortIndicators();
        applySpikeAvailability();
        renderVolTable();

        $('empty').hidden = true;
        $('tabs').hidden = true;
        $('paneTable').hidden = true;
        $('paneChart').hidden = true;
        $('paneSector').hidden = true;
        $('paneVolume').hidden = false;

        var names = {};
        (meta ? meta.sectors : []).forEach(function (s) { names[s.code] = s.name; });
        var sn = j.params.sectors.map(function (c) { return names[c] || c; });
        var opt = [];
        if (j.params.minDays > 0) opt.push('最低' + j.params.minDays + '営業日');
        if (!j.params.excludeFund) opt.push('ETF含む');
        if (!j.params.excludeDelisted) opt.push('上場廃止含む');
        $('summaryText').textContent = '出来高一覧　/　' +
          (sn.length ? '33業種: ' + sn.slice(0, 4).join('・') + (sn.length > 4 ? ' ほか' + (sn.length - 4) : '') : '全銘柄') +
          '　/　' + j.params.from + ' 〜 ' + j.params.to + (opt.length ? '　/　' + opt.join('・') : '');
        collapseFilter(true);
        setStatus(j.notice && j.notice.length ? j.notice.join(' ') : '');
      })
      .catch(function (e) { setStatus(e.message, true); })
      .finally(function () { $('runBtn').disabled = false; });
  }

  /** 普段比での絞り込みは期間「1日」のときだけ使える */
  function applySpikeAvailability() {
    var ok = !!(vol.cal && vol.cal.oneDay);
    $('optVolSpike').disabled = !ok;
    $('volRatio').disabled = !ok;
    $('volSpikeCtl').classList.toggle('disabled', !ok);
    $('volSpikeHint').textContent = ok ? '' : '(期間が1日のときに使えます)';
  }

  function spikeOn() {
    return !!(vol.cal && vol.cal.oneDay) && $('optVolSpike').checked;
  }

  /** 表に出す行(普段比の絞り込みを掛けたもの) */
  function visibleVolRows() {
    if (!spikeOn()) return vol.rows;
    var th = Number($('volRatio').value);
    if (!(th > 0)) return vol.rows;
    return vol.rows.filter(function (r) { return r.ratio !== null && r.ratio !== undefined && r.ratio >= th; });
  }

  function sortVolRows() {
    var k = vol.sortKey, asc = vol.sortAsc;
    vol.rows.sort(function (a, b) {
      var av = a[k], bv = b[k];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      var r = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), 'ja');
      return asc ? r : -r;
    });
  }

  function updateVolSortIndicators() {
    Array.prototype.forEach.call(document.querySelectorAll('th.vsortable'), function (th) {
      if (th.dataset.key === vol.sortKey) th.setAttribute('aria-sort', vol.sortAsc ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
  }

  function fmtRatio(v) {
    return v === null || v === undefined ? '—' : Number(v).toFixed(2) + '倍';
  }

  function renderVolTable() {
    sortVolRows();
    var list = visibleVolRows();
    var th = Number($('volRatio').value) || 0;
    $('volBody').innerHTML = list.map(function (r) {
      var pc = pctClass(r.changePct);
      var splitBadge = r.splitCount > 0
        ? '<span class="badge" title="期間中または普段の20営業日の間に株式分割・併合が' + r.splitCount + '回">分割' + r.splitCount + '</span>'
        : '';
      var hi = r.ratio !== null && r.ratio !== undefined && th > 0 && r.ratio >= th;
      return '<tr data-code="' + esc(r.code) + '">' +
        codeCell(r.code) +
        nameCell(r, splitBadge) +
        '<td class="num-col">' + fmtNum(r.volume, 0) + '</td>' +
        '<td class="num-col">' + fmtNum(r.avgVolume, 0) + '</td>' +
        '<td class="num-col dim" title="' + esc((r.baseDays || 0) + '営業日の平均') + '">' + fmtNum(r.baseAvg, 0) + '</td>' +
        '<td class="num-col' + (hi ? ' ratio-hi' : '') + '">' + fmtRatio(r.ratio) + '</td>' +
        '<td class="num-col">' + (r.turnover === null || r.turnover === undefined ? '—' : fmtNum(r.turnover / 1e6, 1)) + '</td>' +
        '<td class="num-col pct ' + pc + '">' + fmtPct(r.changePct) + '</td>' +
        '<td class="num-col">' + fmtNum(r.p2, 1) + '</td>' +
        '<td class="num-col dim">' + r.tradingDays + '</td>' +
        '<td class="dim">' + esc(r.market) + '</td>' +
        '<td class="dim">' + esc(r.sector33) + '</td>' +
        '</tr>';
    }).join('');

    var c = vol.cal || {};
    var span = c.oneDay ? c.d2 + ' の1日' : (c.next || '—') + ' 〜 ' + (c.d2 || '—');
    $('volCaption').textContent =
      (spikeOn() ? list.length + ' / ' + vol.rows.length + '銘柄(普段の' + th + '倍以上)' : vol.rows.length + '銘柄') +
      ' ・出来高: ' + span + ' ・普段: ' + (c.b0 || '—') + ' 〜 ' + (c.d1 || '—') + ' の1日平均';
  }

  function downloadVolCsv() {
    var list = visibleVolRows();
    if (list.length === 0) return;
    var head = ['コード', '企業名', '出来高', '出来高の日数', '1日平均', '普段の1日平均', '普段の日数', '普段比',
      '売買代金(円)', '騰落率(%)', '期間末', '営業日数', '分割回数', '起点日', '期間末日', '市場', '33業種'];
    var lines = [head.join(',')];
    list.forEach(function (r) {
      lines.push([
        r.code, r.name, r.volume, r.volDays, r.avgVolume, r.baseAvg, r.baseDays, r.ratio,
        r.turnover, r.changePct, r.p2, r.tradingDays, r.splitCount, r.d1, r.d2, r.market, r.sector33,
      ].map(function (v) {
        var s = String(v === null || v === undefined ? '' : v);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(','));
    });
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'volume_' + $('dFrom').value + '_' + $('dTo').value + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  //---------------------------------------------------------------- テーブル
  function sortRows() {
    var k = sortKey;
    rows.sort(function (a, b) {
      var av = a[k], bv = b[k];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      var r = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), 'ja');
      return sortAsc ? r : -r;
    });
  }

  function updateSortIndicators() {
    Array.prototype.forEach.call(document.querySelectorAll('th.sortable'), function (th) {
      if (th.dataset.key === sortKey) {
        th.setAttribute('aria-sort', sortAsc ? 'ascending' : 'descending');
      } else {
        th.removeAttribute('aria-sort');
      }
    });
  }

  function renderTable() {
    sortRows();
    var html = rows.map(function (r) {
      var pc = pctClass(r.changePct);
      var w = Math.min(50, Math.abs(r.changePct || 0) / maxAbsPct * 50);
      var bar = '<div class="bar">' +
        (r.changePct > 0
          ? '<i class="up" style="width:' + w + '%"></i>'
          : (r.changePct < 0 ? '<i class="down" style="width:' + w + '%"></i>' : '')) +
        '</div>';
      var splitBadge = r.splitCount > 0
        ? '<span class="badge" title="期間中に株式分割・併合が' + r.splitCount + '回">分割' + r.splitCount + '</span>'
        : '';
      return '<tr data-code="' + esc(r.code) + '"' + (selected.has(r.code) ? ' class="selected"' : '') + '>' +
        '<td class="c-sel"><input type="checkbox" class="rowcb"' + (selected.has(r.code) ? ' checked' : '') + '></td>' +
        codeCell(r.code) +
        nameCell(r, splitBadge) +
        '<td class="num-col pct ' + pc + '">' + fmtPct(r.changePct) + '</td>' +
        '<td class="bar-cell">' + bar + '</td>' +
        '<td class="num-col">' + fmtNum(r.p1, 1) + '</td>' +
        '<td class="num-col">' + fmtNum(r.p2, 1) + '</td>' +
        '<td class="num-col ' + pc + '">' + fmtNum(r.diff, 1) + '</td>' +
        '<td class="num-col dim">' + r.tradingDays + '</td>' +
        '<td class="dim">' + esc(r.market) + '</td>' +
        '<td class="dim">' + esc(r.sector33) + '</td>' +
        '<td class="tags" title="' + esc(tagText(r.tags, false)) + '">' + esc(tagText(r.tags, true)) + '</td>' +
        '</tr>';
    }).join('');
    $('resultBody').innerHTML = html;
    $('selAll').checked = false;
    updateSelButton();
  }

  function updateSelButton() {
    $('chartSelBtn').disabled = selected.size === 0;
    $('chartSelBtn').textContent = selected.size === 0
      ? '選択をグラフ表示'
      : '選択' + selected.size + '件をグラフ表示';
  }

  //---------------------------------------------------------------- チャートに重ねる材料
  //
  // 材料(原油・金利など)は材料のページ(/events)と同じ系列。指数表示のときだけ線が出る。
  // データは2026-05-22から(日本10年金利・SOX・VIXは2026-07-22から)なので、
  // それより前の期間を指定しても、その手前には線が出ない。
  var EXT_SELS = { chart: ['extA', 'extB'], sector: ['extSA', 'extSB'] };

  function fillExtSelects(list) {
    var opts = '<option value="">なし</option>' + list.map(function (e) {
      return '<option value="' + esc(e.code) + '">' + esc(e.label) + '</option>';
    }).join('');
    ['extA', 'extB', 'extSA', 'extSB'].forEach(function (id) { $(id).innerHTML = opts; });
  }

  /** 選んだ材料(重複は除く)。2件まで。which は 'chart'(銘柄) か 'sector'(33業種) */
  function extCodes(which) {
    var ids = EXT_SELS[which || 'chart'];
    var a = $(ids[0]).value, b = $(ids[1]).value;
    var out = [];
    if (a) out.push(a);
    if (b && b !== a) out.push(b);
    return out;
  }

  function setExtParam(p, which) {
    var codes = extCodes(which);
    if (codes.length) p.set('ext', codes.join(','));
    else p.delete('ext');
    return p;
  }

  var EXT_NOTE = '材料は指数表示のグラフにだけ出ます。材料のデータは2026-05-22から' +
    '(日本10年金利・日本20年金利・SOX・VIX・SKEWは2026-07-22から)で、それより前には線が出ません。';

  /** 材料を選び直したとき、今出ているグラフをその場で描き直す */
  function onExtChange() {
    $('extNote').hidden = !extCodes('chart').length;
    $('extNote').textContent = EXT_NOTE;
    var src = $('chartFrame').src;
    if (!src) return;
    var u = new URL(src, location.href);
    setExtParam(u.searchParams, 'chart');
    $('chartFrame').src = u.pathname + '?' + u.searchParams.toString();
    $('chartOpenBtn').href = $('chartFrame').src;
  }

  //---------------------------------------------------------------- 33業種のグラフ(横棒 / 折れ線)
  //
  // 折れ線は銘柄のチャートと同じ形(1業種1グラフ)。/sector-chart が返すHTMLを iframe に出す。
  // 材料(金利・原油・SOXなど)も銘柄のチャートと同じように重ねられる。
  var sectorView = 'bar';

  function sectorChartUrl() {
    var p = new URLSearchParams();
    p.set('from', $('dFrom').value);
    p.set('to', $('dTo').value);
    setExtParam(p, 'sector');
    return BASE_PATH + '/sector-chart?' + p.toString();
  }

  function loadSectorFrame() {
    var url = sectorChartUrl();
    $('sectorFrame').src = url;
    $('sectorOpenBtn').href = url;
  }

  function setSectorView(name) {
    sectorView = name;
    $('secViewBar').setAttribute('aria-pressed', name === 'bar' ? 'true' : 'false');
    $('secViewLine').setAttribute('aria-pressed', name === 'line' ? 'true' : 'false');
    $('sectorChart').hidden = name !== 'bar';
    $('secBarLegend').hidden = name !== 'bar';
    $('sectorFrame').hidden = name !== 'line';
    $('secLineCtl').hidden = name !== 'line';
    $('extNoteSector').hidden = !(name === 'line' && extCodes('sector').length);
    $('extNoteSector').textContent = EXT_NOTE;
    if (name === 'line') loadSectorFrame();
  }

  function onExtChangeSector() {
    $('extNoteSector').hidden = !extCodes('sector').length;
    $('extNoteSector').textContent = EXT_NOTE;
    if (sectorView === 'line' && $('sectorFrame').src) loadSectorFrame();
  }

  //---------------------------------------------------------------- チャート
  function prepareChartUrl(params, order) {
    var p = new URLSearchParams(params.toString());
    p.set('limit', $('chartLimit').value || '30');
    p.set('order', order);
    setExtParam(p);
    var url = BASE_PATH + '/chart?' + p.toString();
    $('chartFrame').dataset.pending = url;
    $('chartOpenBtn').href = url;
    return url;
  }

  function showChart(url, caption) {
    $('chartFrame').src = url;
    $('chartOpenBtn').href = url;
    $('chartCaption').textContent = caption;
    $('empty').hidden = true;
    $('tabs').hidden = false;
    showTab('chart');
  }

  /** チャートの見出し。件数は入力欄の値ではなく、実際に描く銘柄数(一覧の件数と入力欄の小さいほう) */
  function chartCaptionText(order) {
    var n = Number($('chartLimit').value) || 30;
    var k = rows.length ? Math.min(n, rows.length) : n;
    return '騰落率' + (order === 'asc' ? '下位' : '上位') + k + '件';
  }

  function chartByOrder(order) {
    var p;
    try { p = buildParams(); } catch (e) { setStatus(e.message, true); return; }
    showChart(prepareChartUrl(p, order), chartCaptionText(order));
  }

  function chartBySelection() {
    if (selected.size === 0) return;
    var maxCodes = meta ? meta.limits.chartMaxCodes : 60;
    if (selected.size > maxCodes) {
      setStatus('一度に表示できる銘柄は' + maxCodes + '件までです(選択: ' + selected.size + '件)', true);
      return;
    }
    // 表の並び順のまま渡す
    var codes = rows.filter(function (r) { return selected.has(r.code); }).map(function (r) { return r.code; });
    var p = new URLSearchParams();
    p.set('codes', codes.join(','));
    p.set('from', $('dFrom').value);
    p.set('to', $('dTo').value);
    setExtParam(p);
    showChart(BASE_PATH + '/chart?' + p.toString(), '選択した' + codes.length + '銘柄');
  }

  //---------------------------------------------------------------- タブ
  function showTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('#tabs .tab'), function (t) {
      t.setAttribute('aria-selected', t.dataset.tab === name ? 'true' : 'false');
    });
    $('paneTable').hidden = name !== 'table';
    $('paneChart').hidden = name !== 'chart';
    $('paneSector').hidden = true;
    $('paneVolume').hidden = true;

    // チャートタブを初めて開いたときに読み込む(不要なクエリを避けるため)
    if (name === 'chart') {
      var f = $('chartFrame');
      if (!f.src && f.dataset.pending) {
        f.src = f.dataset.pending;
        $('chartCaption').textContent = chartCaptionText('desc');
      }
    }
  }

  /** タグ名の並びを表示用にする。short=true は短縮表記(無ければ日本語名)、false は日本語名。どちらも無ければタグ名のまま */
  function tagText(names, short) {
    var by = {};
    (meta ? meta.tags : []).forEach(function (t) { by[t.tagName] = t; });
    return names.map(function (n) {
      var t = by[n];
      if (!t) return n;
      return (short && t.shortLabel) || t.label || n;
    }).join('・');
  }

  //---------------------------------------------------------------- CSV
  function downloadCsv() {
    if (rows.length === 0) return;
    var head = ['コード', '企業名', '騰落率(%)', '起点', '期間末', '差', '営業日数',
      '分割回数', '起点日', '期間末日', '市場', '33業種', 'タグ'];
    var lines = [head.join(',')];
    rows.forEach(function (r) {
      lines.push([
        r.code, r.name, r.changePct, r.p1, r.p2, r.diff, r.tradingDays,
        r.splitCount, r.d1, r.d2, r.market, r.sector33, tagText(r.tags, true),
      ].map(function (v) {
        var s = String(v === null || v === undefined ? '' : v);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(','));
    });
    // Excelで文字化けしないようBOMを付ける
    var blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'performance_' + $('dFrom').value + '_' + $('dTo').value + '.csv';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  //---------------------------------------------------------------- イベント
  function bindEvents() {
    $('runBtn').addEventListener('click', run);
    $('editBtn').addEventListener('click', function () { collapseFilter(false); });
    $('panelSummary').addEventListener('click', function (ev) {
      if (ev.target.id !== 'editBtn') collapseFilter(false);
    });

    // 開いているタブ(33業種・タグ・銘柄コード)の選択だけを外す
    $('tagClear').addEventListener('click', function () {
      if (targetTab === 'code') { $('codeInput').value = ''; return; }
      var cls = targetTab === 'sector' ? '.seccb' : '.tagcb';
      Array.prototype.forEach.call(document.querySelectorAll(cls), function (c) { c.checked = false; });
    });

    // 33業種・タグ・銘柄コードのタブを押したら「絞り込みなし(全銘柄)」を外す(そのタブで選ぶつもりなので。2026-11-02 ユーザー要望)。
    // 「33業種のグラフ」はこのチェックを使わないので触らない
    $('targetTabs').addEventListener('click', function (ev) {
      var t = ev.target.closest('.tab');
      if (!t) return;
      if (t.dataset.target !== 'sectorChart' && t.dataset.target !== 'volume' && $('optAllStocks').checked) {
        $('optAllStocks').checked = false;
        applyAllStocks();
      }
      showTargetTab(t.dataset.target);
    });

    // 「絞り込みなし(全銘柄)」: ONの間は33業種・タグ・銘柄コードの選択UIを無効化する。
    // ページを開いたときは ON(2026-10-20 ユーザー要望。index.html の checked)。
    // タブ自体は押せるままにする(「33業種のグラフ」はこのチェックと関係なく開けるようにするため。2026-10-23)
    function applyAllStocks() {
      var on = $('optAllStocks').checked;
      $('tagGroups').classList.toggle('disabled', on);
      $('sectorBox').classList.toggle('disabled', on);
      $('sectorHead').classList.toggle('disabled', on);
      $('codeBox').classList.toggle('disabled', on);
      $('codeInput').disabled = on;
      $('tagClear').disabled = on;
      $('tagReq').hidden = on || targetTab === 'sectorChart';
    }
    $('optAllStocks').addEventListener('change', applyAllStocks);
    applyAllStocks();

    // 銘柄コードの欄で Enter → 表示
    $('codeInput').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); run(); }
    });

    $('presets').addEventListener('click', function (ev) {
      var b = ev.target.closest('.chip');
      if (!b) return;
      var to = $('dTo').value || isoToday();
      if (b.dataset.ytd) {
        $('dFrom').value = to.slice(0, 4) + '-01-01';
        markPreset('ytd');
      } else if (b.dataset.days === '1') {
        setStatus('');
        setPrevDay(to);
      } else if (b.dataset.days) {
        $('dFrom').value = shiftDays(to, Number(b.dataset.days));
        markPreset('d' + b.dataset.days);
      } else {
        var m = Number(b.dataset.months);
        $('dFrom').value = shiftMonths(to, m);
        markPreset('m' + m);
      }
    });

    ['dFrom', 'dTo'].forEach(function (id) {
      $(id).addEventListener('change', function () { markPreset(null); });
    });

    // 33業種タブ: 一括選択・解除(2026-12-04)
    $('secAll').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.seccb'), function (c) { c.checked = true; });
    });
    $('secClear').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.seccb'), function (c) { c.checked = false; });
    });

    // 出来高一覧: 33業種の一括選択・解除、並べ替え、普段比の絞り込み、CSV
    $('volSecAll').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.volseccb'), function (c) { c.checked = true; });
    });
    $('volSecClear').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.volseccb'), function (c) { c.checked = false; });
    });
    Array.prototype.forEach.call(document.querySelectorAll('th.vsortable'), function (th) {
      th.addEventListener('click', function () {
        var k = th.dataset.key;
        if (vol.sortKey === k) { vol.sortAsc = !vol.sortAsc; } else { vol.sortKey = k; vol.sortAsc = false; }
        updateVolSortIndicators();
        renderVolTable();
      });
    });
    $('optVolSpike').addEventListener('change', function () {
      // 絞り込んだときは普段比の高い順に並べる(並べ替えは見出しで変えられる)
      if ($('optVolSpike').checked) { vol.sortKey = 'ratio'; vol.sortAsc = false; updateVolSortIndicators(); }
      renderVolTable();
    });
    $('volRatio').addEventListener('input', function () { if (vol.rows.length) renderVolTable(); });
    $('volCsvBtn').addEventListener('click', downloadVolCsv);

    // ヘッダクリックで並べ替え
    Array.prototype.forEach.call(document.querySelectorAll('th.sortable'), function (th) {
      th.addEventListener('click', function () {
        var k = th.dataset.key;
        if (sortKey === k) { sortAsc = !sortAsc; } else { sortKey = k; sortAsc = false; }
        updateSortIndicators();
        renderTable();
      });
    });

    // 行のチェック(イベント委譲)
    $('resultBody').addEventListener('change', function (ev) {
      var cb = ev.target;
      if (!cb.classList.contains('rowcb')) return;
      var tr = cb.closest('tr');
      var code = tr.dataset.code;
      if (cb.checked) { selected.add(code); tr.classList.add('selected'); }
      else { selected.delete(code); tr.classList.remove('selected'); }
      updateSelButton();
    });

    $('selAll').addEventListener('change', function () {
      var on = $('selAll').checked;
      selected.clear();
      if (on) rows.forEach(function (r) { selected.add(r.code); });
      renderTable();
      $('selAll').checked = on;
    });

    $('chartTopBtn').addEventListener('click', function () { chartByOrder('desc'); });
    $('chartBottomBtn').addEventListener('click', function () { chartByOrder('asc'); });
    $('chartSelBtn').addEventListener('click', chartBySelection);
    $('extA').addEventListener('change', onExtChange);
    $('extB').addEventListener('change', onExtChange);
    $('extSA').addEventListener('change', onExtChangeSector);
    $('extSB').addEventListener('change', onExtChangeSector);
    $('secViewBar').addEventListener('click', function () { setSectorView('bar'); });
    $('secViewLine').addEventListener('click', function () { setSectorView('line'); });
    $('csvBtn').addEventListener('click', downloadCsv);

    $('tabs').addEventListener('click', function (ev) {
      var t = ev.target.closest('.tab');
      if (t) showTab(t.dataset.tab);
    });

    // Enterで実行
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) run();
    });
  }

  init();
})();
