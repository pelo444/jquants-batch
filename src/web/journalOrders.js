'use strict';

/**
 * 判断に書いた「何株を、いくらで買うか」を取り出し、購入検討リストごとに束ねる(純粋関数。DBには触らない)。
 * 判断タブの「購入検討リストごとの判断」の表と、判断カードの株数の行で使う。材料は journalQuery.fetchOrderSources。
 *
 * 【株数・買値をどこから取るか】
 *   1. 判断の「サイズの考え」に書いた文(例: 5株 × 2,203円 = 11,013円)。フォームで書き直した株数はここにしか無い
 *   2. 書いていない・読み取れないときは、損失回避チェックから残した値(JNL_DECISION_SNAPSHOT)。新規買い・買い増しだけ
 *   文の買値は円未満を丸めてあるので、残した値を丸めると同じになるときは、残した値(2,202.5円)を使う
 */

const BUY_ACTIONS = ['BUY', 'ADD'];
const CANDIDATE_ACTIONS = ['BUY', 'ADD', 'PASS'];

/** 損失回避チェックが入れる文のまま(書き足しなし)か */
const TEMPLATE_RE = /^[\d,]+株 × [\d,.]+円 = [\d,]+円(\(今回の合計 [\d,]+円 の [\d,.]+%\))?$/;

function toNum(s) {
  const n = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 「サイズの考え」から株数と買値を読む。株数が無ければ null */
function parseSizeNote(text) {
  if (!text) return null;
  const s = String(text).normalize('NFKC');
  const sh = s.match(/(\d[\d,]*)\s*株/);
  if (!sh || toNum(sh[1]) === null) return null;
  const pr = s.match(/株\s*[×xX*]\s*(\d[\d,]*(?:\.\d+)?)\s*円/);
  return { shares: toNum(sh[1]), price: pr ? toNum(pr[1]) : null };
}

/** 画面の円表示と同じ丸め(1,000円未満は小数1桁) */
function roundYen(v) {
  return v < 1000 ? Math.round(v * 10) / 10 : Math.round(v);
}

/** 訂正をさかのぼって、値を残した判断を探す(訂正した行には残した値が付かないため) */
function snapSource(d, byId) {
  const seen = new Set();
  let x = d;
  while (x && !seen.has(x.decisionId)) {
    if (x.listId) return x;
    seen.add(x.decisionId);
    x = x.supersedesId ? byId.get(x.supersedesId) : null;
  }
  return null;
}

/**
 * 1件の判断の注文の内容。株数も損切りも無ければ null。
 * @returns {{shares, price, yen, stopPct, stopPrice, noteIsTemplate}|null}
 */
function orderOf(d, byId) {
  const isBuy = BUY_ACTIONS.includes(d.action);
  const note = parseSizeNote(d.sizeNote);
  const src = snapSource(d, byId);
  const snapBuy = src && isBuy ? src.snapBuy : null;
  let shares = null;
  let price = null;
  if (note) {
    shares = note.shares;
    price = note.price;
    if (snapBuy && (price === null || roundYen(snapBuy) === price)) price = snapBuy;
  } else if (isBuy && d.listId) {
    shares = d.snapShares;
    price = d.snapBuy;
  }
  const stopPct = isBuy ? d.plannedStopPct : null;
  if (!shares && stopPct === null) return null;
  return {
    shares, price,
    yen: shares && price ? shares * price : null,
    stopPct,
    stopPrice: price && stopPct !== null ? price * (1 - stopPct / 100) : null,
    noteIsTemplate: !!d.sizeNote && TEMPLATE_RE.test(d.sizeNote),
  };
}

/** 次の行動への条件から、自動で入った株価の行と、書かれていない見出しだけの行を除く */
function ownConditions(text) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/).map((s) => s.trim()).filter((s) => s &&
    !/^(株価|株価以外|時間):$/.test(s) &&
    !/^株価: 買値 [\d,.]+円 から −[\d.]+%\([\d,.]+円\)で全部売る$/.test(s));
  return lines.length ? lines.join('\n') : null;
}

/** @returns {Map<number, object>} 判断ID → 注文の内容 */
function ordersById(decisions) {
  const byId = new Map(decisions.map((d) => [d.decisionId, d]));
  const out = new Map();
  decisions.forEach((d) => { const o = orderOf(d, byId); if (o) out.set(d.decisionId, o); });
  return out;
}

/** 訂正のもとになった最初の判断(訂正した日ではなく、最初に判断した日で購入済みかを見るため) */
function rootOf(d, byId) {
  const seen = new Set();
  let x = d;
  while (x.supersedesId && byId.has(x.supersedesId) && !seen.has(x.decisionId)) {
    seen.add(x.decisionId);
    x = byId.get(x.supersedesId);
  }
  return x;
}

/**
 * その判断のあとに、約定で購入が確認されているか。
 * 約定日が判断した日と同じときは、新規買いなら購入済みとする。買い増し・見送りは、判断より後に取り込まれた約定だけを数える
 * (同じ日に買ったあとで書いた、次の買い増しの判断を消さないため)。
 */
function isBought(d, byId, buysByCode) {
  const root = rootOf(d, byId);
  return (buysByCode.get(d.code) || []).some((b) => b.tradeDate > root.decisionDate ||
    (b.tradeDate === root.decisionDate && (d.action === 'BUY' || b.createdAt > root.createdAt)));
}

/**
 * 購入検討リストごとに、銘柄1つにつき一番新しい判断を1行にする。訂正された元の判断は出さない。
 * リストとの結び付きは、損失回避チェックから記録したときのリスト。手で書いた判断は、
 * リストに入っている間に書いた 新規買い・買い増し・見送り を、そのリストのものとして扱う。
 * 判断のあとに購入が確認された銘柄は出さない(注文が済んでいるため)。出す銘柄が無くなったリストも出さない。
 * リストは最後に判断を書いた順(新しいものが先)、銘柄はリストに入れた順。
 */
function buildBuyLists({ lists, members, decisions, buys = [] }) {
  const buysByCode = new Map();
  buys.forEach((b) => { if (!buysByCode.has(b.code)) buysByCode.set(b.code, []); buysByCode.get(b.code).push(b); });
  const byId = new Map(decisions.map((d) => [d.decisionId, d]));
  const orders = ordersById(decisions);
  const replaced = new Set(decisions.map((d) => d.supersedesId).filter(Boolean));
  const live = decisions.filter((d) => !replaced.has(d.decisionId))
    .map((d) => { const s = snapSource(d, byId); return { d, linked: s ? s.listId : null }; });

  const out = [];
  for (const l of lists) {
    const mem = members.filter((m) => m.listId === l.listId);
    const pos = new Map();
    mem.forEach((m, i) => { if (!pos.has(m.code)) pos.set(m.code, i); });
    const newest = new Map();
    for (const { d, linked } of live) {
      const mine = linked !== null ? linked === l.listId
        : CANDIDATE_ACTIONS.includes(d.action) && mem.some((m) => m.code === d.code &&
          m.addedDate <= d.decisionDate && (!m.removedDate || d.decisionDate <= m.removedDate));
      if (!mine) continue;
      const cur = newest.get(d.code);
      if (!cur || d.decisionDate > cur.decisionDate ||
        (d.decisionDate === cur.decisionDate && d.decisionId > cur.decisionId)) newest.set(d.code, d);
    }
    newest.forEach((d, code) => { if (isBought(d, byId, buysByCode)) newest.delete(code); });
    if (!newest.size) continue;
    const at = (c) => (pos.has(c) ? pos.get(c) : Infinity);
    const rows = Array.from(newest.values())
      .sort((a, b) => (at(a.code) === at(b.code) ? a.decisionId - b.decisionId : at(a.code) - at(b.code)))
      .map((d) => ({
        decisionId: d.decisionId, decisionDate: d.decisionDate, code: d.code, name: d.name, action: d.action,
        reasonText: d.reasonText, conditions: ownConditions(d.invalidation), sizeNote: d.sizeNote,
        order: orders.get(d.decisionId) || null,
      }));
    const buys = rows.filter((r) => BUY_ACTIONS.includes(r.action));
    out.push({
      listId: l.listId, name: l.name, closed: l.closed,
      lastDecisionId: Math.max(...rows.map((r) => r.decisionId)),
      rows,
      buyCount: buys.length,
      totalYen: buys.reduce((s, r) => s + (r.order && r.order.yen ? r.order.yen : 0), 0),
      unknownYen: buys.filter((r) => !r.order || !r.order.yen).length,
    });
  }
  return out.sort((a, b) => b.lastDecisionId - a.lastDecisionId);
}

module.exports = { parseSizeNote, ordersById, ownConditions, buildBuyLists };
