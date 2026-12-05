'use strict';

/**
 * 大量保有報告書の自由記述欄(保有目的 HldgPurp / 重要提案行為等 ImpProp)を、
 * J-Quants API が今返す生の値のまま確認するためのスクリプト。DBには接続しない。
 *
 * 背景(2026-12-05):
 *   DBの HLDG_PURP / IMP_PROP に、HTMLの書式指定(CSS。「h1 {line-height: ...」)が
 *   本文に混ざっている行がある。書式が先頭にある行は、書式だけで1000文字に達して
 *   本文が切り詰めで失われている。2026-10以降の提出分には見当たらない。
 *   古い提出日を今のAPIで取り直すと何が返るかを確かめる。
 *
 * 使い方:
 *   node scripts/inspect-edinet-text.js --date 2026-09-10 --doc S100Z15Z
 *   node scripts/inspect-edinet-text.js --date 2026-09-07 --doc S100Z0K1,S100Z0K2
 *   node scripts/inspect-edinet-text.js --code 40610 --doc S100Z15Z
 *
 * 出力:
 *   - 画面: 書類ごと・保有者ごとに、文字数、書式(CSS)・タグの有無、先頭と末尾
 *   - ファイル: output/edinet-text-<DOC_ID>.json (その書類のレスポンス全体)
 */

const fs = require('fs');
const path = require('path');
const jquantsClient = require('../src/jquantsClient');

const ENDPOINT = '/edinet/large-volume-shareholders';
const FIELDS = ['HldgPurp', 'ImpProp'];

function parseArgs(argv) {
  const params = {};
  let docIds = [];
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--date') params.date = value;
    else if (key === '--code') params.code = value;
    else if (key === '--doc') docIds = value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return { params, docIds };
}

function describe(label, v) {
  if (v === null || v === undefined) {
    console.log(`    ${label}: (null)`);
    return;
  }
  const s = String(v);
  const hasCss = /font-family|line-height/.test(s);
  const hasTag = /<[a-zA-Z\/!][^>]*>/.test(s);
  const cssPos = s.search(/h1\s*\{/);
  console.log(
    `    ${label}: ${s.length}文字` +
      ` / 書式(CSS): ${hasCss ? 'あり' : 'なし'}` +
      (cssPos >= 0 ? `(${cssPos + 1}文字目から)` : '') +
      ` / タグ: ${hasTag ? 'あり' : 'なし'}`
  );
  console.log(`      先頭: ${JSON.stringify(s.slice(0, 200))}`);
  if (s.length > 200) console.log(`      末尾: ${JSON.stringify(s.slice(-300))}`);
}

async function main() {
  const { params, docIds } = parseArgs(process.argv.slice(2));
  if (!params.date && !params.code) {
    console.error('使い方: node scripts/inspect-edinet-text.js (--date YYYY-MM-DD | --code XXXXX) [--doc S100XXXX,S100YYYY]');
    process.exit(1);
  }

  console.log(`GET ${ENDPOINT}`, params);
  const docs = await jquantsClient.fetchAllApiPages(ENDPOINT, params);
  console.log(`取得件数: ${docs.length}件`);

  const targets = docIds.length > 0 ? docs.filter((d) => docIds.includes(d.DocId)) : docs;
  const missing = docIds.filter((id) => !docs.some((d) => d.DocId === id));
  if (missing.length > 0) console.log(`見つからなかった書類: ${missing.join(', ')}`);

  const outDir = path.join(__dirname, '..', 'output');
  fs.mkdirSync(outDir, { recursive: true });

  for (const doc of targets) {
    console.log(`\n=== ${doc.DocId} ${doc.SubDate || ''} ${doc.Code || ''} ${doc.IsrName || ''} ===`);
    const holders = Array.isArray(doc.Hldrs) ? doc.Hldrs : [];
    holders.forEach((h, i) => {
      console.log(`  [${i + 1}] ${h.HldrName || ''}`);
      for (const f of FIELDS) describe(f, h[f]);
    });
    const file = path.join(outDir, `edinet-text-${doc.DocId}.json`);
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    console.log(`  → ${path.relative(process.cwd(), file)} に全体を保存`);
  }
}

main().catch((err) => {
  console.error('エラー:', err);
  process.exit(1);
});
