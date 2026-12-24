'use strict';
const assert = require('assert');
const { parseSizeNote, ordersById, ownConditions, buildBuyLists } = require('../src/web/journalOrders');

const D = (o) => ({ decisionDate: '2026-12-21', name: null, action: 'BUY', reasonText: 'r', invalidation: null,
  plannedStopPct: null, sizeNote: null, supersedesId: null, listId: null, snapBuy: null, snapShares: null, ...o });

assert.deepStrictEqual(parseSizeNote('5株 × 2,203円 = 11,013円(今回の合計 31,263円 の 35%)'), { shares: 5, price: 2203 });
assert.deepStrictEqual(parseSizeNote('１，０００株に減らす'), { shares: 1000, price: null });
assert.strictEqual(parseSizeNote('資金の5%。通常の半分'), null);

const ds = [
  D({ decisionId: 1, code: 'A0000', listId: 7, snapBuy: 2202.5, snapShares: 5, plannedStopPct: 8, sizeNote: '5株 × 2,203円 = 11,013円(今回の合計 31,263円 の 35%)' }),
  D({ decisionId: 2, code: 'A0000', supersedesId: 1, plannedStopPct: 8, sizeNote: '3株 × 2,203円 = 6,608円' }),
  D({ decisionId: 3, code: 'B0000', action: 'PASS', listId: 7, snapBuy: 500, snapShares: 100 }),
  D({ decisionId: 4, code: 'C0000', listId: 7, snapBuy: 430, snapShares: 100, plannedStopPct: 10 }),
  D({ decisionId: 5, code: 'E0000', sizeNote: '10株' }),
  D({ decisionId: 6, code: 'E0000', action: 'HOLD' }),
  D({ decisionId: 7, code: 'F0000', decisionDate: '2026-12-01' }),
];
const o = ordersById(ds);
assert.strictEqual(o.get(1).price, 2202.5);          // 丸めると同じ → 残した値
assert.strictEqual(o.get(1).noteIsTemplate, true);
assert.strictEqual(o.get(2).shares, 3);              // 訂正した株数が優先
assert.strictEqual(o.get(2).price, 2202.5);
assert.strictEqual(o.has(3), false);                 // 見送りに既定の100株を出さない
assert.strictEqual(o.get(4).yen, 43000);             // 文が無ければ残した値
assert.strictEqual(o.get(4).stopPrice, 387);

const m = (code, r) => ({ listId: 7, code, addedDate: '2026-12-10', removedDate: r || null });
const r = buildBuyLists({ lists: [{ listId: 7, name: 'L', closed: false }, { listId: 8, name: '空', closed: false }],
  members: [m('C0000'), m('A0000'), m('B0000'), m('E0000'), m('F0000')], decisions: ds });
assert.strictEqual(r.length, 1);
assert.deepStrictEqual(r[0].rows.map((x) => x.decisionId), [4, 2, 3, 5]); // リスト順・訂正元と、入れる前の判断は出ない
assert.strictEqual(r[0].totalYen, 43000 + 6607.5);
assert.strictEqual(r[0].unknownYen, 1);
assert.strictEqual(ownConditions('株価: 買値 2,203円 から −8%(2,026円)で全部売る\n株価以外: \n時間: '), null);
assert.strictEqual(ownConditions('株価: 買値 2,203円 から −8%(2,026円)で全部売る\n株価以外: 下方修正で全部売る\n時間: '), '株価以外: 下方修正で全部売る');

// 判断のあとに購入が確認された銘柄は出さない
const bl = (dd, buys) => buildBuyLists({ lists: [{ listId: 7, name: 'L', closed: false }], members: [], decisions: dd, buys })
  .flatMap((l) => l.rows.map((x) => x.decisionId));
const at = (h) => `2026-12-21 ${h}:00:00`;
const B = (o) => D({ listId: 7, createdAt: at('10'), ...o });
const T = (code, tradeDate, createdAt) => ({ code, tradeDate, createdAt });
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A' }), B({ decisionId: 2, code: 'B' })], [T('A', '2026-12-22', '2026-12-23 14:00:00')]), [2]);
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A' })], [T('A', '2026-12-20', '2026-12-23 14:00:00')]), [1]);   // 判断より前の買い
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A' })], [T('A', '2026-12-21', at('09'))]), []);                    // 同じ日に買ったあとで書いた新規買い
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A', action: 'ADD' })], [T('A', '2026-12-21', at('09'))]), [1]);    // 買ったあとの買い増しの判断
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A' }),
  D({ decisionId: 2, code: 'A', supersedesId: 1, decisionDate: '2026-12-24', createdAt: '2026-12-24 10:00:00' })],
[T('A', '2026-12-22', '2026-12-23 14:00:00')]), []);                                                                  // 買ったあとの訂正
assert.deepStrictEqual(bl([B({ decisionId: 1, code: 'A' }), B({ decisionId: 2, code: 'A', action: 'ADD', decisionDate: '2026-12-24' })],
  [T('A', '2026-12-22', '2026-12-23 14:00:00')]), [2]);
console.log('journalOrders: OK');
