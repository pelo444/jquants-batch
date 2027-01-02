'use strict';

/**
 * EDINET の書類CSVの行(src/edinetDoc.js の fetchRows)から、当期末の貸借対照表の項目を取り出す(純粋関数)。
 *
 * 【使う行】
 *   コンテキストID が CurrentYearInstant(有報)/ InterimInstant(半期)のもの。単体は末尾に _NonConsolidatedMember。
 *   要素ID が jppfs_cor(日本基準)/ jpigp_cor(IFRS)/ 会社独自(…_E00000-000:)のもの。単位は円。
 * 【連結か単体か】
 *   書類の「連結決算の有無」で決める。連結ありの会社で連結の貸借対照表が読めないときは、単体で代えず NO_BS にする
 *   (米国基準の会社など。単体の数字を会社全体の数字と取り違えないため)。
 */

const ITEM_RE = /^(jppfs_cor|jpigp_cor):|_E\d{5}-\d{3}:/;
const LIAB_RE = /^(jppfs_cor:Liabilities|jpigp_cor:LiabilitiesIFRS)$/;
const NUM_RE = /^-?\d+(\.\d+)?$/;
const NC = '_NonConsolidatedMember';
const BASE_CONTEXT = { 120: 'CurrentYearInstant', 160: 'InterimInstant' };

function dei(rows, name) {
  const r = rows.find((x) => x.elementId === `jpdei_cor:${name}`);
  return r && r.value && r.value !== '－' ? r.value : null;
}

function itemsOf(rows, contextId) {
  const seen = new Set();
  const items = [];
  for (const r of rows) {
    if (r.contextId !== contextId || r.unit !== '円') continue;
    if (!ITEM_RE.test(r.elementId || '') || !NUM_RE.test(r.value || '') || seen.has(r.elementId)) continue;
    seen.add(r.elementId);
    items.push({ elementId: r.elementId, label: r.label || null, amount: Number(r.value) });
  }
  return items;
}

function extractBs(rows, docTypeCode) {
  const base = BASE_CONTEXT[docTypeCode];
  if (!base) throw new Error(`未対応の書類種別です: ${docTypeCode}`);
  const acctStd = dei(rows, 'AccountingStandardsDEI');
  const consolidated = dei(rows, 'WhetherConsolidatedFinancialStatementsArePreparedDEI');
  const hasBs = (items) => items.some((i) => LIAB_RE.test(i.elementId));

  const c = itemsOf(rows, base);
  if (hasBs(c)) return { status: 'OK', scope: 'C', acctStd, items: c };
  if (consolidated !== 'true') {
    const n = itemsOf(rows, base + NC);
    if (hasBs(n)) return { status: 'OK', scope: 'N', acctStd, items: n };
  }
  return { status: 'NO_BS', scope: null, acctStd, items: [] };
}

module.exports = { extractBs };
