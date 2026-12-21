'use strict';
// 受け皿(stockInbox.js)と、調査対象の入れ替え(chartWatch.replaceWatch)。DB は表を配列で持つ偽物で代える
const assert = require('assert');
const inbox = require('../src/web/stockInbox');
const watch = require('../src/web/chartWatch');

function fakeConn() {
  const t = { master: new Set(['66130', '50330', '285A0', '72030']), inbox: [], watch: [] };
  let pending = null; // commit 前の変更(rollback で戻す)
  const snap = () => { if (!pending) pending = { inbox: t.inbox.slice(), watch: t.watch.slice() }; };
  const inList = (b) => Object.keys(b).filter((k) => /^c\d+$/.test(k)).map((k) => b[k]);
  return {
    t,
    failOnInsert: false,
    async execute(sql, b = {}) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (/^SELECT code FROM equity_master/.test(q)) return { rows: inList(b).filter((c) => t.master.has(c)).map((c) => ({ CODE: c })) };
      if (/^SELECT code FROM jnl_stock_inbox/.test(q)) return { rows: t.inbox.filter((r) => inList(b).includes(r.code)).map((r) => ({ CODE: r.code })) };
      if (/^SELECT code FROM jnl_chart_watch/.test(q)) return { rows: t.watch.filter((c) => inList(b).includes(c)).map((c) => ({ CODE: c })) };
      if (/FROM jnl_stock_inbox b/.test(q)) return { rows: t.inbox.map((r) => ({ CODE: r.code, CO_NAME: 'n' + r.code, SOURCE: r.source, ADDED_AT: '2026-12-17 20:00' })) };
      if (/FROM jnl_chart_watch w/.test(q)) return { rows: t.watch.map((c) => ({ CODE: c, CO_NAME: 'n' + c })) };
      if (/^INSERT INTO jnl_stock_inbox/.test(q)) { snap(); t.inbox.push({ code: b.c, source: b.s }); return {}; }
      if (/^DELETE FROM jnl_stock_inbox WHERE code IN/.test(q)) { snap(); const l = inList(b); t.inbox = t.inbox.filter((r) => !l.includes(r.code)); return {}; }
      if (/^DELETE FROM jnl_chart_watch$/.test(q)) { snap(); t.watch = []; return {}; }
      if (/^INSERT INTO jnl_chart_watch/.test(q)) { if (this.failOnInsert) throw new Error('boom'); snap(); t.watch.push(b.c); return {}; }
      throw new Error('想定していないSQL: ' + q);
    },
    async commit() { pending = null; },
    async rollback() { if (pending) { t.inbox = pending.inbox; t.watch = pending.watch; } pending = null; },
  };
}

(async () => {
  // 出所は決まった名前だけ
  assert.strictEqual(inbox._internal.cleanSource('demand'), 'demand');
  assert.throws(() => inbox._internal.cleanSource('groups'), /出所/);
  assert.throws(() => inbox._internal.cleanSource(''), /出所/);

  // 入れる: 4桁は5桁に、マスタに無いものは入れない、2回目は already
  const c = fakeConn();
  let r = await inbox.addInbox(c, ['6613', '9999'], 'performance');
  assert.deepStrictEqual(r.added, ['6613']);
  assert.deepStrictEqual(r.unknown, ['9999']);
  r = await inbox.addInbox(c, '6613, 285A', 'demand');
  assert.deepStrictEqual(r.added, ['285A']);
  assert.deepStrictEqual(r.already, ['6613']);
  assert.deepStrictEqual(r.items.map((x) => [x.shortCode, x.source, x.sourceLabel]),
    [['6613', 'performance', '騰落率一覧'], ['285A', 'demand', 'シグナル']]); // 出所は最初のまま
  await assert.rejects(inbox.addInbox(c, '5033', 'nowhere'), /出所/);

  // 外す: まとめても1件でも。入っていないコードは飛ばす
  r = await inbox.removeInbox(c, ['66130', '7203']);
  assert.deepStrictEqual(r.items.map((x) => x.shortCode), ['285A']);

  // 調査対象の入れ替え: 渡した順、マスタに無いものは入れない
  c.t.watch = ['72030'];
  r = await watch.replaceWatch(c, ['5033', '6613', '1111']);
  assert.deepStrictEqual(c.t.watch, ['50330', '66130']);
  assert.deepStrictEqual(r.unknown, ['1111']);
  assert.deepStrictEqual(r.items.map((x) => x.shortCode), ['5033', '6613']);

  // 途中で失敗したら元の一覧のまま
  c.failOnInsert = true;
  await assert.rejects(watch.replaceWatch(c, ['285A']), /boom/);
  assert.deepStrictEqual(c.t.watch, ['50330', '66130']);

  console.log('stockInbox.test.js ok');
})().catch((e) => { console.error(e); process.exit(1); });
