'use strict';

/**
 * 打ち消しの文の印(LVS_TEXT_LABEL、ddl/45)の更新
 *
 * queries/sql/lvs_text_label_refresh.sql の MERGE をそのまま読み込んで流す(SQLを2か所に書かないため)。
 *   ・表に無い文(新しく取り込んだ大量保有報告書の文)を入れて、自動の印を付ける
 *   ・表にある文の自動の印を付け直す。読んで確定した行(MANUAL)の採用する印は書き換えない
 *
 * 日次バッチでは src/screenDaily.js が、ふるいの判定の前に呼ぶ(2026-12-20。それまでは手で流していた)。
 * 単独でも流せる: node src/lvsTextLabel.js
 */

const fs = require('fs');
const path = require('path');

const db = require('./db');

const SQL_FILE = path.join(__dirname, '..', 'queries', 'sql', 'lvs_text_label_refresh.sql');

/** ファイルから MERGE 文だけを取り出す(先頭の説明行と、後ろの COMMIT・確認用のコメントは使わない) */
function readMergeSql() {
  const text = fs.readFileSync(SQL_FILE, 'utf8');
  const start = text.search(/^MERGE INTO lvs_text_label\b/m);
  if (start < 0) throw new Error(`${SQL_FILE} に MERGE INTO lvs_text_label が見つかりません`);
  const end = text.indexOf(';', start);
  if (end < 0) throw new Error(`${SQL_FILE} の MERGE 文の終わり(;)が見つかりません`);
  return text.slice(start, end).trim();
}

/**
 * 印を更新して、新しく入った文の数を返す
 * @param {import('oracledb').Connection} connection
 * @returns {Promise<{merged: number, added: number, addedNotPos: number}>}
 */
async function refresh(connection) {
  const before = await connection.execute(`SELECT COUNT(*) FROM lvs_text_label`);
  const r = await connection.execute(readMergeSql());
  await connection.commit();
  const after = await connection.execute(`SELECT COUNT(*) FROM lvs_text_label`);
  const added = after.rows[0][0] - before.rows[0][0];
  // 新しく入った文は FIRST_SEEN_AT が一番新しい added 件
  const notPos = added > 0
    ? (await connection.execute(
        `SELECT COUNT(CASE WHEN label <> 'POS' THEN 1 END) FROM (
           SELECT label FROM lvs_text_label ORDER BY first_seen_at DESC FETCH FIRST :n ROWS ONLY)`,
        { n: added }
      )).rows[0][0]
    : 0;
  return {
    merged: r.rowsAffected,
    added,
    addedNotPos: notPos,
  };
}

if (require.main === module) {
  db.withConnection(refresh)
    .then(async (r) => {
      console.log(`打ち消しの文の印: 新しい文 ${r.added}件(うち肯定以外 ${r.addedNotPos}件)、付け直し ${r.merged}件`);
      await db.closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error(`打ち消しの文の印の更新が失敗しました: ${err.message}`);
      await db.closePool().catch(() => {});
      process.exit(1);
    });
}

module.exports = { refresh, readMergeSql };
