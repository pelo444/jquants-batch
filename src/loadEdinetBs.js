'use strict';

/**
 * 有価証券報告書・半期報告書の貸借対照表の取込(EDINET_BS / EDINET_BS_ITEM)。表は ddl/54_edinet_bs.sql。
 *
 * 【使い方】
 *   node src/loadEdinetBs.js               上場中の各銘柄の一番新しい書類のうち、まだ取っていないもの全部
 *   node src/loadEdinetBs.js --limit 20    20件だけ
 *   node src/loadEdinetBs.js --code 33330  1銘柄だけ
 *   node src/loadEdinetBs.js --dry-run     DBに書かず、読めた結果だけ表示
 *
 * 【途中で止めてよい】
 *   書類1件ごとにコミットし、取った書類は次から飛ばす。止まったら同じコマンドで続きから始まる。
 * 【間隔】
 *   1件ごとに2秒あける。EDINET が 429(回数が多すぎる)を返したら1分待ってやり直す。
 */

const oracledb = require('oracledb');
const db = require('./db');
const { fetchRows } = require('./edinetDoc');
const { extractBs } = require('./edinetBs');

const INTERVAL_MS = 2000;
const BACKOFF_MS = 60000;
const MAX_TRY = 4;
const MAX_FAIL_IN_ROW = 5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SQL_TARGET = `
SELECT doc_id, code, doc_type_code, period_end, sub_date FROM (
  SELECT s.doc_id, s.code, s.doc_type_code,
         TO_CHAR(s.cur_per_en, 'YYYY-MM-DD') AS period_end, TO_CHAR(s.sub_date, 'YYYY-MM-DD') AS sub_date,
         ROW_NUMBER() OVER (PARTITION BY s.code ORDER BY s.cur_per_en DESC NULLS LAST, s.sub_date DESC, s.doc_id DESC) AS rn
    FROM edinet_major_shareholder s
    JOIN equity_master m ON m.code = s.code
   WHERE s.doc_type_code IN ('120', '160')
     AND m.delisted_flag = 'N'
     AND m.market_name IN ('プライム', 'スタンダード', 'グロース')
) t
WHERE rn = 1
  AND (:code IS NULL OR code = :code)
  AND NOT EXISTS (SELECT 1 FROM edinet_bs b WHERE b.doc_id = t.doc_id)
ORDER BY code`;

const SQL_DOC = `
INSERT INTO edinet_bs (doc_id, code, doc_type_code, period_end, sub_date, status, scope, acct_std, item_count)
VALUES (:docId, :code, :docType, TO_DATE(:periodEnd, 'YYYY-MM-DD'), TO_DATE(:subDate, 'YYYY-MM-DD'),
        :status, :scope, :acctStd, :itemCount)`;

const SQL_ITEM = 'INSERT INTO edinet_bs_item (doc_id, item_seq, element_id, label, amount) VALUES (:1, :2, :3, :4, :5)';

function parseArgs(argv) {
  const a = { limit: null, code: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--limit') {
      a.limit = Number(argv[(i += 1)]);
      if (!Number.isInteger(a.limit) || a.limit < 1) throw new Error('--limit は1以上の整数');
    } else if (k === '--code') {
      a.code = argv[(i += 1)];
      if (!/^[0-9A-Z]{5}$/.test(a.code || '')) throw new Error('--code は5桁コード');
    } else if (k === '--dry-run') a.dryRun = true;
    else throw new Error(`知らない引数: ${k}`);
  }
  return a;
}

async function readDoc(docId, docType) {
  for (let n = 1; ; n += 1) {
    try {
      return extractBs(await fetchRows(docId), docType);
    } catch (e) {
      if (e.code === 'NO_CSV') return { status: 'NO_CSV', scope: null, acctStd: null, items: [] };
      if (!e.retryable || n >= MAX_TRY) throw e;
      console.log(`  ${e.message} → 1分待ってやり直す(${n}回目)`);
      await sleep(BACKOFF_MS);
    }
  }
}

async function save(doc, bs) {
  await db.withConnection(async (conn) => {
    await conn.execute(SQL_DOC, { ...doc, status: bs.status, scope: bs.scope, acctStd: bs.acctStd, itemCount: bs.items.length });
    if (bs.items.length) {
      await conn.executeMany(SQL_ITEM, bs.items.map((r, i) => [doc.docId, i + 1, r.elementId, r.label, r.amount]), {
        bindDefs: [
          { type: oracledb.STRING, maxSize: 20 },
          { type: oracledb.NUMBER },
          { type: oracledb.STRING, maxSize: 1600 },
          { type: oracledb.STRING, maxSize: 1600 },
          { type: oracledb.NUMBER },
        ],
      });
    }
    await conn.commit();
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const res = await db.withConnection((conn) => conn.execute(SQL_TARGET, { code: args.code }, { maxRows: 0 }));
  let docs = res.rows.map(([docId, code, docType, periodEnd, subDate]) => ({ docId, code, docType, periodEnd, subDate }));
  const total = docs.length;
  if (args.limit) docs = docs.slice(0, args.limit);
  console.log(`まだ取っていない書類 ${total}件。今回は ${docs.length}件`);

  const count = { OK: 0, NO_BS: 0, NO_CSV: 0 };
  const failed = [];
  let inRow = 0;
  for (let i = 0; i < docs.length; i += 1) {
    if (i > 0) await sleep(INTERVAL_MS);
    const d = docs[i];
    try {
      const bs = await readDoc(d.docId, d.docType);
      if (!args.dryRun) await save(d, bs);
      count[bs.status] += 1;
      inRow = 0;
      if (args.dryRun || args.code || bs.status !== 'OK') {
        console.log(`  ${d.code} ${d.docId}: ${bs.status} ${bs.scope || ''} ${bs.acctStd || ''} ${bs.items.length}項目`);
      }
    } catch (e) {
      failed.push(`${d.code} ${e.message}`);
      console.error(`  失敗 ${d.code} ${e.message}`);
      inRow += 1;
      if (e.fatal || inRow >= MAX_FAIL_IN_ROW) {
        console.error('失敗が続くため止めます。原因を直してから同じコマンドで続きを取れます');
        break;
      }
    }
    if ((i + 1) % 50 === 0) console.log(`${i + 1}/${docs.length}件 ${new Date().toLocaleTimeString('ja-JP')}`);
  }
  console.log(`終わり: 読めた ${count.OK} / 貸借対照表なし ${count.NO_BS} / CSVなし ${count.NO_CSV} / 失敗 ${failed.length}`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.closePool());
