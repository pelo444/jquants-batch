'use strict';

/**
 * 上場来高値を手で記録する(EQUITY_ATH_MANUAL、ddl/48)
 * 株探などに出ている上場来高値(取引時間中の高値)をそのまま入れる。
 *
 * ふるい ath20 で「2016-08より前は未確認」と出た銘柄を、株探などで確かめて記録する。
 * 同じ銘柄をもう一度記録すると上書きする。
 * BASIS_DATE(値の株数の基準日)には、手元の株価の一番新しい日付を入れる
 * (株探などは見た時点の分割を反映した値を出しているため)。
 *
 * 使い方:
 *   node scripts/record-ath.js <コード> <上場来高値> [--date YYYY-MM-DD] [--source 株探] [--note メモ]
 *   例: node scripts/record-ath.js 7203 3891 --date 2024-03-26 --source 株探
 *   コードは4桁でも5桁でもよい(4桁なら末尾に0を付ける)。--date は高値をつけた日(分かれば)。
 */

const db = require('../src/db');

function parseArgs(argv) {
  const pos = [];
  const opt = { date: null, source: '株探', note: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') opt.date = argv[++i];
    else if (a === '--source') opt.source = argv[++i];
    else if (a === '--note') opt.note = argv[++i];
    else pos.push(a);
  }
  if (pos.length !== 2) throw new Error('使い方: node scripts/record-ath.js <コード> <上場来高値> [--date YYYY-MM-DD] [--source 株探] [--note メモ]');
  let code = pos[0].trim().toUpperCase();
  if (/^[0-9A-Z]{4}$/.test(code)) code += '0';
  if (!/^[0-9A-Z]{5}$/.test(code)) throw new Error(`コードの形が違います: ${pos[0]}`);
  const price = Number(String(pos[1]).replace(/,/g, ''));
  if (!(price > 0)) throw new Error(`上場来高値は0より大きい数で指定してください: ${pos[1]}`);
  if (opt.date && !/^\d{4}-\d{2}-\d{2}$/.test(opt.date)) throw new Error(`--date は YYYY-MM-DD で指定してください: ${opt.date}`);
  return { code, price, ...opt };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  await db.withConnection(async (connection) => {
    const m = await connection.execute(`SELECT co_name FROM equity_master WHERE code = :c`, { c: a.code });
    if (m.rows.length === 0) throw new Error(`銘柄マスタにありません: ${a.code}`);
    const r = await connection.execute(
      `MERGE INTO equity_ath_manual t
       USING (SELECT :code AS code,
                     (SELECT MAX(price_date) FROM equity_price_daily) AS basis_date
              FROM dual) s
       ON (t.code = s.code)
       WHEN MATCHED THEN UPDATE SET ath_price = :price, basis_date = s.basis_date,
            ath_date = TO_DATE(:dt, 'YYYY-MM-DD'), source = :src, note = :note, recorded_at = SYSTIMESTAMP
       WHEN NOT MATCHED THEN INSERT (code, ath_price, basis_date, ath_date, source, note)
            VALUES (s.code, :price, s.basis_date, TO_DATE(:dt, 'YYYY-MM-DD'), :src, :note)`,
      { code: a.code, price: a.price, dt: a.date, src: a.source, note: a.note }
    );
    await connection.commit();
    const b = await connection.execute(
      `SELECT TO_CHAR(basis_date, 'YYYY-MM-DD') FROM equity_ath_manual WHERE code = :c`,
      { c: a.code }
    );
    console.log(`記録しました: ${a.code} ${m.rows[0][0]} 上場来高値 ${a.price.toLocaleString()}(株数の基準日 ${b.rows[0][0]}、${r.rowsAffected}件)`);
    console.log('ふるいの判定に反映するには: node src/screenDaily.js --screen ath20');
  });
}

if (require.main === module) {
  main()
    .then(async () => {
      await db.closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error(`記録できませんでした: ${err.message}`);
      await db.closePool().catch(() => {});
      process.exit(1);
    });
}

module.exports = { parseArgs };
