'use strict';

/**
 * 有価証券報告書・半期報告書の貸借対照表の項目名を確かめるための調査用スクリプト。
 * 金融庁 EDINET API から見本の書類を取り、金額の行だけを output/edinet_bs_sample/ に保存する。
 * DBには接続しない。取込の前に、有利子負債などがどの要素IDで入っているかを見るために使う。
 *
 * 使い方(.env に JQB_EDINET_API_KEY を入れてから):
 *   node scripts/inspect-edinet-bs.js              見本の14社
 *   node scripts/inspect-edinet-bs.js S100ZE6G     書類番号を指定(複数可)
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { fetchRows } = require('../src/edinetDoc');

// 会計基準(日本基準の連結・単体、IFRS)と書類(有報・半期)が散らばるように選んだ。
// 時価総額20億円以上3,000億円未満(2026-12-30 終値)
const SAMPLES = {
  S100YYKB: '523A0 セイワHD IFRS 有報',
  S100ZP2E: '73720 デコルテHD IFRS 有報',
  S100ZE6G: '40230 クレハ IFRS 半期',
  S100YV4J: '36800 ホットリンク IFRS 半期',
  S100Z3CP: '33000 アンビションDX 日本基準連結 有報',
  S100ZAH4: '218A0 Liberaware 日本基準連結 有報',
  S100Z2GT: '18440 大盛工業 日本基準連結 有報',
  S100YWMP: '33500 メタプラネット 日本基準連結 半期',
  S100ZE4H: '85660 リトレス 日本基準連結 半期',
  S100YVWY: '59570 日東精工 日本基準連結 半期',
  S100YTVJ: '71260 グローバルスタイル 単体 有報',
  S100ZJGN: '373A0 リップス 単体 有報',
  S100Z4RP: '33330 あさひ 単体 半期',
  S100ZCX0: '59410 中西製作所 単体 半期',
};
const OUT_DIR = path.join(__dirname, '..', 'output', 'edinet_bs_sample');
const INTERVAL_MS = 3000;
const COLS = ['elementId', 'label', 'contextId', 'relYear', 'scope', 'periodType', 'unit', 'value'];

async function main() {
  const args = process.argv.slice(2);
  const ids = args.length ? args : Object.keys(SAMPLES);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let failed = 0;
  for (let i = 0; i < ids.length; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, INTERVAL_MS));
    const id = ids[i];
    try {
      const rows = (await fetchRows(id)).filter((r) => r.periodType === '時点' && /^-?[\d.]+$/.test(r.value || ''));
      const lines = [COLS.join('\t'), ...rows.map((r) => COLS.map((c) => String(r[c] ?? '').replace(/\s+/g, ' ')).join('\t'))];
      fs.writeFileSync(path.join(OUT_DIR, `${id}.tsv`), `${lines.join('\n')}\n`);
      console.log(`${id} ${SAMPLES[id] || ''}: ${rows.length}行を保存`);
    } catch (e) {
      failed += 1;
      console.error(e.message);
      if (/環境変数|HTTP 401|"StatusCode": ?401/i.test(e.message)) break;
    }
  }
  console.log(`終わり(失敗 ${failed}件)。保存先: ${OUT_DIR}`);
  if (failed) process.exitCode = 1;
}

main();
