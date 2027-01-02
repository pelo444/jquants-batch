'use strict';
// 実行: node tests/edinetBs.test.js
const assert = require('assert');
const { extractBs } = require('../src/edinetBs');

const row = (elementId, contextId, value, unit = '円') => ({ elementId, label: 'x', contextId, unit, value });
const dei = (v) => row('jpdei_cor:WhetherConsolidatedFinancialStatementsArePreparedDEI', 'FilingDateInstant', v, '－');
const NC = '_NonConsolidatedMember';

// 連結を優先し、前期末・大株主などの行は入れない。同じ要素IDは最初の1つ
let r = extractBs([
  dei('true'),
  row('jppfs_cor:BondsPayable', 'CurrentYearInstant', '100'),
  row('jppfs_cor:BondsPayable', 'CurrentYearInstant', '999'),
  row('jppfs_cor:BondsPayable', 'Prior1YearInstant', '50'),
  row('jpcrp_cor:NumberOfEmployees', 'CurrentYearInstant', '7'),
  row('jpcrp030000-asr_E00001-000:MyLoanCL', 'CurrentYearInstant', '30'),
  row('jppfs_cor:Liabilities', 'CurrentYearInstant', '130'),
  row('jppfs_cor:Liabilities', `CurrentYearInstant${NC}`, '5'),
], '120');
assert.deepStrictEqual([r.status, r.scope, r.items.map((i) => i.amount)], ['OK', 'C', [100, 30, 130]]);

// 連結を作っていない会社は単体
r = extractBs([dei('false'), row('jppfs_cor:Liabilities', `InterimInstant${NC}`, '5')], '160');
assert.deepStrictEqual([r.status, r.scope], ['OK', 'N']);

// 連結ありなのに連結が読めないときは、単体で代えない
r = extractBs([dei('true'), row('jppfs_cor:Liabilities', `CurrentYearInstant${NC}`, '5')], '120');
assert.strictEqual(r.status, 'NO_BS');

// 円でない金額は使わない
r = extractBs([dei('true'), row('jppfs_cor:Liabilities', 'InterimInstant', '5', '米ドル')], '160');
assert.strictEqual(r.status, 'NO_BS');
console.log('edinetBs: OK');
