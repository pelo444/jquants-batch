'use strict';

/**
 * シグナル (/demand。旧称 需給3階層) のフロントエンド。第一階層(マクロ)は市場のページのマクロタブ(marketMacro.js)へ移した。依存ライブラリなし。
 *
 * ============================================================
 * 【この画面の設計方針 — 表示層でここを潰すと3階層の意味が無くなる】
 *
 *  1. **NULL と 0 を区別する。** 値が無いセルは 0 でも空白でもなく — で出し、
 *     title に「なぜ無いのか」を持たせる。列ごとに理由が違う(NA_NOTE)。
 *  2. **「疑う列」を点灯より目立たせる。** 点灯した行を上から読む前に、
 *     その点灯が信用できるかを先に確かめるための列。枠付きのチップにして左に置く。
 *  3. **大量保有は向きを必ず見せる。** 退出報告でも点灯するので、
 *     LVS_RECENT_SUMMARY を折りたたまず全文を出す。省略しない。
 *  4. **確認順(SIGNAL_SCORE)を煽らない。** 大きいほど良い、という色付けをしない。
 *     列名も「スコア」ではなく「確認順」にしてある。
 *  5. **しきい値を文言に書かない。** params を変えた瞬間に嘘になるため、
 *     ラベルは閾値非依存にし、実際の値はフッターに1箇所だけ出す。
 *
 *  詳細は docs/DEMAND_SIGNAL_RUNBOOK.md の 3章・4章。
 * ============================================================
 */
(function () {
  var meta = null;            // /api/demand/meta
  var P = {};                 // しきい値
  var cache = {};             // タブごとの取得結果
  var state = { tab: 'lvsrank', detailCode: null };   // 最初に開くのは大量保有タブ(2026-12-06)

  var $ = function (id) { return document.getElementById(id); };

  //================================================================ 整形
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmt(v, d) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    if (!isFinite(n)) return null;
    return n.toLocaleString('ja-JP', {
      minimumFractionDigits: d === undefined ? 0 : d,
      maximumFractionDigits: d === undefined ? 0 : d,
    });
  }

  /**
   * 「値が無い」の表示。**0 にしない。空欄にもしない。**
   * どうして無いのかを必ず title に持たせる(列ごとに意味が違う)。
   */
  function na(reason) {
    return '<span class="na" title="' + esc(reason) + '">—</span>';
  }

  /** 列ごとの「無い」の意味。docs/DEMAND_SIGNAL_RUNBOOK.md 4章の表と対応する */
  var NA_NOTE = {
    price: '直近4か月にこの銘柄の株価の行がありません(上場前・売買停止・取込漏れのいずれか)',
    margin: '信用取引残高が公表されていません。営業日が2日以下の週(GW・年末年始)はJPXが集計・公表しません。残高ゼロではありません',
    marginRatio: '買残または売残が無いため計算できません。残高ゼロとは限りません',
    short: '残高割合0.5%以上の空売り残高報告がありません。空売りがゼロという意味ではなく、時価総額が大きい銘柄ほど普通に起きます',
    shortChg: '比べる時点に報告が無いため差が取れません',
    lvsRatio: '保有割合の記載が無い書類です。0%ではありません(共同保有者が2名以上の書類では親の合計欄が空になります)',
    lvsNone: 'この5年でこの銘柄の大量保有報告書の提出がありません。取込開始が2021-07-01なので、それ以前から保有し続けて以降1度も変更報告書を出していない大量保有者は現れません。「大量保有者がいない」という意味ではありません',
    lvsPrev: '前回割合が無いため差が取れません(新規の大量保有報告書、または割合の記載が無い書類)',
    inv: 'この週の投資部門別情報がありません。市場区分再編で終了した系列を選んでいないか確認してください',
    arb: 'この週の裁定取引残高がありません(JPXの週間資料を手動で取り込んでいます。バックナンバーは直近4年分のみ)',
    generic: 'この週・この銘柄のデータがありません。0という意味ではありません',
    fin: '財務情報または大株主状況の書類が取り込まれていません',
    lvsEv: '今回か前回の保有割合が取れない書類です(保有者が2名以上で、書類の合計欄が空)。種類が決まらないのでグループとランクもありません',
    lvsNoRank: '新規・増加以外の書類は表Xの集計の対象外なので、グループとランクはありません',
    lvsTopix: 'TOPIX構成銘柄ではありません(銘柄マスタの今の規模区分で判定。提出日時点の区分ではありません)',
  };

  function numCell(v, digits, reasonKey, suffix) {
    var s = fmt(v, digits);
    if (s === null) return na(NA_NOTE[reasonKey] || NA_NOTE.generic);
    return esc(s + (suffix || ''));
  }

  function dateCell(v, reasonKey) {
    if (!v) return na(NA_NOTE[reasonKey] || NA_NOTE.generic);
    return esc(v);
  }

  /** 前週比などの符号付き。色だけに頼らないよう符号を必ず数値に併記する */
  function signedCell(v, digits, reasonKey, suffix) {
    var s = fmt(v, digits);
    if (s === null) return na(NA_NOTE[reasonKey] || NA_NOTE.generic);
    var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
    return '<span class="pct ' + cls + '">' + (v > 0 ? '+' : '') + esc(s + (suffix || '')) + '</span>';
  }

  /** 倍率。2桁を超えたら「水準を見ろ」の注記を添える(上場直後は基準が小さく発散する) */
  function multCell(v, reasonKey) {
    var s = fmt(v, 2);
    if (s === null) return na(NA_NOTE[reasonKey] || NA_NOTE.generic);
    var big = v >= 10;
    return '<span class="strong-num"' +
      (big ? ' title="倍率が2桁です。上場直後などで基準(過去平均)そのものが小さい可能性があります。水準そのものを必ず見てください"' : '') +
      '>' + esc(s) + '×' + (big ? ' ⚠' : '') + '</span>';
  }

  /**
   * 空売り残高割合(報告者ごとの最新を持ち越した合計。個人を除く。ddl/21)。
   *   NULL         → 「個人以外の報告が一度も無い」。ゼロではない
   *   報告終了     → 全報告者の最新が0.5%未満。ゼロではない
   *   古い報告のみ → 0.5%以上の報告は残っているが全て失効扱い。実在するかもしれない
   */
  function shortRatioCell(r) {
    var s = fmt(r.shortRatioPct, 2);
    if (s === null || r.shortStatus === '報告なし') return na(NA_NOTE.short);
    if (r.shortStatus === '報告終了') {
      return '<span class="zero-report" title="全ての報告者の最新の報告が0.5%を割っています。残高がゼロという意味ではありません">' +
        esc(s) + '% <span class="badge">報告終了</span></span>';
    }
    if (r.shortStatus === '古い報告のみ') {
      return '<span class="zero-report" title="0.5%以上の報告は残っていますが、計算日から' + P.shortStaleDays +
        '日を過ぎていて合計に入れていません。報告は残高が0.1pt以上動かないと出ないので、実在する残高かもしれません">' +
        esc(s) + '% <span class="badge">古い報告のみ</span></span>';
    }
    return esc(s) + '%';
  }

  //================================================================ 疑う列
  /**
   * 点灯を読む前に見る列。**点灯より目立たせる。**
   * docs/DEMAND_SIGNAL_RUNBOOK.md 3章 Step1 の表がそのまま入っている。
   */
  function doubtChips(r) {
    var out = [];
    function add(label, why) { out.push({ label: label, why: why }); }

    if (!r.priceDate) {
      add('株価の行が無い', NA_NOTE.price);
    }
    if (r.splitFlag === 'Y') {
      add('分割あり', '直近20営業日以内に株式分割・併合があります。出来高の株数基準が途中で変わっているので、出来高倍率をそのまま信じないでください');
    }
    if (r.marginSeasonWarn === 'CROSS') {
      add('つなぎ売り期', '3月・9月の権利付最終日前の申込日です。優待・配当のつなぎ売り(クロス取引)で信用売残が一時的に膨らみ、権利落ち後に反対売買で消えます。前週比ではなく前年同期と比べてください');
    }
    if (r.avgVolN !== null && r.avgVolN !== undefined && r.avgVolN < P.minAvgVolN) {
      add('20日平均が不成立 n=' + r.avgVolN,
        '20日平均出来高に使えた営業日が足りません(上場直後・売買停止明け)。出来高急増は判定対象外になっています');
    }
    if (r.marginShrtN13w !== null && r.marginShrtN13w !== undefined && r.marginShrtN13w < P.minShrtN) {
      add('売残の基準が不揃い n=' + r.marginShrtN13w,
        '過去13週のうち売残>0だった週が足りません。売り方がいない銘柄に増加率は定義できないため、売残の増加は判定対象外になっています');
    }
    if (r.shortStaleCnt > 0) {
      add('失効扱いの空売り報告 ' + r.shortStaleCnt + '件',
        '計算日から' + P.shortStaleDays + '日を過ぎた0.5%以上の報告が' + r.shortStaleCnt +
        '件あり、残高割合の合計に入れていません。報告は残高が0.1pt以上動かないと出ないため、実在する残高かもしれません(合計は過小の可能性)');
    }
    if (r.lvsGrpCntStale > 0) {
      add('大量保有が古い ' + r.lvsGrpCntStale + '/' + r.lvsGrpCnt + 'グループ',
        '最終報告が1年以上前の保有グループがこれだけあります。5%を割ると報告義務が切れて更新されないため、合計%は過去の姿です');
    }
    if (r.lvsGrpCntNoratio > 0) {
      add('割合不明 ' + r.lvsGrpCntNoratio + 'グループ',
        '保有割合の記載が無い書類のグループです(共同保有者2名以上)。合計%はその分だけ過小に出ています。0%とみなしていません');
    }
    if (r.marginShrtVs13w !== null && r.marginShrtVs13w !== undefined && r.marginShrtVs13w >= 10) {
      add('売残倍率が2桁',
        '過去13週平均そのものが小さい可能性があります(上場直後など)。倍率ではなく売残の水準を見てください');
    }
    if (r.lvsRecentDocs > 0 && r.lvsRecentMaterial === 0) {
      add('報告は出たが動きなし',
        '直近に大量保有報告書は提出されましたが、実質的な変化(新規・退出・1pt以上の増減・割合不明)ではありませんでした');
    }
    return out;
  }

  function doubtCell(r) {
    var chips = doubtChips(r);
    if (chips.length === 0) return '<span class="doubt-none">—</span>';
    return '<span class="doubt">' + chips.map(function (c) {
      return '<span class="doubt-chip" title="' + esc(c.why) + '">⚠ ' + esc(c.label) + '</span>';
    }).join('') + '</span>';
  }

  function signalsCell(r) {
    if (!r.signals) return '<span class="doubt-none">—</span>';
    return '<span class="sigs">' + r.signals.split(/\s+/).filter(Boolean).map(function (s) {
      return '<span class="sig-chip">' + esc(s) + '</span>';
    }).join('') + '</span>';
  }

  /**
   * 大量保有の直近サマリー。**折りたたまない・省略しない。**
   * 「NAME:方向 12.34%(+1.09pt)[形式的]」を ' / ' で連ねた文字列を、方向だけ色分けする。
   */
  var DIR_CLASS = {
    '買い増し': 'dir-buy', '売り減らし': 'dir-sell', '新規': 'dir-new',
    '退出': 'dir-exit', '変化なし': 'dir-none', '割合なし': 'dir-noratio',
  };
  function summaryHtml(text) {
    return text.split(' / ').map(function (part) {
      var m = /^([\s\S]*):(割合なし|退出|新規|買い増し|売り減らし|変化なし)([\s\S]*)$/.exec(part);
      if (!m) return esc(part);
      var dirCls = DIR_CLASS[m[2]] || '';
      var title = m[2] === '割合なし'
        ? ' title="保有割合の記載が無い書類です。0%でも変化なしでもありません"' : '';
      var rest = esc(m[3]).replace(/\[形式的\]/g, '<span class="formal">[形式的]</span>');
      return esc(m[1]) + ' <span class="dir ' + dirCls + '"' + title + '>' + esc(m[2]) + '</span>' + rest;
    }).join('　/　');
  }

  //================================================================ 汎用テーブル
  /**
   * cols: [{ key, label, grp, num:boolean, title, html(row), csv(row), sortVal(row) }]
   * opts: { pick:boolean, subRow(row)->html|null, order:[key,asc] }
   */
  /** 表の見出しではグループ名の先頭の丸数字(①〜⑨)を外す。読む順番は列の並びで伝わる。CSV の列名はそのまま */
  function grpLabel(s) {
    return String(s).replace(/^[①-⑨]\s*/, '');
  }

  function renderTable(tableEl, cols, rows, opts) {
    opts = opts || {};
    var sortKey = opts.sortKey || null;
    var sortAsc = !!opts.sortAsc;
    // opts.mainKeys があるときは、その列だけを表に出し、残りは行をクリックすると開く段に出す
    var detailCols = [];
    if (opts.mainKeys) {
      detailCols = cols.filter(function (c) { return opts.mainKeys.indexOf(c.key) < 0; });
      cols = cols.filter(function (c) { return opts.mainKeys.indexOf(c.key) >= 0; });
    }
    var opened = {};

    // 開いた段では、各グループの残りの項目を、そのグループの列(代表列)の真下に縦に並べる。
    // 代表列 = 表に出している列のうち、そのグループで最初の列。代表列の無いグループは最後の列の下に出す
    var repOf = {};      // 代表列の key → その下に出す列
    detailCols.forEach(function (c) {
      var rep = cols.filter(function (m) { return m.grp === c.grp; })[0] || cols[cols.length - 1];
      (repOf[rep.key] = repOf[rep.key] || []).push(c);
    });

    function detailRowHtml(r) {
      return '<tr class="detail-row">' + cols.map(function (m) {
        var list = repOf[m.key] || [];
        return '<td class="' + (list.length ? 'rep-col' : '') + '">' + list.map(function (c) {
          return '<div class="ditem"><span class="dk"' + (c.title ? ' title="' + esc(c.title) + '"' : '') + '>' +
            esc(c.label) + '</span><span class="dv">' +
            (c.html ? c.html(r) : esc(r[c.key] === null || r[c.key] === undefined ? '' : r[c.key])) + '</span></div>';
        }).join('') + '</td>';
      }).join('') + '</tr>';
    }

    function headHtml() {
      var groups = [];
      cols.forEach(function (c) {
        var g = c.grp || '';
        if (groups.length && groups[groups.length - 1].name === g) groups[groups.length - 1].n++;
        else groups.push({ name: g, n: 1 });
      });
      var h1 = '<tr class="grp">' + groups.map(function (g, i) {
        return '<th colspan="' + g.n + '"' + (i > 0 ? ' class="grp-start"' : '') + '>' +
          esc(grpLabel(g.name)) + '</th>';
      }).join('') + '</tr>';

      var gi = 0, left = groups[0] ? groups[0].n : 0;
      var h2 = '<tr class="col">' + cols.map(function (c) {
        var first = left === (groups[gi] ? groups[gi].n : 0);
        left--;
        if (left === 0) { gi++; left = groups[gi] ? groups[gi].n : 0; }
        var cls = [];
        if (c.num) cls.push('num-col');
        if (gi > 0 && first && groups[0]) cls.push('');
        if (c.sortable !== false) cls.push('sortable');
        var aria = sortKey === c.key ? ' aria-sort="' + (sortAsc ? 'ascending' : 'descending') + '"' : '';
        return '<th class="' + cls.join(' ') + '" data-key="' + esc(c.key) + '"' + aria +
          (c.title ? ' title="' + esc(c.title) + '"' : '') + '>' + esc(c.label) + '</th>';
      }).join('') + '</tr>';
      return h1 + h2;
    }

    function bodyHtml(list) {
      if (list.length === 0) {
        return '<tr><td colspan="' + cols.length + '" class="dim">該当する行がありません。</td></tr>';
      }
      return list.map(function (r) {
        var tds = cols.map(function (c) {
          return '<td class="' + (c.num ? 'num-col ' : '') + (c.cls || '') + (repOf[c.key] ? ' rep-col' : '') + '">' +
            (c.html ? c.html(r) : esc(r[c.key] === null || r[c.key] === undefined ? '' : r[c.key])) +
            '</td>';
        }).join('');
        var attrs = opts.pick ? ' class="pick' + (state.detailCode === r.code ? ' active' : '') +
          '" data-code="' + esc(r.code) + '"' : '';
        if (detailCols.length) {
          attrs = ' class="expand' + (opened[r.code] ? ' open' : '') + '" data-code="' + esc(r.code) + '"';
        }
        var main = '<tr' + attrs + '>' + tds + '</tr>';
        if (detailCols.length && opened[r.code]) {
          main += detailRowHtml(r);
        }
        var sub = opts.subRow ? opts.subRow(r) : null;
        if (sub) {
          main += '<tr class="summary-row"><td colspan="' + cols.length + '">' + sub + '</td></tr>';
        }
        return main;
      }).join('');
    }

    function sorted() {
      if (!sortKey) return rows;
      var col = cols.filter(function (c) { return c.key === sortKey; })[0];
      if (!col) return rows;
      var val = col.sortVal || function (r) { return r[sortKey]; };
      return rows.slice().sort(function (a, b) {
        var x = val(a), y = val(b);
        if (x === null || x === undefined) return 1;   // 「無い」は常に末尾
        if (y === null || y === undefined) return -1;
        if (typeof x === 'string' || typeof y === 'string') {
          x = String(x); y = String(y);
          return sortAsc ? (x < y ? -1 : x > y ? 1 : 0) : (x > y ? -1 : x < y ? 1 : 0);
        }
        return sortAsc ? x - y : y - x;
      });
    }

    function paint() {
      tableEl.querySelector('thead').innerHTML = headHtml();
      tableEl.querySelector('tbody').innerHTML = bodyHtml(sorted());
    }

    tableEl.onclick = function (ev) {
      var th = ev.target.closest ? ev.target.closest('th.sortable') : null;
      if (th) {
        var k = th.getAttribute('data-key');
        var hit = cols.filter(function (c) { return c.key === k; })[0];
        if (sortKey === k) sortAsc = !sortAsc; else { sortKey = k; sortAsc = !!(hit && hit.ascFirst); }
        paint();
        return;
      }
      if (opts.pick) {
        var tr = ev.target.closest ? ev.target.closest('tr.pick') : null;
        if (tr && opts.onPick) opts.onPick(tr.getAttribute('data-code'));
      }
      if (detailCols.length) {
        var er = ev.target.closest ? ev.target.closest('tr.expand') : null;
        if (er) {
          var code = er.getAttribute('data-code');
          opened[code] = !opened[code];
          paint();
        }
      }
    };
    paint();
  }

  //================================================================ CSV
  function toCsv(cols, rows) {
    function q(v) {
      var s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var head = cols.map(function (c) {
      return q((c.grp ? c.grp + '_' : '') + c.label);
    }).join(',');
    var body = rows.map(function (r) {
      return cols.map(function (c) {
        return q(c.csv ? c.csv(r) : r[c.key]);
      }).join(',');
    }).join('\n');
    return '﻿' + head + '\n' + body + '\n';
  }

  function downloadCsv(name, cols, rows) {
    var blob = new Blob([toCsv(cols, rows)], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name + '_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  //================================================================ 通信
  function api(path) {
    return fetch(path).then(function (r) {
      if (r.ok) return r.json();
      return r.json().then(function (e) { throw new Error(e.error || ('HTTP ' + r.status)); },
        function () { throw new Error('HTTP ' + r.status); });
    });
  }

  function setStatus(el, msg, isError) {
    el.textContent = msg || '';
    el.className = 'status' + (isError ? ' error' : '');
  }

  //================================================================ 鮮度
  // 画面に出す名前。サーバー側の名前(demandQuery.js の正常範囲の表のキー)は変えず、表示のときだけ補足の括弧を外す
  function freshLabel(name) {
    return String(name || '').replace('(出来高)', '').replace('(手動取込)', '');
  }

  function renderFreshness(rows, marginChecks) {
    var late = rows.filter(function (r) { return r.state === 'late'; });
    // 1つのデータ = 名前・日付・○日前 の3つのセル。広い幅では列(横並び)、狭い幅では行(縦並び)になる(demand.css)
    $('freshnessList').innerHTML = rows.map(function (r) {
      var cls = 'fc' + (r.state === 'late' ? ' late' : '');
      var title = r.note +
        (r.measured && r.maxDays !== null
          ? '(実測にもとづく正常範囲: 0〜' + r.maxDays + (r.unit || '日') + ')'
          : '(正常範囲は未実測。公表スケジュールからの目安です。日付だけを見てください)');
      var t = ' title="' + esc(title) + '"';
      return '<span class="' + cls + ' fc-name"' + t + '>' + esc(freshLabel(r.dataName)) + '</span>' +
        '<span class="' + cls + ' fc-date"' + t + '>' +
          (r.latest ? esc(String(r.latest).slice(5)) : na('このテーブルに1件もデータがありません')) + '</span>' +
        '<span class="' + cls + ' fc-days"' + t + '>' + (r.daysBehind === null || r.daysBehind === undefined
          ? '' : esc(r.daysBehind) + esc(r.unit || '日') + '前') + '</span>';
    }).join('');

    var head = $('freshness').querySelector('.freshness-head span');
    if (late.length > 0) {
      head.innerHTML = '<strong class="pct down">' + late.length +
        '件が実測の正常範囲より遅れています(' +
        esc(late.map(function (r) { return freshLabel(r.dataName); }).join('・')) +
        ')。シグナルを読む前に取込を確認してください。</strong>';
    } else {
      head.textContent = '';
    }
    // 信用残の要確認(marginCheck.js)。週の値は週の最後の申込日を使うので、その日が週の最後のうちは影響する
    var mw = $('marginWarn');
    if (marginChecks && marginChecks.length) {
      mw.innerHTML = marginChecks.map(function (c) {
        return '<span class="sym-warn">⚠</span> ' + esc(c.text) +
          '。この日がその週の最後の申込日のうちは、3階層の信用残を使う値がこの日の値になります';
      }).join('<br>');
      mw.hidden = false;
    } else {
      mw.hidden = true;
    }
  }

  //================================================================ フッター
  function renderCalib() {
    var items = [
      ['出来高倍率', P.volMultTh + '倍', '20日平均出来高の何倍で点灯させるか'],
      ['20日平均の最低営業日数', P.minAvgVolN + '日', 'これ未満は出来高急増を判定しない'],
      ['売残倍率', P.shrtMultTh + '倍', '信用売残 ÷ 自分の過去13週平均売残'],
      ['売残の基準週数', P.minShrtN + '週', '過去13週のうち売残>0だった週数の下限'],
      ['大量保有の直近', P.lvsDaysTh + '日', 'これ以内の提出を「直近」とする'],
      ['実質的な変化幅', (P.lvsMinChg * 100).toFixed(0) + 'pt', 'これ未満の変更報告は形式的とみなす'],
      ['大量保有の鮮度', P.lvsStaleDays + '日', 'これより古い報告を「古い」扱いにする'],
      ['空売り残高の増加幅', (P.shortChgTh * 100).toFixed(1) + 'pt', P.shortChgDays + '日前の持ち越し合計からこれ以上増えたら点灯'],
      ['空売り報告の失効', P.shortStaleDays + '日', '計算日からこれを過ぎた報告は残高の合計に入れない'],
      ['全銘柄版の流動性', (P.minTurnover20d / 100000000).toFixed(1) + '億円',
        '20日平均売買代金の下限(全銘柄から探すときのみ)'],
    ];
    $('calib').innerHTML =
      '<div>いま使っているしきい値(最後に実データで較正したのは <strong>' +
      esc(meta.calibratedAt) + '</strong>)。' +
      'ウォッチリストの顔ぶれを入れ替えたら較正し直してください' +
      '(<code>queries/sql/demand_signal_detection.sql</code> の 05〜11)。</div>' +
      '<div class="calib-grid">' + items.map(function (it) {
        return '<span title="' + esc(it[2]) + '">' + esc(it[0]) + ' <code>' + esc(it[1]) + '</code></span>';
      }).join('') + '</div>';
  }

  //================================================================ タブ
  var LOADERS = {};
  function showTab(name) {
    state.tab = name;
    Array.prototype.forEach.call($('tabs').querySelectorAll('.tab'), function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === name));
    });
    $('paneSignal').hidden = name !== 'signal';
    $('paneWatchlist').hidden = name !== 'watchlist';
    $('paneLvsRank').hidden = name !== 'lvsrank';
    $('paneScreen').hidden = name !== 'screen';
    if (LOADERS[name]) LOADERS[name]();
    try { history.replaceState(null, '', '#' + name); } catch (e) { /* 無視 */ }
  }

  //================================================================ 列の組み立て
  function fail(el, err) {
    el.innerHTML = '<span class="status error">' + esc(err.message || String(err)) + '</span>';
  }

  // 銘柄コードは4桁で出す(J-Quants の5桁 67520 → 6752。285A0 → 285A)。CSV はデータのままの5桁
  function short(code) { return code && code.length === 5 && code[4] === '0' ? code.slice(0, 4) : code; }

  /** 銘柄の2列。市場区分と業種は title に逃がす(横幅を食うだけで毎回は見ない) */
  function codeCols(grp) {
    return [
      { key: 'code', label: 'コード', grp: grp, cls: 'code', html: function (r) { return esc(short(r.code)); } },
      {
        key: 'coName', label: '銘柄名', grp: grp, cls: 'name',
        html: function (r) {
          var sub = [r.marketName, r.sector33Name].filter(Boolean).join(' / ');
          return '<span' + (sub ? ' title="' + esc(sub) + '"' : '') + '>' + esc(r.coName) + '</span>';
        },
      },
    ];
  }

  /**
   * 大量保有の保有グループ数。
   * **0 を「大量保有者がいない」と読ませない。** 取込開始が 2021-07-01 なので、
   * それ以前から保有し続けて以降1度も変更報告書を出していない株主は現れない。
   */
  function grpCntCell(r) {
    var n = r.lvsGrpCnt;
    if (n === null || n === undefined) return na(NA_NOTE.lvsNone);
    if (Number(n) !== 0) return esc(String(n));
    // 0 には2通りある。どちらなのかを言わずに 0 とだけ出さない。
    //   書類そのものが無い      … この5年で動きが無かった(取込開始は2021-07-01)
    //   書類はあるが5%以上が0件 … 全員が退出した後(売り抜けが終わっている)
    var all = r.lvsGrpCntAll;
    if (all !== null && all !== undefined && Number(all) > 0) {
      return '<span class="zero-report" title="大量保有報告書はありますが、5%以上を保有しているグループが0件です。全員が5%未満へ退出した後の姿で、「大量保有者がいない」とは別の状態です">0 ' +
        '<span class="badge">全員退出(全' + esc(String(all)) + 'G)</span></span>';
    }
    return '<span class="zero-report" title="' + esc(NA_NOTE.lvsNone) + '">0 ' +
      '<span class="badge">この5年で動きなし</span></span>';
  }

  /** 合計%。グループが0件のときは「0%」ではなく「この5年で動きが無かった」 */
  function lvsTotalCell(r) {
    if (Number(r.lvsGrpCnt) === 0) return na(NA_NOTE.lvsNone);
    return numCell(r.lvsTotalPct, 2, 'lvsRatio', '%');
  }

  //================================================================ 第三階層
  /**
   * 列の並びは docs/DEMAND_SIGNAL_RUNBOOK.md 3章の読む順番そのもの。
   *   ① 疑う列 → ② 点灯 → ③〜⑥ 点灯の材料
   * **疑う列を点灯の左に置く。** 並び順で読む順番を強制する。
   */
  function signalCols(scope) {
    var watch = scope === 'watchlist';
    var cols = codeCols('銘柄').concat([
      {
        key: 'doubt', label: 'この点灯を疑う理由', grp: '① 疑う', sortable: false, cls: 'doubt-col',
        html: doubtCell,
        csv: function (r) {
          return doubtChips(r).map(function (c) { return c.label; }).join(' / ');
        },
      },
      {
        key: 'signalScore', label: '確認順', grp: '② 点灯', num: true, cls: 'rank',
        title: '点灯した数',
        html: function (r) { return esc(String(r.signalScore)); },
      },
      {
        key: 'signals', label: '点灯したシグナル', grp: '② 点灯', sortable: false, cls: 'sig-col',
        html: signalsCell, csv: function (r) { return r.signals || ''; },
      },

      {
        key: 'volVs20d', label: '倍率', grp: '③ 出来高', num: true,
        title: '直近の出来高 ÷ 20日平均出来高(直近日を含まない平均)',
        html: function (r) { return multCell(r.volVs20d, 'price'); },
      },
      {
        key: 'volume', label: '出来高', grp: '③ 出来高', num: true,
        html: function (r) { return numCell(r.volume, 0, 'price'); },
      },
      {
        key: 'avgVol20d', label: '20日平均', grp: '③ 出来高', num: true,
        html: function (r) { return numCell(r.avgVol20d, 0, 'price'); },
      },
      {
        key: 'avgVolN', label: 'n', grp: '③ 出来高', num: true,
        title: '20日平均に使えた営業日数。少ないと「20日平均」ではありません',
        html: function (r) { return numCell(r.avgVolN, 0, 'price'); },
      },
      {
        key: 'priceDate', label: '株価日', grp: '③ 出来高',
        html: function (r) { return dateCell(r.priceDate, 'price'); },
      },

      {
        key: 'marginShrtVs13w', label: '13週比', grp: '④ 信用売残', num: true,
        title: '信用売残 ÷ 自分の過去13週平均売残。直近比と長期比の両方が高いかを見ます(片方だけなら弱い)',
        html: function (r) { return multCell(r.marginShrtVs13w, 'margin'); },
      },
      {
        key: 'marginShrtVsMed52', label: '52週中央比', grp: '④ 信用売残', num: true,
        title: '信用売残 ÷ 自分の過去52週中央値。基準窓そのものが凹んでいないかの確認',
        html: function (r) { return multCell(r.marginShrtVsMed52, 'margin'); },
      },
      {
        key: 'marginShrtVol', label: '売残', grp: '④ 信用売残', num: true,
        title: '倍率が大きいときは必ずこの水準を見ること(基準が小さいと倍率は発散します)',
        html: function (r) { return numCell(r.marginShrtVol, 0, 'margin'); },
      },
      {
        key: 'marginShrtN13w', label: 'n', grp: '④ 信用売残', num: true,
        title: '過去13週のうち売残>0だった週数。少ないと増加率が定義できません',
        html: function (r) { return numCell(r.marginShrtN13w, 0, 'margin'); },
      },
      {
        key: 'marginShrtDtc', label: 'DTC', grp: '④ 信用売残', num: true,
        title: '売残 ÷ 20日平均出来高(日数)。踏み上げの燃料の目安であって、売残の水準が平常かの物差しには使えません(分子と分母が同率で動くと水準変化が打ち消されます)',
        html: function (r) { return numCell(r.marginShrtDtc, 2, 'margin'); },
      },
      {
        key: 'marginRatio', label: '信用倍率', grp: '④ 信用売残', num: true,
        title: '買残 ÷ 売残。3月・9月はつなぎ売りで必ず下がります',
        html: function (r) { return numCell(r.marginRatio, 2, 'marginRatio'); },
      },
      {
        key: 'marginDate', label: '申込日', grp: '④ 信用売残',
        html: function (r) { return dateCell(r.marginDate, 'margin'); },
      },

      {
        key: 'shortRatioPct', label: '残高割合', grp: '⑤ 空売り', num: true,
        title: '報告者ごとの最新の報告を持ち越した合計(個人を除く)。空欄は「空売りゼロ」ではなく「0.5%以上の報告が無い」。大型株ほど普通に起きます',
        html: shortRatioCell, csv: function (r) { return r.shortRatioPct; },
      },
      {
        key: 'shortRatioChgPt', label: '4週差', grp: '⑤ 空売り', num: true,
        title: '残高割合の' + P.shortChgDays + '日前との差。空売り残高の増加はこれで点灯します',
        html: function (r) { return signedCell(r.shortRatioChgPt, 2, 'shortChg', 'pt'); },
      },
      {
        key: 'reporterCount', label: '報告者数', grp: '⑤ 空売り', num: true,
        title: '増えているほど売り方の関心が強い',
        html: function (r) { return numCell(r.reporterCount, 0, 'short'); },
      },
      {
        key: 'shortDaysSince', label: '経過日数', grp: '⑤ 空売り', num: true,
        title: '合計に使った報告のうち一番新しい計算日からの日数',
        html: function (r) { return numCell(r.shortDaysSince, 0, 'short', '日'); },
      },
      {
        key: 'shortCalcDate', label: '計算日', grp: '⑤ 空売り',
        html: function (r) { return dateCell(r.shortCalcDate, 'short'); },
      },

      {
        key: 'lvsRecentGrps', label: '直近の提出G', grp: '⑥ 大量保有', num: true,
        title: '直近に報告した提出者グループ数(書類数ではありません)',
        html: function (r) { return numCell(r.lvsRecentGrps, 0, 'generic'); },
      },
      {
        key: 'lvsRecentMaterial', label: 'うち実質', grp: '⑥ 大量保有', num: true,
        title: '形式的な変更報告を除いた数。提出があるのにここが0なら「報告は出たが動きは無い」',
        html: function (r) { return numCell(r.lvsRecentMaterial, 0, 'generic'); },
      },
      {
        key: 'lvsLastSubDate', label: '最終提出', grp: '⑥ 大量保有',
        html: function (r) { return dateCell(r.lvsLastSubDate, 'lvsNone'); },
      },
      {
        key: 'lvsNewGrps', label: 'うち新規', grp: '⑥ 大量保有', num: true,
        title: '直近に新規の大量保有報告書(変更報告書ではないもの)を出した提出者グループ数',
        html: function (r) { return numCell(r.lvsNewGrps, 0, 'generic'); },
      },
      {
        key: 'marketCapOku', label: '時価総額', grp: '⑥ 大量保有', num: true,
        title: '最新の終値 × (期末発行済株式数 − 期末自己株式数)。億円',
        html: function (r) { return numCell(r.marketCapOku, 1, 'fin', '億'); },
      },
    ]);

    // 全銘柄版は全期間スナップショットを作らないので、この4列がそもそも返ってこない
    if (watch) {
      cols = cols.concat([
        {
          key: 'lvsGrpCnt', label: '保有G', grp: '⑥ 大量保有', num: true,
          title: '5%以上を保有している提出者グループ数(全期間の最新断面)',
          html: grpCntCell, csv: function (r) { return r.lvsGrpCnt; },
        },
        {
          key: 'lvsTotalPct', label: '合計%', grp: '⑥ 大量保有', num: true,
          title: '高いこと自体は異常ではありません(オーナー系は普通に50%超)。効くのは水準ではなく鮮度とグループ数',
          html: lvsTotalCell, csv: function (r) { return r.lvsTotalPct; },
        },
        {
          key: 'lvsGrpCntStale', label: '古G', grp: '⑥ 大量保有', num: true,
          title: '最終報告が1年以上前のグループ数。合計%はその分だけ過去の姿です',
          html: function (r) { return numCell(r.lvsGrpCntStale, 0, 'generic'); },
        },
        {
          key: 'lvsGrpCntNoratio', label: '割合不明G', grp: '⑥ 大量保有', num: true,
          title: '保有割合の記載が無い書類のグループ数。合計%はその分だけ過小です(0%ではありません)',
          html: function (r) { return numCell(r.lvsGrpCntNoratio, 0, 'generic'); },
        },
      ]);
    }
    return cols;
  }

  /**
   * 大量保有の直近サマリーを本文行の下に必ず1行出す。
   * **折りたたまない・省略しない。** 退出報告でも点灯するので、
   * これを読まずに確認順だけで判断すると向きを取り違える。
   */
  function signalSubRow(r) {
    if (r.lvsRecentSummary) {
      return '<span class="summary-label">直近の大量保有</span>' + summaryHtml(r.lvsRecentSummary);
    }
    if (r.sigLvs === 1) {
      return '<span class="summary-label">直近の大量保有</span>' + na(NA_NOTE.lvsNone);
    }
    return null;
  }

  /** 点灯の表に出す列。残りの列(③〜⑥の詳細)は行をクリックすると開く段に出す。CSV は全列のまま */
  var SIGNAL_MAIN = ['code', 'coName', 'doubt', 'signalScore', 'signals',
    'volVs20d', 'marginShrtVs13w', 'shortRatioPct', 'lvsRecentGrps', 'marketCapOku'];

  var signalState = { cols: null, rows: [] };

  function renderSignals(d) {
    var cols = signalCols('watchlist');
    signalState = { cols: cols, rows: d.rows };
    var n = meta && meta.watchlist ? meta.watchlist.length : null;
    $('signalMeta').textContent =
      (n ? 'ウォッチ' + n + '銘柄のうち' : '') + '1つ以上点灯した行だけを出しています';
    $('signalCount').textContent =
      d.count + '件が点灯' + (n ? '(ウォッチ' + n + '銘柄中)' : '');
    renderTable($('signalTable'), cols, d.rows, { subRow: signalSubRow, mainKeys: SIGNAL_MAIN });

    $('signalNote').innerHTML = d.count === 0
      ? ''
      : '⚠ の列を先に読んでから、点灯の材料(出来高・信用売残・空売り・大量保有)を見てください。この4つの残りの項目は、行をクリックするとそれぞれの列の下に開きます。' +
        '大量保有は行の下のサマリーで向きを必ず確認します(退出でも点灯します)。';
  }

  function loadSignals(force) {
    if (cache.signals && !force) { renderSignals(cache.signals); return; }
    $('signalCount').textContent = '読み込み中…';
    api(BASE_PATH + '/api/demand/signals').then(function (d) {
      cache.signals = d;
      renderSignals(d);
    }).catch(function (e) { fail($('signalCount'), e); });
  }

  //---------------------------------------------------------------- 補助シグナル
  function suppCols() {
    return codeCols('銘柄').concat([
      {
        key: 'doubt', label: '疑う理由', grp: '① 疑う', sortable: false,
        html: doubtCell,
        csv: function (r) {
          return doubtChips(r).map(function (c) { return c.label; }).join(' / ');
        },
      },
      {
        key: 'daysToCover', label: 'DTC', grp: '踏み上げの燃料', num: true,
        title: '信用売残 ÷ 20日平均出来高(日数)。つなぎ売りの週は売残と一緒に跳ねます。燃料が溜まったわけではありません',
        html: function (r) { return numCell(r.daysToCover, 1, 'margin', '日'); },
      },
      {
        key: 'marginShrtVol', label: '売残', grp: '踏み上げの燃料', num: true,
        html: function (r) { return numCell(r.marginShrtVol, 0, 'margin'); },
      },
      {
        key: 'avgVol20d', label: '20日平均出来高', grp: '踏み上げの燃料', num: true,
        html: function (r) { return numCell(r.avgVol20d, 0, 'price'); },
      },
      {
        key: 'avgVolN', label: 'n', grp: '踏み上げの燃料', num: true,
        title: '20日平均に使えた営業日数',
        html: function (r) { return numCell(r.avgVolN, 0, 'price'); },
      },
      {
        key: 'marginDate', label: '申込日', grp: '踏み上げの燃料',
        html: function (r) { return dateCell(r.marginDate, 'margin'); },
      },
      {
        key: 'dailyPublication', label: '日々公表', grp: '規制', 
        title: '30日窓で見ています。指定が外れた後もしばらく Y のまま残るので、申込日を必ず見てください',
        html: function (r) {
          if (r.dailyPublication !== 'Y') return '<span class="doubt-none">—</span>';
          return '<span class="badge" title="日々公表銘柄です">Y</span>';
        },
      },
      {
        key: 'alertSlRatio', label: '貸借倍率', grp: '規制', num: true,
        html: function (r) { return numCell(r.alertSlRatio, 2, 'generic'); },
      },
      {
        key: 'tseMrgnRegCls', label: '規制区分', grp: '規制',
        html: function (r) {
          return r.tseMrgnRegCls ? esc(r.tseMrgnRegCls) : '<span class="doubt-none">—</span>';
        },
      },
      {
        key: 'alertAppDate', label: '申込日', grp: '規制',
        html: function (r) { return dateCell(r.alertAppDate, 'generic'); },
      },
      {
        key: 'reporterCount', label: '報告者数', grp: '空売り報告', num: true,
        html: function (r) { return numCell(r.reporterCount, 0, 'short'); },
      },
      {
        key: 'reporterChg', label: '4週差', grp: '空売り報告', num: true,
        title: '0.5%以上の報告者数の' + P.shortChgDays + '日前との差。増えているほど売り方の関心が強い',
        html: function (r) { return signedCell(r.reporterChg, 0, 'shortChg'); },
      },
      {
        key: 'shortDaysSince', label: '経過日数', grp: '空売り報告', num: true,
        html: function (r) { return numCell(r.shortDaysSince, 0, 'short', '日'); },
      },
      {
        key: 'shortCalcDate', label: '計算日', grp: '空売り報告',
        html: function (r) { return dateCell(r.shortCalcDate, 'short'); },
      },
    ]);
  }

  function loadSupplementary() {
    if (cache.supp) return;
    api(BASE_PATH + '/api/demand/supplementary').then(function (d) {
      cache.supp = d;
      renderTable($('suppTable'), suppCols(), d.rows, {});
    }).catch(function (e) {
      $('suppTable').querySelector('tbody').innerHTML =
        '<tr><td class="dim">' + esc(e.message) + '</td></tr>';
    });
  }

  //---------------------------------------------------------------- 全銘柄版
  var allState = { cols: null, rows: [] };

  function loadSignalsAll() {
    setStatus($('allStatus'), '実行中… 全銘柄 × 15か月を走査します');
    $('allRunBtn').disabled = true;
    api(BASE_PATH + '/api/demand/signals/all').then(function (d) {
      allState = { cols: signalCols('all'), rows: d.rows };
      cache.signalsAll = d;
      setStatus($('allStatus'), d.count + '件(2つ以上の同時点灯・上位100件と、小型株の新規大量保有の全件)');
      renderTable($('allTable'), allState.cols, d.rows, { subRow: signalSubRow, mainKeys: SIGNAL_MAIN });
    }).catch(function (e) {
      setStatus($('allStatus'), e.message, true);
    }).then(function () {
      $('allRunBtn').disabled = false;
    });
  }

  //================================================================ 第二階層
  /** 方向を色と文言の両方で出す。色だけに意味を運ばせない */
  function directionCell(v) {
    if (!v) return na(NA_NOTE.lvsNone);
    var title = v === '割合なし'
      ? ' title="保有割合の記載が無い書類です。0%でも変化なしでもありません"'
      : (v === '退出' ? ' title="5%未満に落ちた報告です。報告義務が切れるので以後は更新されません"' : '');
    return '<span class="dir ' + (DIR_CLASS[v] || '') + '"' + title + '>' + esc(v) + '</span>';
  }

  function sheetCols() {
    return codeCols('銘柄').concat([
      {
        key: 'doubt', label: 'この数字を疑う理由', grp: '① 疑う', sortable: false,
        html: doubtCell,
        csv: function (r) {
          return doubtChips(r).map(function (c) { return c.label; }).join(' / ');
        },
      },
      {
        key: 'volVs20d', label: '出来高倍率', grp: '株価・出来高', num: true,
        title: '直近の出来高 ÷ 20日平均出来高(直近日を含まない平均)',
        html: function (r) { return multCell(r.volVs20d, 'price'); },
      },
      {
        key: 'closePrice', label: '終値', grp: '株価・出来高', num: true,
        html: function (r) { return numCell(r.closePrice, 1, 'price'); },
      },
      {
        key: 'volume', label: '出来高', grp: '株価・出来高', num: true,
        html: function (r) { return numCell(r.volume, 0, 'price'); },
      },
      {
        key: 'avgVol20d', label: '20日平均', grp: '株価・出来高', num: true,
        html: function (r) { return numCell(r.avgVol20d, 0, 'price'); },
      },
      {
        key: 'priceDate', label: '日付', grp: '株価・出来高',
        html: function (r) { return dateCell(r.priceDate, 'price'); },
      },
      {
        key: 'marginRatio', label: '信用倍率', grp: '信用取引残高', num: true,
        title: '買残 ÷ 売残。3月・9月はつなぎ売りで必ず下がります。前週比ではなく前年同期と比べてください',
        html: function (r) { return numCell(r.marginRatio, 2, 'marginRatio'); },
      },
      {
        key: 'marginLongVol', label: '買残', grp: '信用取引残高', num: true,
        html: function (r) { return numCell(r.marginLongVol, 0, 'margin'); },
      },
      {
        key: 'marginLongChg', label: '前週差', grp: '信用取引残高', num: true,
        html: function (r) { return signedCell(r.marginLongChg, 0, 'margin'); },
      },
      {
        key: 'marginShrtVol', label: '売残', grp: '信用取引残高', num: true,
        html: function (r) { return numCell(r.marginShrtVol, 0, 'margin'); },
      },
      {
        key: 'marginShrtChg', label: '前週差', grp: '信用取引残高', num: true,
        html: function (r) { return signedCell(r.marginShrtChg, 0, 'margin'); },
      },
      {
        key: 'marginShrtDtc', label: 'DTC', grp: '信用取引残高', num: true,
        title: '売残 ÷ 20日平均出来高(日数)。踏み上げの燃料の目安です',
        html: function (r) { return numCell(r.marginShrtDtc, 2, 'margin'); },
      },
      {
        key: 'marginDate', label: '申込日', grp: '信用取引残高',
        html: function (r) { return dateCell(r.marginDate, 'margin'); },
      },
      {
        key: 'shortRatioPct', label: '残高割合', grp: '空売り残高', num: true,
        title: '報告者ごとの最新の報告を持ち越した合計(個人を除く)。空欄は「空売りゼロ」ではなく「0.5%以上の報告が無い」',
        html: shortRatioCell, csv: function (r) { return r.shortRatioPct; },
      },
      {
        key: 'shortRatioChgPt', label: '4週差', grp: '空売り残高', num: true,
        title: '残高割合の' + P.shortChgDays + '日前との差',
        html: function (r) { return signedCell(r.shortRatioChgPt, 2, 'shortChg', 'pt'); },
      },
      {
        key: 'reporterCount', label: '報告者数', grp: '空売り残高', num: true,
        html: function (r) { return numCell(r.reporterCount, 0, 'short'); },
      },
      {
        key: 'shortDtc', label: 'DTC', grp: '空売り残高', num: true,
        title: '空売り残高株数 ÷ 20日平均出来高(日数)',
        html: function (r) { return numCell(r.shortDtc, 2, 'short', '日'); },
      },
      {
        key: 'shortDaysSince', label: '経過日数', grp: '空売り残高', num: true,
        title: '合計に使った報告のうち一番新しい計算日からの日数',
        html: function (r) { return numCell(r.shortDaysSince, 0, 'short', '日'); },
      },
      {
        key: 'shortCalcDate', label: '計算日', grp: '空売り残高',
        html: function (r) { return dateCell(r.shortCalcDate, 'short'); },
      },
      {
        key: 'lvsGrpCnt', label: '保有G', grp: '大量保有', num: true,
        title: '5%以上を保有している提出者グループ数',
        html: grpCntCell, csv: function (r) { return r.lvsGrpCnt; },
      },
      {
        key: 'lvsGrpCntAll', label: '全G', grp: '大量保有', num: true,
        title: '退出したグループも含めた提出者グループ数。保有Gが0でもここが0でなければ「大量保有者がいない」ではなく「全員が退出した後」です',
        html: function (r) { return numCell(r.lvsGrpCntAll, 0, 'lvsNone'); },
      },
      {
        key: 'lvsTotalPct', label: '合計%', grp: '大量保有', num: true,
        title: '高いこと自体は異常ではありません(オーナー系は普通に50%超)。効くのは水準ではなく鮮度とグループ数',
        html: lvsTotalCell, csv: function (r) { return r.lvsTotalPct; },
      },
      {
        key: 'lvsGrpCntStale', label: '古G', grp: '大量保有', num: true,
        title: '最終報告が1年以上前のグループ数。全Gが0の銘柄ではここも0になりますが、それは「古い報告が無い」であって「新しい」ではありません',
        html: function (r) { return numCell(r.lvsGrpCntStale, 0, 'generic'); },
      },
      {
        key: 'lvsGrpCntNoratio', label: '割合不明G', grp: '大量保有', num: true,
        title: '保有割合の記載が無い書類のグループ数。合計%はその分だけ過小です。全Gが0の銘柄ではここも0になります',
        html: function (r) { return numCell(r.lvsGrpCntNoratio, 0, 'generic'); },
      },
      {
        key: 'lvsLastDirection', label: '最新の向き', grp: '大量保有', sortable: false,
        title: '直近に報告したグループの向き。退出も売り抜けの開始として残しています',
        html: function (r) { return directionCell(r.lvsLastDirection); },
        csv: function (r) { return r.lvsLastDirection || ''; },
      },
      {
        key: 'lvsLastHolder', label: '提出者', grp: '大量保有', cls: 'name',
        html: function (r) {
          return r.lvsLastHolder ? esc(r.lvsLastHolder) : na(NA_NOTE.lvsNone);
        },
      },
      {
        key: 'lvsLastRatioPct', label: '割合', grp: '大量保有', num: true,
        html: function (r) { return numCell(r.lvsLastRatioPct, 2, 'lvsRatio', '%'); },
      },
      {
        key: 'lvsLastChgPt', label: '前回差', grp: '大量保有', num: true,
        html: function (r) { return signedCell(r.lvsLastChgPt, 2, 'lvsPrev', 'pt'); },
      },
      {
        key: 'lvsLastSubDate', label: '最終提出', grp: '大量保有',
        html: function (r) { return dateCell(r.lvsLastSubDate, 'lvsNone'); },
      },
    ]);
  }

  var sheetState = { cols: null, rows: [] };

  function renderSheet(d) {
    var cols = sheetCols();
    sheetState = { cols: cols, rows: d.rows };
    $('sheetCount').textContent = d.count + '銘柄';
    if (d.lvsDocs && d.lvsDocs.docsCnt) {
      $('sheetMeta').textContent =
        '大量保有報告書の取込は ' + d.lvsDocs.codesWithDoc + '銘柄 / ' +
        d.lvsDocs.docsCnt + '件(' + d.lvsDocs.fromDate + '〜' + d.lvsDocs.toDate + ')';
    }
    renderTable($('sheetTable'), cols, d.rows, {
      pick: true,
      onPick: function (code) { openDetail(code); },
    });
  }

  function loadWatchlist(force) {
    if (cache.sheet && !force) { renderSheet(cache.sheet); return; }
    $('sheetCount').textContent = '読み込み中…';
    api(BASE_PATH + '/api/demand/watchlist').then(function (d) {
      cache.sheet = d;
      renderSheet(d);
    }).catch(function (e) { fail($('sheetCount'), e); });
  }

  //---------------------------------------------------------------- 銘柄詳細
  function holderCols() {
    var grp = '提出者グループごとの最新1件';
    return [
      { key: 'holderName', label: '提出者', cls: 'name', grp: grp },
      {
        key: 'status', label: '状態', grp: grp, sortable: false,
        html: function (r) { return directionCell(r.status); },
        csv: function (r) { return r.status; },
      },
      {
        key: 'ratioPct', label: '割合', grp: grp, num: true,
        html: function (r) {
          var s = numCell(r.ratioPct, 2, 'lvsRatio', '%');
          if (r.ratioImputed === 'Y' && r.ratioPct !== null && r.ratioPct !== undefined) {
            s += ' <span class="badge" title="親の合計欄が空だったため、保有者1名の書類に限り子の割合で補完しています">補完</span>';
          }
          return s;
        },
        csv: function (r) { return r.ratioPct; },
      },
      {
        key: 'ratioChgPt', label: '前回差', grp: grp, num: true,
        html: function (r) { return signedCell(r.ratioChgPt, 2, 'lvsPrev', 'pt'); },
      },
      {
        key: 'daysSince', label: '経過', grp: grp, num: true,
        title: '最後に報告した時点の値です。経過日数が大きいグループほど実態と乖離します',
        html: function (r) {
          if (r.daysSince === null || r.daysSince === undefined) return na(NA_NOTE.lvsNone);
          if (r.daysSince >= P.lvsStaleDays) {
            return '<span class="doubt-chip" title="最終報告が古いグループです。5%を割ると報告義務が切れて更新されません">⚠ ' +
              esc(fmt(r.daysSince, 0)) + '日</span>';
          }
          return esc(fmt(r.daysSince, 0) + '日');
        },
        csv: function (r) { return r.daysSince; },
      },
      {
        key: 'lastSubDate', label: '最終提出', grp: grp,
        html: function (r) { return dateCell(r.lastSubDate, 'lvsNone'); },
      },
      {
        key: 'docsCnt', label: '書類数', grp: grp, num: true,
        title: 'このグループが提出した書類の総数(ほとんどが変更報告書)',
      },
      {
        key: 'sharesHeld', label: '保有株数', grp: grp, num: true,
        title: '書類ごとに発行済株式数が違うので株数どうしを直接比べないこと(分割前の書類は旧株数)',
        html: function (r) { return numCell(r.sharesHeld, 0, 'lvsRatio'); },
      },
    ];
  }

  function historyCols() {
    var grp = '提出履歴';
    return [
      { key: 'subDate', label: '提出日', grp: grp },
      { key: 'hldrName', label: '保有者', cls: 'name', grp: grp },
      { key: 'hldrSeq', label: '#', num: true, grp: grp, title: '共同保有者の連番。1が提出者' },
      {
        key: 'holderRatioPct', label: '保有者%', num: true, grp: grp,
        html: function (r) { return numCell(r.holderRatioPct, 2, 'lvsRatio', '%'); },
      },
      {
        key: 'holderRatioLastPct', label: '前回%', num: true, grp: grp,
        title: '変更報告書にしか入りません。新規の大量保有報告書では空欄です(欠損ではありません)',
        html: function (r) { return numCell(r.holderRatioLastPct, 2, 'lvsPrev', '%'); },
      },
      {
        key: 'holderRatioChgPt', label: '差', num: true, grp: grp,
        html: function (r) { return signedCell(r.holderRatioChgPt, 2, 'lvsPrev', 'pt'); },
      },
      {
        key: 'totalRatioPct', label: '合計%', num: true, grp: grp,
        title: '共同保有者が2名以上の書類だけ埋まります',
        html: function (r) { return numCell(r.totalRatioPct, 2, 'lvsRatio', '%'); },
      },
      {
        key: 'shsHeld', label: '保有株数', num: true, grp: grp,
        html: function (r) { return numCell(r.shsHeld, 0, 'lvsRatio'); },
      },
      {
        key: 'totalOutStks', label: '発行済', num: true, grp: grp,
        title: 'その書類時点の発行済株式数です。分割前の書類には旧株数が入っています',
        html: function (r) { return numCell(r.totalOutStks, 0, 'lvsRatio'); },
      },
      {
        key: 'hldgPurpHead', label: '保有目的', grp: grp, sortable: false,
        html: function (r) {
          if (!r.hldgPurpHead) return '<span class="doubt-none">—</span>';
          return '<span title="' + esc(r.hldgPurpHead) + '">' +
            esc(String(r.hldgPurpHead).slice(0, 28)) + '</span>';
        },
      },
    ];
  }

  /** 詳細のグラフ。**欠測を0で描かない。** 系列ごとに欠測の意味が違う */
  function renderDetailCharts(ts) {
    var host = $('detailCharts');
    host.innerHTML = '';
    DemandChart.resetGroup('detail');
    if (ts.length === 0) {
      host.innerHTML = '<p class="chart-note">この期間にこの銘柄の株価の行がありません。</p>';
      return;
    }
    var dates = ts.map(function (r) { return r.weekStart; });
    function col(key) {
      return ts.map(function (r) {
        var v = r[key];
        return (v === null || v === undefined) ? null : Number(v);
      });
    }
    function card(spec) {
      var d = document.createElement('div');
      host.appendChild(d);
      spec.group = 'detail';
      spec.dates = dates;
      DemandChart.draw(d, spec);
    }

    // 終値は分割調整していない。水準が飛ぶ場所を黙って見せない
    var splitWeeks = ts.filter(function (r) { return r.splitFlag === 'Y'; })
      .map(function (r) { return r.weekStart; });

    card({
      title: '終値(週の最終営業日)',
      note: '分割調整をしていない生の値です' +
        (splitWeeks.length
          ? '。分割・併合のあった週(' + splitWeeks.join('・') + ')で水準が飛びます'
          : ''),
      series: [{
        name: '終値', values: col('weekClose'), mode: 'line',
        colorVar: '--series-1', digits: 1, unit: '円',
      }],
    });

    card({
      title: '週間出来高',
      note: '分割のあった週は株数の基準が変わっています',
      zeroBase: true,
      series: [{
        name: '出来高', values: col('weekVolume'), mode: 'line',
        colorVar: '--series-1', digits: 0, unit: '株',
      }],
    });

    card({
      title: '信用取引残高',
      note: '線が切れている週は残高ゼロではなく、JPXが公表していない週です(営業日2日以下のGW・年末年始)',
      zeroBase: true,
      series: [
        { name: '買残', values: col('marginLongVol'), mode: 'line', colorVar: '--series-1', digits: 0, unit: '株' },
        { name: '売残', values: col('marginShrtVol'), mode: 'line', colorVar: '--series-2', digits: 0, unit: '株' },
      ],
    });

    card({
      title: '信用倍率',
      note: '3月・9月はつなぎ売りで必ず下がります。倍率の低下をそのまま転換と読まないでください',
      series: [{
        name: '信用倍率', values: col('marginRatio'), mode: 'line',
        colorVar: '--series-1', digits: 2, unit: '倍',
      }],
    });

    // 空売り残高は報告者ごとの最新を持ち越した合計(ddl/21)なので、週ごとに連続した値になる。
    // 以前は「その週に報告した人の分」しか無く点で打っていたが、今は線で結んでよい
    var zeroNotEmpty = ts.some(function (r) {
      return r.shortStatus === '報告終了' || r.shortStatus === '古い報告のみ';
    });
    card({
      title: '空売り残高割合',
      note: '報告者ごとの最新の報告を持ち越した合計です(個人を除く)。線が無い週はまだ報告が1件も無い週です' +
        (zeroNotEmpty ? '。0の週は「全員が0.5%を割った」か「報告が' + P.shortStaleDays + '日以上前で失効扱い」で、残高ゼロとは限りません' : ''),
      zeroBase: true,
      series: [{
        name: '残高割合', values: col('shortRatioPct'), mode: 'line',
        colorVar: '--series-1', digits: 2, unit: '%',
      }],
    });
  }

  function openDetail(code) {
    state.detailCode = code;
    var weeks = $('detailWeeks').value;
    var row = (cache.sheet ? cache.sheet.rows : []).filter(function (r) {
      return r.code === code;
    })[0];
    $('detail').hidden = false;
    $('detailTitle').textContent = row ? short(row.code) + ' ' + row.coName : short(code);
    $('detailSub').textContent = '読み込み中…';
    if (cache.sheet) renderSheet(cache.sheet);   // 選択行のハイライトを更新する
    $('detail').scrollIntoView({ block: 'nearest' });

    api(BASE_PATH + '/api/demand/detail?code=' + encodeURIComponent(code) +
        '&weeks=' + encodeURIComponent(weeks))
      .then(function (d) {
        if (state.detailCode !== code) return;   // 連打されたときは後勝ち
        $('detailSub').textContent =
          d.timeseries.length + '週 / 保有グループ ' + d.holders.length +
          '件 / 提出履歴 ' + d.history.length + '行';
        renderDetailCharts(d.timeseries);
        renderTable($('holderTable'), holderCols(), d.holders, {});
        renderTable($('historyTable'), historyCols(), d.history, {});
      })
      .catch(function (e) { fail($('detailSub'), e); });
  }

  //---------------------------------------------------------------- 疑似浮動株比率
  function floatCols() {
    return [
      { key: 'code', label: 'コード', cls: 'code', grp: '疑似浮動株比率(近似)', html: function (r) { return esc(short(r.code)); } },
      { key: 'coName', label: '銘柄名', cls: 'name', grp: '疑似浮動株比率(近似)' },
      {
        key: 'pseudoFloatPct', label: '疑似浮動株%', num: true, grp: '疑似浮動株比率(近似)',
        title: '(1 − 自己株式比率) × (1 − 上位株主の保有割合合計)。絶対値は信用せず、銘柄間の相対比較と経年の変化方向にだけ使ってください',
        html: function (r) { return numCell(r.pseudoFloatPct, 2, 'fin', '%'); },
      },
      {
        key: 'treasuryPct', label: '自己株式%', num: true, grp: '内訳',
        html: function (r) { return numCell(r.treasuryPct, 2, 'fin', '%'); },
      },
      {
        key: 'topHolderPct', label: '上位株主%', num: true, grp: '内訳',
        title: '大株主状況の書類に載っている株主の保有割合合計。信託口が含まれるぶん過小評価へ振れます',
        html: function (r) { return numCell(r.topHolderPct, 2, 'fin', '%'); },
      },
      {
        key: 'holderCnt', label: '株主数', num: true, grp: '内訳',
        html: function (r) { return numCell(r.holderCnt, 0, 'fin'); },
      },
      {
        key: 'sharesOutstanding', label: '発行済', num: true, grp: '内訳',
        html: function (r) { return numCell(r.sharesOutstanding, 0, 'fin'); },
      },
      {
        key: 'treasuryShares', label: '自己株式', num: true, grp: '内訳',
        html: function (r) { return numCell(r.treasuryShares, 0, 'fin'); },
      },
      {
        key: 'finPeriodEnd', label: '決算期末', grp: '出典',
        html: function (r) { return dateCell(r.finPeriodEnd, 'fin'); },
      },
      {
        key: 'msSubDate', label: '大株主状況', grp: '出典',
        title: '有価証券報告書ベースなので更新は年1回です',
        html: function (r) { return dateCell(r.msSubDate, 'fin'); },
      },
    ];
  }

  function loadPseudoFloat() {
    if (cache.float) return;
    api(BASE_PATH + '/api/demand/pseudo-float').then(function (d) {
      cache.float = d;
      renderTable($('floatTable'), floatCols(), d.rows, {});
    }).catch(function (e) {
      $('floatTable').querySelector('tbody').innerHTML =
        '<tr><td class="dim">' + esc(e.message) + '</td></tr>';
    });
  }

  //================================================================ 鮮度の読み込み
  function loadFreshness() {
    api(BASE_PATH + '/api/demand/freshness').then(function (d) {
      renderFreshness(d.rows, d.marginChecks || []);
    }).catch(function (e) {
      $('freshnessList').innerHTML = '<span class="status error">' + esc(e.message) + '</span>';
    });
  }

  //================================================================ 起動
  function renderDataMeta() {
    var parts = [];
    if (meta.watchlist) parts.push('ウォッチ ' + meta.watchlist.length + '銘柄');
    if (meta.lvsDocs && meta.lvsDocs.docsCnt) {
      parts.push('大量保有 ' + meta.lvsDocs.codesWithDoc + '銘柄 / ' + meta.lvsDocs.docsCnt + '件');
    }
    $('dataMeta').textContent = parts.join(' ・ ');
  }

  //---------------------------------------------------------------- 大量保有のランク(2026-12-06)
  // 1行 = 書類1件。ランクの対応はサーバ(demandQuery.js の LVS_RANK)から受け取り、ここには持たない
  var LVS_EV_LABEL = {
    NEW: '新規',
    NEW_LOW: '新規（5％超でない・割合なし）',
    INC: '増加',
    DEC5: '減少（5％以下）',
    DEC: '減少（それ以外）',
    SAME: '変わらず',
  };
  var LVS_EV_ORDER = ['NEW', 'NEW_LOW', 'INC', 'DEC5', 'DEC', 'SAME'];
  function lvsNoGrpNa(r) { return na(r.ev ? NA_NOTE.lvsNoRank : NA_NOTE.lvsEv); }
  var LVS_GRP_LABEL = {
    KW: 'キーワードあり',
    IND_MKT: '個人・市場内取得',
    IND_OFF: '個人・市場外取得だけ',
    IND_NOACQ: '個人・取得の記録なし',
    OTHER: '個人以外・キーワードなし',
  };
  var LVS_GRP_ORDER = ['KW', 'IND_MKT', 'IND_OFF', 'IND_NOACQ', 'OTHER'];
  var lvsRankState = { cols: null, rows: null, month: null, filters: { topix: '', ev: '', grp: '', rank: '' } };
  var LVS_NONE = '__none__';   // フィルタの「—(値なし)」
  // 種類の囲みの色(ランクの A・B と同じ形)。新規=辛子、増加=緑、減少=赤。変わらずは付けない
  var LVS_EV_CLASS = { NEW: 'ev-new', NEW_LOW: 'ev-new', INC: 'ev-inc', DEC5: 'ev-dec', DEC: 'ev-dec' };

  // EDINET の書類閲覧ページ。書類管理番号(DocId)を ? の後ろに付ける形(2026-12-06 時点で使われている形式)。
  // EDINET 側でURLの形が変わったら、ここだけ直す
  var EDINET_DOC_URL = 'https://disclosure2.edinet-fsa.go.jp/WZEK0040.aspx?';
  function edinetDocUrl(docId) { return EDINET_DOC_URL + encodeURIComponent(docId) + ',,'; }

  function lvsGrpText(r) {
    return r.grp ? (LVS_GRP_LABEL[r.grp] || r.grp) : '';
  }

  function lvsRankCols() {
    return [
      { key: 'subDate', label: '提出日', grp: '書類', html: function (r) { return dateCell(r.subDate, 'generic'); } },
      {
        key: 'docId', label: '書類', grp: '書類',
        title: 'EDINET の書類閲覧ページを別のタブで開きます',
        html: function (r) {
          return '<a href="' + esc(edinetDocUrl(r.docId)) + '" target="_blank" rel="noopener noreferrer">' + esc(r.docId) + '</a>';
        },
      },
    ].concat(codeCols('銘柄')).concat([
      {
        key: 'isTopix', label: 'TOPIX', grp: '銘柄',
        title: '銘柄マスタの今の規模区分が TOPIX Core30〜Small 2 の銘柄',
        html: function (r) {
          return r.isTopix === 'Y'
            ? '<span title="' + esc(r.scaleCategory || '') + '">TOPIX</span>'
            : na(NA_NOTE.lvsTopix);
        },
        csv: function (r) { return r.isTopix === 'Y' ? 'TOPIX' : ''; },
      },
      {
        key: 'ev', label: '種類', grp: '分類',
        html: function (r) {
          if (!r.ev) return na(NA_NOTE.lvsEv);
          var cls = LVS_EV_CLASS[r.ev];
          var t = esc(LVS_EV_LABEL[r.ev] || r.ev);
          return cls ? '<span class="ev-box ' + cls + '">' + t + '</span>' : t;
        },
        csv: function (r) { return r.ev ? (LVS_EV_LABEL[r.ev] || r.ev) : ''; },
        // 1回押した(降順)ときに 新規 → 増加 → 減少 → 変わらず の順になる値
        sortVal: function (r) { return r.ev ? LVS_EV_ORDER.length - LVS_EV_ORDER.indexOf(r.ev) : null; },
      },
      {
        key: 'grp', label: 'グループ', grp: '分類',
        html: function (r) {
          if (!r.grp) return lvsNoGrpNa(r);
          var t = esc(lvsGrpText(r));
          if (Number(r.unlabeled) === 1) {
            t += ' <span class="badge" title="保有目的か重要提案行為等に、印の表(LVS_TEXT_LABEL)にまだ無い文があります。キーワードありとみなしています。queries/sql/lvs_text_label_refresh.sql を流すと表に入ります">未登録の文</span>';
          }
          return t;
        },
        csv: lvsGrpText,
        sortVal: function (r) { return r.grp ? LVS_GRP_ORDER.indexOf(r.grp) : null; },
      },
      {
        key: 'rank', label: 'ランク', grp: '分類', cls: 'lvs-rank',
        html: function (r) {
          return r.rank ? '<span class="lvs-rank-' + esc(r.rank) + '">' + esc(r.rank) + '</span>' : lvsNoGrpNa(r);
        },
        // A を先頭にしたいので、見出しを1回押した(降順)ときに A→E になる値にする
        sortVal: function (r) { return r.rank ? 'Z'.charCodeAt(0) - r.rank.charCodeAt(0) : null; },
      },
    ]);
  }

  function renderLvsRankLegend(rankTable) {
    var keys = Object.keys(rankTable || {});
    var t = $('lvsRankLegendTable');
    t.querySelector('thead').innerHTML =
      '<tr class="col"><th>ランク</th><th>種類</th><th>グループ</th><th class="num-col">40営業日後の騰落率 中央値</th></tr>';
    t.querySelector('tbody').innerHTML = keys.map(function (k) {
      var v = rankTable[k], p = k.split(':');
      return '<tr><td class="lvs-rank"><span class="lvs-rank-' + esc(v.rank) + '">' + esc(v.rank) + '</span></td>' +
        '<td>' + esc(LVS_EV_LABEL[p[0]] || p[0]) + '</td>' +
        '<td>' + esc(LVS_GRP_LABEL[p[1]] || p[1]) + '</td>' +
        '<td class="num-col">' + esc((v.medianPct > 0 ? '+' : '') + v.medianPct.toFixed(2)) + '%</td></tr>';
    }).join('');
  }

  /** 表示した日(ブラウザの時計)の月から monthsBack か月前までの 'YYYY-MM' を新しい順に返す */
  function lvsMonths(monthsBack) {
    var now = new Date();
    var out = [];
    for (var i = 0; i <= monthsBack; i++) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      out.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
    }
    return out;
  }

  function renderLvsMonthBtns(months) {
    $('lvsMonthBtns').innerHTML = months.map(function (m) {
      var p = m.split('-');
      return '<button class="btn month-btn" type="button" data-month="' + m + '" aria-pressed="' +
        String(m === lvsRankState.month) + '">' + Number(p[0]) + '年' + Number(p[1]) + '月</button>';
    }).join('');
  }

  /** 列のフィルタの選択肢。値 '' = すべて、LVS_NONE = —(値なし) */
  function renderLvsFilters() {
    var opts = {
      topix: [['', 'すべて'], ['Y', 'TOPIX'], ['N', '— (TOPIX以外)']],
      ev: [['', 'すべて']].concat(LVS_EV_ORDER.map(function (k) { return [k, LVS_EV_LABEL[k]]; }))
        .concat([[LVS_NONE, '—']]),
      grp: [['', 'すべて']].concat(LVS_GRP_ORDER.map(function (k) { return [k, LVS_GRP_LABEL[k]]; }))
        .concat([[LVS_NONE, '—']]),
      rank: [['', 'すべて'], ['A', 'A'], ['B', 'B'], ['C', 'C'], ['D', 'D'], ['E', 'E'], [LVS_NONE, '—']],
    };
    Array.prototype.forEach.call($('lvsColFilters').querySelectorAll('select'), function (sel) {
      var key = sel.getAttribute('data-filter');
      sel.innerHTML = opts[key].map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (lvsRankState.filters[key] === o[0] ? ' selected' : '') + '>' +
          esc(o[1]) + '</option>';
      }).join('');
    });
  }

  function lvsPass(r) {
    var f = lvsRankState.filters;
    function hit(want, v) {
      if (!want) return true;
      if (want === LVS_NONE) return v === null || v === undefined || v === '';
      return v === want;
    }
    return hit(f.topix, r.isTopix) && hit(f.ev, r.ev) && hit(f.grp, r.grp) && hit(f.rank, r.rank);
  }

  function renderLvsRank(d) {
    var cols = lvsRankCols();
    var months = lvsMonths(d.monthsBack);
    if (months.indexOf(lvsRankState.month) < 0) lvsRankState.month = months[0];   // 最初は今月
    renderLvsMonthBtns(months);
    renderLvsFilters();
    var inMonth = d.rows.filter(function (r) { return r.subDate && r.subDate.slice(0, 7) === lvsRankState.month; });
    var rows = inMonth.filter(lvsPass);
    lvsRankState.cols = cols;
    lvsRankState.rows = rows;   // CSV も表に出している分だけ
    var ranked = rows.filter(function (r) { return r.rank; }).length;
    var filtered = rows.length !== inMonth.length;
    $('lvsRankCount').textContent = rows.length.toLocaleString('ja-JP') + '件' +
      (filtered ? '(この月 ' + inMonth.length.toLocaleString('ja-JP') + '件のうち)' : '') +
      '・ランクあり ' + ranked.toLocaleString('ja-JP') + '件';
    $('lvsRankMeta').textContent = '提出日が' + d.monthsBack + 'か月前の月初以降。全' + d.count.toLocaleString('ja-JP') + '件';
    // 月やフィルタを切り替えても、見出しで選んだ並び順を保つ
    var th = $('lvsRankTable').querySelector('th[aria-sort]');
    renderTable($('lvsRankTable'), cols, rows, th
      ? { sortKey: th.getAttribute('data-key'), sortAsc: th.getAttribute('aria-sort') === 'ascending' }
      : {});
    renderLvsRankLegend(d.rankTable);
  }

  function loadLvsRank(force) {
    if (cache.lvsRank && !force) { renderLvsRank(cache.lvsRank); return; }
    $('lvsRankCount').textContent = '読み込み中…';
    api(BASE_PATH + '/api/demand/lvs-rank').then(function (d) {
      cache.lvsRank = d;
      renderLvsRank(d);
    }).catch(function (e) { fail($('lvsRankCount'), e); });
  }

  //================================================================ ふるい(2026-12-22)
  // 判定は日次バッチが済ませている(SCREEN_DAILY)。ここでは、チェックしたふるいの全部に当てはまる銘柄を残すだけ。
  // KEEP のふるいは当てはまる銘柄を残し、DROP のふるいは当てはまる銘柄を外す。
  var screenState = { picked: null, cols: null, rows: [] };

  function screenValText(s, x) {
    if (!x || x.v === null || x.v === undefined) return '';
    var c = s.col;
    if (c.map) return c.map[x.v] || String(x.v);
    return (c.signed && x.v > 0 ? '+' : '') + fmt(x.v, c.digits) + c.unit;
  }

  function screenCols(screens) {
    var g = '銘柄';
    var cols = codeCols(g).concat([
      { key: 'sector33Name', label: '業種', grp: g },
      { key: 'marketName', label: '市場', grp: g },
      { key: 'close', label: '終値', grp: g, num: true, html: function (r) { return numCell(r.close, r.close % 1 ? 1 : 0, 'price'); } },
      {
        key: 'marketCapOku', label: '時価総額(億円)', grp: g, num: true,
        title: '最新の終値 × 株式数(最新の決算短信の期末発行済株式数 − 期末自己株式数)',
        html: function (r) { return numCell(r.marketCapOku, 0, 'fin'); },
      },
      {
        key: 'turnoverOku', label: '売買代金(億円/日)', grp: g, num: true, title: '直近20営業日の平均',
        html: function (r) { return numCell(r.turnoverOku, 2, 'price'); },
      },
    ]);
    screens.forEach(function (s) {
      if (!s.calcDate) return;
      var val = function (r) { return r.vals[s.id]; };
      cols.push({
        key: s.id, label: s.col.label, grp: s.col.group, num: true, ascFirst: !!s.col.asc, title: s.valLabel,
        html: function (r) {
          var x = val(r), t = screenValText(s, x);
          if (!t) return na((x && x.t) || 'この銘柄の値はありません');
          return x.p ? '<span class="screen-hit" title="' + esc(s.name) + 'に当てはまる">' + esc(t) + '</span>' : esc(t);
        },
        // CSV は単位を付けず数のまま出す(表計算で並べ替えられるように)。ランクは文字
        csv: function (r) { var x = val(r); return s.col.map ? screenValText(s, x) : (x ? x.v : null); },
        sortVal: function (r) { var x = val(r); return x ? x.v : null; },
      });
      cols.push({
        key: s.id + ':p', label: '判定', grp: s.col.group,
        html: function (r) {
          var x = val(r);
          return x && x.p ? '当てはまる' + (x.s ? '(' + esc(x.s) + 'から)' : '') : '当てはまらない';
        },
        csv: function (r) { var x = val(r); return x && x.p ? '当てはまる' : '当てはまらない'; },
      });
      cols.push({
        key: s.id + ':t', label: '中身', grp: s.col.group,
        html: function (r) { var x = val(r); return x && x.t ? esc(x.t) : na('この銘柄の値はありません'); },
        csv: function (r) { var x = val(r); return x ? x.t : ''; },
      });
    });
    return cols;
  }

  function screenPass(r, picked) {
    return picked.every(function (s) {
      var hit = !!(r.vals[s.id] && r.vals[s.id].p);
      return s.kind === 'DROP' ? !hit : hit;
    });
  }

  function renderScreen(d) {
    if (!screenState.picked) {
      screenState.picked = {};
      d.defaults.forEach(function (id) { screenState.picked[id] = true; });
    }
    var usable = d.screens.filter(function (s) { return s.calcDate; });
    var picked = usable.filter(function (s) { return screenState.picked[s.id]; });
    var latest = usable.map(function (s) { return s.calcDate; }).sort().pop();

    $('screenMeta').textContent = latest ? '判定日 ' + latest : '';
    $('screenPicks').innerHTML = d.screens.map(function (s) {
      var on = !!(s.calcDate && screenState.picked[s.id]);
      var note = !s.calcDate ? '判定なし'
        : Number(s.count).toLocaleString('ja-JP') + (s.calcDate !== latest ? '・判定日 ' + s.calcDate : '');
      return '<label class="screen-pick' + (on ? ' on' : '') + (s.calcDate ? '' : ' off') + '" title="' + esc(s.description) + '">' +
        '<input type="checkbox" data-screen="' + esc(s.id) + '"' + (on ? ' checked' : '') + (s.calcDate ? '' : ' disabled') + '>' +
        esc(s.name) + (s.kind === 'DROP' ? 'を外す' : '') + '(' + esc(note) + ')</label>';
    }).join('');

    // 残す側(KEEP)を1つも選んでいないときは、全銘柄が残ってしまうので表を出さない
    var ready = picked.some(function (s) { return s.kind === 'KEEP'; });
    var rows = ready ? d.rows.filter(function (r) { return screenPass(r, picked); }) : [];
    var cols = screenCols(d.screens);
    screenState.cols = cols;
    screenState.rows = rows;
    $('screenCount').textContent = ready ? rows.length.toLocaleString('ja-JP') + '銘柄' : 'ふるいを選んでください';

    var th = $('screenTable').querySelector('th[aria-sort]');
    renderTable($('screenTable'), cols, rows, {
      sortKey: th ? th.getAttribute('data-key') : null,
      sortAsc: th ? th.getAttribute('aria-sort') === 'ascending' : false,
      mainKeys: cols.map(function (c) { return c.key; }).filter(function (k) { return k !== 'marketName' && !/:[pt]$/.test(k); }),
    });
  }

  function loadScreen(force) {
    if (cache.screen && !force) { renderScreen(cache.screen); return; }
    $('screenCount').textContent = '読み込み中…';
    api(BASE_PATH + '/api/demand/screens').then(function (d) {
      cache.screen = d;
      renderScreen(d);
    }).catch(function (e) { fail($('screenCount'), e); });
  }

  function init() {
    // 2026-12-17 「小型株大量保有」タブは中身を検討中で表示を止めているので、旧・第三階層の
    //   クエリを流さない。第二階層はタブごと画面から外した。関数は残してある
    //   (戻すときは LOADERS.signal = loadSignals; LOADERS.watchlist = loadWatchlist;)
    LOADERS.lvsrank = loadLvsRank;
    LOADERS.screen = loadScreen;

    $('tabs').addEventListener('click', function (ev) {
      var t = ev.target.closest ? ev.target.closest('.tab') : null;
      if (t) showTab(t.getAttribute('data-tab'));
    });

    // 再読み込み。サーバ側に5分のキャッシュがあるので、押した直後も同じ値のことがある
    $('reloadBtn').addEventListener('click', function () {
      cache = {};
      loadFreshness();
      if (LOADERS[state.tab]) LOADERS[state.tab](true);
    });

    // 重いもの・日々見ないものは開いたときに初めて取りに行く
    $('suppDetails').addEventListener('toggle', function () {
      if (this.open) loadSupplementary();
    });
    $('floatDetails').addEventListener('toggle', function () {
      if (this.open) loadPseudoFloat();
    });
    $('allRunBtn').addEventListener('click', loadSignalsAll);

    $('signalCsvBtn').addEventListener('click', function () {
      if (signalState.cols) downloadCsv('demand_signals', signalState.cols, signalState.rows);
    });
    $('allCsvBtn').addEventListener('click', function () {
      if (allState.cols) downloadCsv('demand_signals_all', allState.cols, allState.rows);
    });
    $('lvsColFilters').addEventListener('change', function (ev) {
      var sel = ev.target;
      if (!sel || !sel.getAttribute('data-filter') || !cache.lvsRank) return;
      lvsRankState.filters[sel.getAttribute('data-filter')] = sel.value;
      renderLvsRank(cache.lvsRank);
    });
    $('lvsMonthBtns').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('.month-btn') : null;
      if (!b || !cache.lvsRank) return;
      lvsRankState.month = b.getAttribute('data-month');
      renderLvsRank(cache.lvsRank);
    });
    $('lvsRankCsvBtn').addEventListener('click', function () {
      if (lvsRankState.cols) downloadCsv('demand_lvs_rank', lvsRankState.cols, lvsRankState.rows);
    });
    $('screenPicks').addEventListener('change', function (ev) {
      var id = ev.target && ev.target.getAttribute('data-screen');
      if (!id || !cache.screen) return;
      screenState.picked[id] = ev.target.checked;
      renderScreen(cache.screen);
      var box = $('screenPicks').querySelector('[data-screen="' + id + '"]');
      if (box) box.focus();
    });
    $('screenCsvBtn').addEventListener('click', function () {
      if (screenState.cols) downloadCsv('demand_screen', screenState.cols, screenState.rows);
    });
    $('sheetCsvBtn').addEventListener('click', function () {
      if (sheetState.cols) downloadCsv('demand_watchlist', sheetState.cols, sheetState.rows);
    });

    $('detailWeeks').addEventListener('change', function () {
      if (state.detailCode) openDetail(state.detailCode);
    });
    $('detailClose').addEventListener('click', function () {
      state.detailCode = null;
      $('detail').hidden = true;
      if (cache.sheet) renderSheet(cache.sheet);
    });

    loadFreshness();

    api(BASE_PATH + '/api/demand/meta').then(function (m) {
      meta = m;
      P = m.params || {};
      renderDataMeta();
      renderCalib();
      var hash = (location.hash || '').replace('#', '');
      showTab(['signal', 'lvsrank', 'screen'].indexOf(hash) >= 0 ? hash : 'lvsrank');
    }).catch(function (e) {
      fail($('dataMeta'), e);
      // 大量保有タブ・ふるいタブはしきい値を使わないので、しきい値が取れなくても表示する
      var h = (location.hash || '').replace('#', '');
      if (h === '' || h === 'lvsrank') showTab('lvsrank');
      if (h === 'screen') showTab('screen');
      // しきい値が取れないと「疑う列」の判定ができない。点灯だけ出すより黙って止める
      $('signalCount').innerHTML =
        '<span class="status error">しきい値を取得できなかったため表示していません。' +
        'この状態で点灯だけを出すと「疑う列」の判定ができません。</span>';
    });
  }

  init();
})();
