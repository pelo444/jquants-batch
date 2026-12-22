'use strict';

/**
 * シグナルのページの「ふるい」タブ(/demand#screen)のクエリ。
 *
 * ふるいの判定は日次バッチ(src/screenDaily.js)が SCREEN_DAILY に入れたものを読むだけで、ここでは計算しない。
 * ふるいごとに一番新しい判定日の行を使う。掛け合わせ(どのふるいを選ぶか)は画面側(public/demand.js)で行う。
 *
 * 返す銘柄は、KEEP のふるいのどれか1つに当てはまるものだけ(どれにも当てはまらない銘柄は、何を選んでも残らないため)。
 *
 * ふるいの名前・列の見出し・値の書き方は src/screens/index.js が正本。
 * ふるいを足したときは、そこに1件足せばチェック欄と列が増える(この画面の側は直さない)。
 *
 * 株価・時価総額・売買代金の出し方は purchaseQuery.js(銘柄購入の一覧)と同じ。
 */

const oracledb = require('oracledb');
const SCREENS = require('../screens');

const OBJ = { outFormat: oracledb.OUT_FORMAT_OBJECT };

/** 最初に開いたときにチェックを付けておくふるい(2026-12-22 PELO) */
const DEFAULT_SCREENS = ['earn_growth2', 'overhead15'];

const LATEST = `
    ld AS (SELECT screen_id, MAX(calc_date) AS d FROM screen_daily GROUP BY screen_id),
    s AS (
        SELECT sd.screen_id, sd.code, sd.calc_date, sd.passed, sd.val_num, sd.val_text, sd.since_date
        FROM screen_daily sd JOIN ld ON ld.screen_id = sd.screen_id AND ld.d = sd.calc_date
    ),
    target AS (
        SELECT DISTINCT s.code FROM s JOIN screen_master m ON m.screen_id = s.screen_id
        WHERE s.passed = 'Y' AND m.kind = 'KEEP'
    )`;

/** ふるいの一覧。判定がまだ1日分も無いふるいは calcDate = null */
async function fetchScreens(conn) {
  const r = await conn.execute(
    `WITH ${LATEST}
     SELECT screen_id, TO_CHAR(MAX(calc_date), 'YYYY-MM-DD') AS calc_date,
            SUM(CASE WHEN passed = 'Y' THEN 1 ELSE 0 END) AS cnt
     FROM s GROUP BY screen_id`, {}, OBJ);
  const byId = new Map(r.rows.map((x) => [x.SCREEN_ID, x]));
  return SCREENS.map((d) => {
    const x = byId.get(d.id);
    return {
      id: d.id,
      name: d.name,
      kind: d.kind,
      description: d.description,
      valLabel: d.valLabel,
      col: Object.assign({ group: d.name, label: '値', digits: 1, unit: '' }, d.col),
      calcDate: x ? x.CALC_DATE : null,
      count: x ? x.CNT : null,
    };
  });
}

/** 銘柄ごとに1件。vals はふるいの id → { p: 当てはまるか, v: 数, t: 中身の文, s: いつから } */
async function fetchStocks(conn) {
  const info = await conn.execute(
    `WITH ${LATEST},
     lastd AS (SELECT MAX(price_date) AS d FROM equity_price_daily),
     px AS (
        SELECT p.code, p.close_price, p.turnover_value,
               ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date DESC) AS rn
        FROM equity_price_daily p, lastd
        WHERE p.code IN (SELECT code FROM target)
          AND p.price_date > lastd.d - 60
          AND p.close_price IS NOT NULL
     ),
     agg AS (
        SELECT code, MAX(CASE WHEN rn = 1 THEN close_price END) AS last_close,
               AVG(CASE WHEN rn <= 20 THEN turnover_value END) AS tv20
        FROM px GROUP BY code
     ),
     fs AS (
        SELECT code, disc_date, sh_out_fy - NVL(tr_sh_fy, 0) AS shares FROM (
            SELECT f.code, f.disc_date, f.sh_out_fy, f.tr_sh_fy,
                   ROW_NUMBER() OVER (PARTITION BY f.code ORDER BY f.disc_date DESC, f.disc_no DESC) AS r
            FROM financial_summary f
            WHERE f.code IN (SELECT code FROM target) AND f.sh_out_fy IS NOT NULL)
        WHERE r = 1
     ),
     spl AS (
        SELECT fs.code, EXP(SUM(LN(NULLIF(p.adj_factor, 0)))) AS prodf
        FROM fs JOIN equity_price_daily p
          ON p.code = fs.code AND p.price_date > fs.disc_date AND p.adj_factor <> 1
        GROUP BY fs.code
     )
     SELECT t.code, em.co_name, em.sector33_name, em.market_name, a.last_close, a.tv20,
            a.last_close * fs.shares / NVL(spl.prodf, 1) AS market_cap
     FROM target t
     LEFT JOIN equity_master em ON em.code = t.code
     LEFT JOIN agg a ON a.code = t.code
     LEFT JOIN fs ON fs.code = t.code
     LEFT JOIN spl ON spl.code = t.code
     ORDER BY t.code`, {}, OBJ);

  const vals = await conn.execute(
    `WITH ${LATEST}
     SELECT s.screen_id, s.code, s.passed, s.val_num, s.val_text, TO_CHAR(s.since_date, 'YYYY-MM-DD') AS since_date
     FROM s WHERE s.code IN (SELECT code FROM target)`, {}, OBJ);

  const byCode = new Map();
  info.rows.forEach((x) => byCode.set(x.CODE, {
    code: x.CODE,
    coName: x.CO_NAME,
    sector33Name: x.SECTOR33_NAME,
    marketName: x.MARKET_NAME,
    close: x.LAST_CLOSE,
    marketCapOku: x.MARKET_CAP === null || x.MARKET_CAP === undefined ? null : x.MARKET_CAP / 1e8,
    turnoverOku: x.TV20 === null || x.TV20 === undefined ? null : x.TV20 / 1e8,
    vals: {},
  }));
  vals.rows.forEach((x) => {
    const r = byCode.get(x.CODE);
    if (r) r.vals[x.SCREEN_ID] = { p: x.PASSED === 'Y', v: x.VAL_NUM, t: x.VAL_TEXT, s: x.SINCE_DATE };
  });
  return Array.from(byCode.values());
}

async function fetchScreenTab(conn) {
  const screens = await fetchScreens(conn);
  const rows = await fetchStocks(conn);
  return { screens, defaults: DEFAULT_SCREENS, rows };
}

module.exports = { fetchScreenTab, DEFAULT_SCREENS };
