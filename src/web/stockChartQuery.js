'use strict';

/**
 * 個別チャート(/stockchart)のデータ取得。1銘柄の日足・信用残・決算発表日を、取込済みの全期間ぶん返す。
 *
 * 【返すのは日足だけ】
 *   週足・月足は画面側で日足からまとめる(public/stockchartCalc.js)。移動平均線・高安値も画面側。
 *   1銘柄10年で約2,450行なので、全期間をまとめて返しても軽い。足種や期間を変えるたびに DB へ行かない。
 *
 * 【株価の調整】(technicals.js の adjust と同じ決まり)
 *   四本値には「その日より後の AdjFactor の累積積」を掛けて、今の株数の水準にそろえる。
 *   出来高と信用残(株数)は同じ累積積で割る(2:1 の分割なら過去の株数を 2 倍にする)。
 *   値が付かなかった日(終値が NULL)は足を作らない。ただし AdjFactor はその日のぶんも累積に入れる。
 *
 * 【信用残】
 *   equity_margin_interest をそのまま使う。2026/9/24 以前は週末時点(週1回)、9/25 以降は日次。
 *   無い日は「無い」のまま返す(0 で埋めない)。線をどこで切るかは画面側で決める。
 *
 * 【決算発表日】
 *   financial_summary のうち決算短信(doc_type に FinancialStatements を含むもの)の開示日。
 *   業績予想の修正・配当予想の修正だけの開示は含めない。同じ日に複数あれば1つにまとめる。
 */

const oracledb = require('oracledb');
const { fetchFinTables } = require('./stockFinQuery');

const OBJ = { outFormat: oracledb.OUT_FORMAT_OBJECT };

/** 4桁で出す(66130 → 6613)。画面の表示と同じ */
function shortCode(c) { return c && c.length === 5 && c[4] === '0' ? c.slice(0, 4) : c; }

/** 浮動小数の端数を落とす(調整後の値を JSON にするとき 1234.5000000001 のようにしない) */
function round4(x) { return Math.round(x * 10000) / 10000; }

/**
 * 日足を調整して、列ごとの配列にする(純粋関数)。
 * @param {Array<{d:string,o:number,h:number,l:number,c:number,v:number,af:number}>} rows 昇順
 * @returns {{d:string[],o:number[],h:number[],l:number[],c:number[],v:number[],splits:Array<{d:string,af:number}>}}
 */
function adjustDaily(rows) {
  const n = rows.length;
  const cum = new Array(n);
  let f = 1;
  for (let i = n - 1; i >= 0; i--) {
    cum[i] = f; // その日より後の係数だけを掛ける
    const af = rows[i].af != null && rows[i].af !== 0 ? Number(rows[i].af) : 1;
    f *= af;
  }
  const out = { d: [], o: [], h: [], l: [], c: [], v: [], splits: [] };
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    if (r.af != null && Number(r.af) !== 1 && Number(r.af) !== 0) out.splits.push({ d: r.d, af: Number(r.af) });
    if (r.c == null) continue;
    const k = cum[i];
    const c = r.c * k;
    // 始値・高値・安値だけ欠けている行は終値で埋める(足は横棒1本になる)
    out.d.push(r.d);
    out.o.push(round4(r.o != null ? r.o * k : c));
    out.h.push(round4(r.h != null ? r.h * k : c));
    out.l.push(round4(r.l != null ? r.l * k : c));
    out.c.push(round4(c));
    out.v.push(r.v != null ? Math.round(r.v / k) : 0);
  }
  return out;
}

/**
 * 信用残の株数を今の株数の水準にそろえる(純粋関数)。
 * @param {Array<{d:string,long:number,short:number}>} rows 申込日の昇順
 * @param {Array<{d:string,af:number}>} splits 分割などの日(昇順)
 */
function adjustMargin(rows, splits) {
  const out = { d: [], long: [], short: [] };
  for (const r of rows) {
    let k = 1;
    for (const s of splits) if (s.d > r.d) k *= s.af;
    out.d.push(r.d);
    out.long.push(r.long != null ? Math.round(r.long / k) : null);
    out.short.push(r.short != null ? Math.round(r.short / k) : null);
  }
  return out;
}

/** 決算期の種類の表示(1Q・2Q・3Q・本決算) */
function periodLabel(perType) {
  if (perType === 'FY') return '本決算';
  return perType || '決算';
}

/** 同じ日の開示を1つにまとめる(純粋関数)。rows は開示日・開示番号の昇順 */
function mergeEarnings(rows) {
  const out = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    const label = periodLabel(r.perType);
    if (last && last.d === r.d) {
      if (last.label.split('・').indexOf(label) < 0) last.label += '・' + label;
      continue;
    }
    out.push({ d: r.d, time: r.time ? String(r.time).slice(0, 5) : null, label });
  }
  return out;
}

/**
 * @param {oracledb.Connection} conn
 * @param {string} code 5桁の銘柄コード
 * @returns {Promise<object|null>} 銘柄マスタに無いコードは null
 */
async function fetchStockChart(conn, code) {
  const m = await conn.execute(
    `SELECT code, co_name, market_name, sector33_name, delisted_flag
       FROM equity_master WHERE code = :code`, { code }, OBJ);
  if (m.rows.length === 0) return null;
  const master = m.rows[0];

  const p = await conn.execute(
    `SELECT TO_CHAR(price_date, 'YYYY-MM-DD') AS d,
            open_price AS o, high_price AS h, low_price AS l, close_price AS c, volume AS v, adj_factor AS af
       FROM equity_price_daily
      WHERE code = :code
      ORDER BY price_date`, { code }, OBJ);
  const daily = adjustDaily(p.rows.map((x) => ({ d: x.D, o: x.O, h: x.H, l: x.L, c: x.C, v: x.V, af: x.AF })));

  const mg = await conn.execute(
    `SELECT TO_CHAR(app_date, 'YYYY-MM-DD') AS d, long_vol, shrt_vol
       FROM equity_margin_interest
      WHERE code = :code
      ORDER BY app_date`, { code }, OBJ);
  const margin = adjustMargin(mg.rows.map((x) => ({ d: x.D, long: x.LONG_VOL, short: x.SHRT_VOL })), daily.splits);

  const e = await conn.execute(
    `SELECT TO_CHAR(disc_date, 'YYYY-MM-DD') AS d, disc_time, cur_per_type
       FROM financial_summary
      WHERE code = :code AND doc_type LIKE '%FinancialStatements%'
      ORDER BY disc_date, disc_no`, { code }, OBJ);
  const earnings = mergeEarnings(e.rows.map((x) => ({ d: x.D, time: x.DISC_TIME, perType: x.CUR_PER_TYPE })));

  // 最下段の決算の一覧(直近5年)。stockFinQuery.js
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const fin = await fetchFinTables(conn, code, daily.splits, today);

  return {
    code,
    shortCode: shortCode(code),
    name: master.CO_NAME,
    market: master.MARKET_NAME || '',
    sector: master.SECTOR33_NAME || '',
    delisted: master.DELISTED_FLAG === 'Y',
    d: daily.d, o: daily.o, h: daily.h, l: daily.l, c: daily.c, v: daily.v,
    margin,
    earnings,
    fin,
  };
}

//------------------------------------------------------------------
// 売買記録(JNL_TRADE)から、この銘柄の約定と保有(2026-12-04)
//------------------------------------------------------------------

/** 約定の種類の短い表示 */
const TRADE_LABEL = {
  'CASH|OPEN': '買', 'CASH|CLOSE': '売',
  'MLONG|OPEN': '信買', 'MLONG|CLOSE': '返売', 'MLONG|CONVERT': '現引',
  'MSHORT|OPEN': '信売', 'MSHORT|CLOSE': '返買', 'MSHORT|CONVERT': '現渡',
};
const KIND_LABEL = { CASH: '現物', MLONG: '信用買', MSHORT: '信用売' };

/**
 * チャートに出す約定と保有を作る(純粋関数)。
 * - 約定は買い・売り・信用の新規/返済・現引/現渡だけ(入庫・出庫は約定ではないので出さない)。
 *   数量・単価はチャートと同じく DB の分割(AdjFactor)で今の株数の水準に直す(約定日より後の係数の積 f で 数量÷f、単価×f)。
 * - 保有は売買記録の保有と同じ計算(journalPositions.computePositions、移動平均)。口座区分・現物/信用ごとに1件。
 * @param {object[]} trades journalQuery.fetchTrades の行
 * @param {object[]} positions computePositions の positions
 * @param {Array<{date:string, factor:number}>} splits この銘柄の分割の日
 */
function shapeChartJournal(trades, positions, splits) {
  const fAfter = (d) => splits.reduce((f, sp) => (sp.date > d ? f * sp.factor : f), 1);
  const out = [];
  for (const t of trades) {
    const label = TRADE_LABEL[t.positionKind + '|' + t.positionEffect];
    if (!label) continue;
    const f = fAfter(t.tradeDate);
    out.push({
      d: t.tradeDate,
      label,
      side: t.side === 'S' ? 'S' : 'B',
      qty: t.qty != null ? Math.round((t.qty / f) * 1e6) / 1e6 : null,
      price: t.price != null ? round4(t.price * f) : null,
      account: t.accountType || '',
    });
  }
  const holding = positions.map((p) => ({
    account: p.account,
    kind: p.kind,
    kindLabel: KIND_LABEL[p.kind] || p.kind,
    qty: p.qty,
    avgCost: round4(p.avgCost),
  }));
  return { trades: out, holding };
}

/**
 * 売買記録の約定と保有、この銘柄への書き込み(判断)。売買記録の表が無い(ddl を流していない)ときは null。
 * キャッシュしない(CSV を取り込んだらすぐ反映させるため。1銘柄分なので軽い)。
 * @param {oracledb.Connection} conn
 * @param {string} code 5桁
 */
async function fetchChartJournal(conn, code) {
  const jq = require('./journalQuery');
  const { computePositions } = require('./journalPositions');
  try {
    const trades = await jq.fetchTrades(conn, { code });
    const notes = await jq.fetchStockNotes(conn, code);
    if (!trades.length) return { trades: [], holding: [], notes };
    const splitMap = await jq.fetchSplits(conn, [code], trades[0].tradeDate);
    const { positions } = computePositions(trades, splitMap);
    return { ...shapeChartJournal(trades, positions, splitMap.get(code) || []), notes };
  } catch (err) {
    if (err && err.errorNum === 942) return null;
    throw err;
  }
}

module.exports = { fetchStockChart, fetchChartJournal, _internal: { adjustDaily, adjustMargin, mergeEarnings, periodLabel, shapeChartJournal } };
