'use strict';

/**
 * 銘柄の受け皿(銘柄グループ画面 /groups の左上)。表は ddl/46_stock_inbox.sql(JNL_STOCK_INBOX)。
 *
 *   騰落率一覧・参考情報・シグナルの表の「＋」(public/inboxButton.js)で入れる。
 *   並びは入れた順。すでに入っている銘柄を入れても何もしない(日時・出所は最初のまま)。
 *   銘柄マスタに無いコードは入れず、unknown として返す。
 *   出所(source)は SOURCES の中だけ。それ以外は 400。
 *   外す・グループへ組み入れたら行ごと消す。
 *   変更した後は、毎回受け皿の一覧を丸ごと返す(画面はそれで描き直す)。
 *
 * 表がまだ無いとき(ORA-00942)は、呼び出し側(server.js)が「DDL を流してください」と返す。
 */

const oracledb = require('oracledb');
const { _internal: { parseCodes } } = require('./chartWatch');

const OBJ = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const MAX_ADD = 500;

/** 入れた画面。値は表の SOURCE 列に入る。label は画面に出す名前 */
const SOURCES = {
  performance: '騰落率一覧',
  reference: '参考情報',
  demand: 'シグナル',
};

class InboxError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

function shortCode(c) { return c && c.length === 5 && c[4] === '0' ? c.slice(0, 4) : c; }

/** 出所をそろえる(純粋関数)。不正なら InboxError */
function cleanSource(input) {
  const s = String(input == null ? '' : input).trim();
  if (!Object.prototype.hasOwnProperty.call(SOURCES, s)) throw new InboxError(`出所の指定が不正です: "${s}"`);
  return s;
}

/** 一覧(入れた順)。銘柄名は銘柄マスタから。日時は日本時間の 'YYYY-MM-DD HH24:MI' */
async function fetchInbox(conn) {
  const r = await conn.execute(
    `SELECT b.code, m.co_name, b.source,
            TO_CHAR(FROM_TZ(b.added_at, 'UTC') AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') AS added_at
       FROM jnl_stock_inbox b
       LEFT JOIN equity_master m ON m.code = b.code
      ORDER BY b.added_at, b.inbox_id`, {}, OBJ);
  return r.rows.map((x) => ({
    code: x.CODE, shortCode: shortCode(x.CODE), name: x.CO_NAME || '',
    source: x.SOURCE, sourceLabel: SOURCES[x.SOURCE] || x.SOURCE, addedAt: x.ADDED_AT,
  }));
}

/**
 * 入れる。銘柄マスタに無いコードは入れない。
 * @returns {Promise<{added:string[], already:string[], unknown:string[], bad:string[], tooMany:boolean, items:object[]}>}
 */
async function addInbox(conn, input, rawSource) {
  const source = cleanSource(rawSource);
  const { codes, bad } = parseCodes(input);
  const tooMany = codes.length > MAX_ADD;
  const list = codes.slice(0, MAX_ADD);
  const added = [], already = [], unknown = [];
  if (list.length) {
    const binds = {};
    const ph = list.map((c, i) => { binds['c' + i] = c; return ':c' + i; }).join(',');
    const known = new Set((await conn.execute(
      `SELECT code FROM equity_master WHERE code IN (${ph})`, binds, OBJ)).rows.map((x) => x.CODE));
    const exist = new Set((await conn.execute(
      `SELECT code FROM jnl_stock_inbox WHERE code IN (${ph})`, binds, OBJ)).rows.map((x) => x.CODE));
    for (const c of list) {
      if (!known.has(c)) { unknown.push(shortCode(c)); continue; }
      if (exist.has(c)) { already.push(shortCode(c)); continue; }
      await conn.execute(`INSERT INTO jnl_stock_inbox (code, source) VALUES (:c, :s)`, { c, s: source });
      added.push(shortCode(c));
    }
    await conn.commit();
  }
  return { added, already, unknown, bad, tooMany, items: await fetchInbox(conn) };
}

/** 外す(1件でも複数でも)。入っていないコードは黙って飛ばす */
async function removeInbox(conn, input) {
  const { codes } = parseCodes(input);
  const list = codes.slice(0, MAX_ADD);
  if (list.length) {
    const binds = {};
    const ph = list.map((c, i) => { binds['c' + i] = c; return ':c' + i; }).join(',');
    await conn.execute(`DELETE FROM jnl_stock_inbox WHERE code IN (${ph})`, binds);
    await conn.commit();
  }
  return { items: await fetchInbox(conn) };
}

module.exports = { fetchInbox, addInbox, removeInbox, SOURCES, MAX_ADD, InboxError, _internal: { cleanSource } };
