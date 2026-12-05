'use strict';

/**
 * NBIM(ノルウェー政府年金基金グローバル)の日本株保有の取り込み。ddl/42 のテーブルに入れる。
 *
 * 【手動取込である理由】
 * J-Quants の配信データではない。nbim.no の「All investments」で国=Japan に絞って
 * Excel を落とし、人が置く。公表は年2回(12月末・6月末)。日次バッチのPhaseには入れない。
 *
 * 【手順】
 *   1. Excel を manual_dl_datas/NBIM/ に nbim_jp_YYYYMMDD.xlsx(基準日)という名前で置く
 *      ※ Excel の中に基準日が無いので、名前が唯一の手がかり
 *   2. python3 scripts/convert-nbim-xlsx.py ../manual_dl_datas/NBIM --out ../manual_dl_datas/nbim_holding.csv
 *   3. node src/loadNbim.js ../manual_dl_datas/nbim_holding.csv --dry-run
 *   4. node src/loadNbim.js ../manual_dl_datas/nbim_holding.csv
 *   5. 「銘柄コードが決まらなかった名前」が出たら scripts/nbim_code_map_manual.csv に足して 4 をやり直す
 *
 * 【使い方】
 *   node src/loadNbim.js <csv> [--dry-run] [--rematch] [--map <手で決めた対応のCSV>]
 *     --dry-run  DBに触らず、CSVと対応表CSVを読んで件数だけ表示
 *     --rematch  自動照合(AUTO)の結果を捨ててやり直す。照合の規則を変えたときに使う
 *     --map      既定は scripts/nbim_code_map_manual.csv
 *
 * 【冪等性】
 *   本表は CSV にある基準日の分を消して入れ直す。同じCSVを何度流しても同じ結果。
 *   NBIM_CODE_MAP の AUTO 行は一度入ると残る(--rematch で作り直す)。MANUAL / NONE は毎回CSVから上書き。
 */

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const oracledb = require('oracledb');

const db = require('./db');
const mergeSql = require('./mergeSql');

const STG_TABLE = 'nbim_equity_holding_stg';
const DEFAULT_MAP = path.join(__dirname, '..', 'scripts', 'nbim_code_map_manual.csv');

// convert-nbim-xlsx.py の CSV_HEADER と揃えること
const COLUMNS = [
  'as_of_date', 'period_type', 'company_name_en', 'market_value_nok', 'sector',
  'ownership_pct', 'country', 'incorporation_country', 'src_file',
];
const VALUE_EXPRESSIONS = ["TO_DATE(?, 'YYYY-MM-DD')"];
const BIND_DEFS = [
  { type: oracledb.STRING, maxSize: 10 },
  { type: oracledb.STRING, maxSize: 8 },
  { type: oracledb.STRING, maxSize: 800 },
  { type: oracledb.NUMBER },
  { type: oracledb.STRING, maxSize: 400 },
  { type: oracledb.NUMBER },
  { type: oracledb.STRING, maxSize: 400 },
  { type: oracledb.STRING, maxSize: 400 },
  { type: oracledb.STRING, maxSize: 800 },
];

function readHoldingCsv(csvPath) {
  const records = parse(fs.readFileSync(csvPath, 'utf8'), { columns: true, skip_empty_lines: true, trim: true });
  if (records.length === 0) throw new Error('CSVにデータ行がありません');
  const missing = COLUMNS.filter((c) => !(c in records[0]));
  if (missing.length > 0) {
    throw new Error(`CSVの列が不足しています: ${missing.join(', ')}\n  scripts/convert-nbim-xlsx.py の出力をそのまま渡してください。`);
  }
  const seen = new Set();
  return records.map((r, i) => {
    const lineNo = i + 2;
    if (!/^\d{4}-(12-31|06-30)$/.test(r.as_of_date)) {
      throw new Error(`${lineNo}行目: as_of_date が 12/31 か 6/30 ではありません: ${r.as_of_date}`);
    }
    const key = `${r.as_of_date}\t${r.company_name_en}`;
    if (seen.has(key)) throw new Error(`${lineNo}行目: 同じ基準日に同じ社名が2回あります: ${r.company_name_en}`);
    seen.add(key);
    const value = Number(r.market_value_nok);
    const own = Number(r.ownership_pct);
    if (!Number.isFinite(value) || !Number.isFinite(own)) {
      throw new Error(`${lineNo}行目: 数値でない値があります: ${r.market_value_nok} / ${r.ownership_pct}`);
    }
    return [r.as_of_date, r.period_type, r.company_name_en, value, r.sector || null, own,
      r.country || null, r.incorporation_country || null, r.src_file || path.basename(csvPath)];
  });
}

/** 手で決めた対応のCSV。銘柄コードは4桁で書いてよい(5桁にして持つ) */
function readMapCsv(mapPath) {
  if (!fs.existsSync(mapPath)) {
    console.log(`対応表CSVがありません(手で決めた対応なしで続けます): ${mapPath}`);
    return [];
  }
  const records = parse(fs.readFileSync(mapPath, 'utf8'), { columns: true, skip_empty_lines: true, trim: true });
  const seen = new Set();
  return records.map((r, i) => {
    const lineNo = i + 2;
    const method = (r.match_method || 'MANUAL').toUpperCase();
    if (!['MANUAL', 'NONE'].includes(method)) {
      throw new Error(`${path.basename(mapPath)} ${lineNo}行目: match_method は MANUAL か NONE です: ${r.match_method}`);
    }
    let code = (r.code || '').toUpperCase();
    if (method === 'MANUAL' && !/^[0-9A-Z]{4,5}$/.test(code)) {
      throw new Error(`${path.basename(mapPath)} ${lineNo}行目: 銘柄コードが不正です: "${r.code}"`);
    }
    if (method === 'NONE') code = '';
    if (code.length === 4) code += '0';
    if (seen.has(r.company_name_en)) {
      throw new Error(`${path.basename(mapPath)} ${lineNo}行目: 社名が重複しています: ${r.company_name_en}`);
    }
    seen.add(r.company_name_en);
    return { name: r.company_name_en, code: code || null, method, note: r.note || null };
  });
}

function summarize(rows) {
  const byDate = new Map();
  rows.forEach((r) => {
    const s = byDate.get(r[0]) || { period: r[1], n: 0, value: 0 };
    s.n += 1;
    s.value += r[3];
    byDate.set(r[0], s);
  });
  [...byDate.keys()].sort().forEach((d) => {
    const s = byDate.get(d);
    console.log(`  ${d} ${s.period}  ${String(s.n).padStart(5)}件  時価合計 ${(s.value / 1e9).toFixed(1)} 十億NOK`);
  });
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const rematch = args.includes('--rematch');
  const mapIdx = args.indexOf('--map');
  const mapPath = mapIdx >= 0 ? args[mapIdx + 1] : DEFAULT_MAP;
  const csvPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--map');

  if (!csvPath || !fs.existsSync(csvPath)) {
    console.error('使い方: node src/loadNbim.js <csvファイル> [--dry-run] [--rematch] [--map <csv>]');
    console.error('  CSVは scripts/convert-nbim-xlsx.py で作ります。');
    process.exit(1);
  }

  const rows = readHoldingCsv(csvPath);
  const mapRows = readMapCsv(mapPath);
  console.log(`CSVを読みました: ${rows.length}件 (${path.basename(csvPath)})`);
  summarize(rows);
  console.log(`手で決めた対応: ${mapRows.length}件 (${path.basename(mapPath)})`);

  if (dryRun) {
    console.log('--dry-run のためDBには書き込みません。');
    return;
  }

  await db.withConnection(async (connection) => {
    await db.truncateTable(connection, STG_TABLE);
    const n = await db.bulkInsert(connection, STG_TABLE, COLUMNS, rows, {
      valueExpressions: VALUE_EXPRESSIONS,
      bindDefs: BIND_DEFS,
    });
    console.log(`ステージングに投入: ${n}件`);

    if (rematch) {
      const r = await connection.execute(`DELETE FROM nbim_code_map WHERE match_method = 'AUTO'`);
      console.log(`--rematch: 自動照合の結果を消しました: ${r.rowsAffected}件`);
    }
    const manual = await mergeSql.mergeNbimCodeMapManual(connection, mapRows);
    console.log(`対応表に手で決めた対応を反映: ${manual}件`);
    const auto = await mergeSql.mergeNbimCodeMapAuto(connection);
    console.log(`対応表に自動照合の結果を追加: ${auto}件`);

    const { deleted, inserted } = await mergeSql.replaceNbimEquityHolding(connection);
    console.log(`NBIM_EQUITY_HOLDING: 消した ${deleted}件 / 入れた ${inserted}件`);

    const unresolved = await mergeSql.findNbimUnresolved(connection);
    await connection.commit();

    if (unresolved.length > 0) {
      const names = new Set(unresolved.map((u) => u[0]));
      console.log(`\n銘柄コードが決まらなかった名前: ${names.size}件(code_match = 'UNRESOLVED' で入っています)`);
      console.log('  決めたものを scripts/nbim_code_map_manual.csv に足して、もう一度実行してください。');
      console.log('  社名 | 最新の基準日 | 時価(百万NOK) | 候補コード 候補名(同点の候補が複数ある場合は全部)');
      let last = null;
      unresolved.slice(0, 300).forEach(([name, d, v, code, coName]) => {
        const head = name === last ? ''.padEnd(10) : `  ${name} | ${d} | ${Math.round(v / 1e6)}`;
        console.log(`${head} | ${code ? `${code.slice(0, 4)} ${coName || ''}` : '(候補なし)'}`);
        last = name;
      });
      if (unresolved.length > 300) console.log(`  ... 他 ${unresolved.length - 300}行`);
    }

    await db.truncateTable(connection, STG_TABLE);
    await connection.commit();
  });

  console.log('\n完了しました。');
  console.log("確認: SELECT as_of_date, code_match, COUNT(*) FROM nbim_equity_holding GROUP BY as_of_date, code_match ORDER BY 1, 2;");
}

if (require.main === module) {
  main()
    .then(() => db.closePool())
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error('取り込みに失敗しました:', err.message);
      if (err.stack) console.error(err.stack);
      await db.closePool().catch(() => {});
      process.exit(1);
    });
}

module.exports = { readHoldingCsv, readMapCsv };
