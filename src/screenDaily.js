'use strict';

/**
 * ふるい(スクリーニング条件)の日次判定
 *
 * src/screens/index.js に並んだふるいを順に流し、判定結果を SCREEN_DAILY に入れる。
 * いまのふるい: earn_growth2(直近2回連続増収増益)、lvs_rank_ab(大量保有ランクA・B)、ath20(上場来高値)、overhead15(+15%までの上に出来高が少ない)
 *
 * 前処理: ふるいの前に、打ち消しの文の印(LVS_TEXT_LABEL)を更新する(src/lvsTextLabel.js)。
 *   lvs_rank_ab のキーワードの判定がこの表を使うため。失敗しても、ふるいの判定は続ける。
 * 日次バッチ(scripts/run-daily.sh)で、取込(loadDaily.js)の後に動かす。
 *
 * 判定日は、指定が無ければ株価(EQUITY_PRICE_DAILY)の一番新しい日付。
 * 同じ判定日・同じふるいを流し直すと、その日の行を消して入れ直す。
 * 1つのふるいが失敗しても残りは流し、最後にまとめて異常終了させる。
 *
 * 実行:
 *   node src/screenDaily.js                               一番新しい株価の日付で全ふるい
 *   node src/screenDaily.js --date 2026-12-18             日付を指定
 *   node src/screenDaily.js --from 2026-10-01 --to 2026-12-18   期間内の株価のある日すべて(古い順)
 *   node src/screenDaily.js --screen earn_growth2         ふるいを1つに絞る
 */

const fs = require('fs');
const path = require('path');

const db = require('./db');
const screens = require('./screens');
const lvsTextLabel = require('./lvsTextLabel');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function logError(message) {
  console.error(`[${new Date().toISOString()}] ERROR: ${message}`);
}

function parseArgs(argv) {
  const args = { date: null, from: null, to: null, screen: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--date') args.date = argv[++i];
    else if (a === '--from') args.from = argv[++i];
    else if (a === '--to') args.to = argv[++i];
    else if (a === '--screen') args.screen = argv[++i];
    else throw new Error(`知らない引数です: ${a}`);
  }
  for (const k of ['date', 'from', 'to']) {
    if (args[k] && !DATE_RE.test(args[k])) throw new Error(`--${k} は YYYY-MM-DD で指定してください: ${args[k]}`);
  }
  if ((args.from && !args.to) || (!args.from && args.to)) throw new Error('--from と --to は一緒に指定してください');
  if (args.date && args.from) throw new Error('--date と --from/--to は一緒に指定できません');
  return args;
}

/** 判定SQLを読み、先頭の説明行(--)を落とす。buildSql を持つふるいはそれを使う */
function readScreenSql(screen) {
  if (typeof screen.buildSql === 'function') return screen.buildSql().trim().replace(/;\s*$/, '');
  const text = fs.readFileSync(path.join(__dirname, 'screens', screen.sqlFile), 'utf8');
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('--'))) i++;
  return lines.slice(i).join('\n').trim().replace(/;\s*$/, '');
}

/** 判定日の一覧を決める('YYYY-MM-DD' の配列、古い順) */
async function resolveDates(connection, args) {
  if (args.date) return [args.date];
  if (args.from) {
    const r = await connection.execute(
      `SELECT DISTINCT TO_CHAR(price_date, 'YYYY-MM-DD') FROM equity_price_daily
        WHERE price_date BETWEEN TO_DATE(:f, 'YYYY-MM-DD') AND TO_DATE(:t, 'YYYY-MM-DD')
        ORDER BY 1`,
      { f: args.from, t: args.to }
    );
    return r.rows.map((row) => row[0]);
  }
  const r = await connection.execute(`SELECT TO_CHAR(MAX(price_date), 'YYYY-MM-DD') FROM equity_price_daily`);
  return [r.rows[0][0]];
}

/** SCREEN_MASTER を src/screens/index.js に合わせる */
async function syncMaster(connection, list) {
  for (const s of list) {
    await connection.execute(
      `MERGE INTO screen_master m
       USING (SELECT :id AS screen_id FROM dual) x ON (m.screen_id = x.screen_id)
       WHEN MATCHED THEN UPDATE SET screen_name = :name, kind = :kind, val_label = :vl,
                                    description = :ds, updated_at = SYSTIMESTAMP
       WHEN NOT MATCHED THEN INSERT (screen_id, screen_name, kind, val_label, description)
                             VALUES (:id, :name, :kind, :vl, :ds)`,
      { id: s.id, name: s.name, kind: s.kind, vl: s.valLabel || null, ds: s.description || null }
    );
  }
  await connection.commit();
}

/** 1つのふるいを1つの判定日で流す。入れた行数と当てはまった数を返す */
async function runOne(connection, screen, sql, d) {
  await connection.execute(
    `DELETE FROM screen_daily WHERE screen_id = :sid AND calc_date = TO_DATE(:d, 'YYYY-MM-DD')`,
    { sid: screen.id, d }
  );
  const ins = await connection.execute(
    `INSERT INTO screen_daily (calc_date, screen_id, code, passed, val_num, val_text, since_date)
     SELECT TO_DATE(:d, 'YYYY-MM-DD'), :sid, s.code, s.passed, s.val_num, SUBSTR(s.val_text, 1, 400),
            CASE WHEN s.passed = 'Y' THEN
                 COALESCE(s.since_date,
                          CASE WHEN p.passed = 'Y' THEN p.since_date END,
                          TO_DATE(:d, 'YYYY-MM-DD')) END
     FROM (${sql}) s
     LEFT JOIN screen_daily p
       ON p.screen_id = :sid AND p.code = s.code
      AND p.calc_date = (SELECT MAX(x.calc_date) FROM screen_daily x
                          WHERE x.screen_id = :sid AND x.calc_date < TO_DATE(:d, 'YYYY-MM-DD'))`,
    { sid: screen.id, d }
  );
  const cnt = await connection.execute(
    `SELECT COUNT(CASE WHEN passed = 'Y' THEN 1 END) FROM screen_daily
      WHERE screen_id = :sid AND calc_date = TO_DATE(:d, 'YYYY-MM-DD')`,
    { sid: screen.id, d }
  );
  await connection.commit();
  return { rows: ins.rowsAffected, passed: cnt.rows[0][0] };
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const list = args.screen ? screens.filter((s) => s.id === args.screen) : screens;
  if (list.length === 0) throw new Error(`ふるいが見つかりません: ${args.screen}`);

  const failures = [];
  await db.withConnection(async (connection) => {
    try {
      const r = await lvsTextLabel.refresh(connection);
      log(`前処理 打ち消しの文の印: 新しい文 ${r.added}件(うち肯定以外 ${r.addedNotPos}件)`);
    } catch (err) {
      await connection.rollback().catch(() => {});
      logError(`前処理 打ち消しの文の印: ${err.message}`);
      failures.push({ id: 'lvs_text_label', message: err.message });
    }
    await syncMaster(connection, screens);
    const dates = await resolveDates(connection, args);
    if (dates.length === 0 || !dates[0]) {
      log('判定日がありません(株価が空か、期間内に株価のある日がありません)');
      return;
    }
    log(`ふるいの判定を始めます(判定日 ${dates[0]}${dates.length > 1 ? ` 〜 ${dates[dates.length - 1]}、${dates.length}日` : ''})`);
    for (const screen of list) {
      let sql;
      try {
        sql = readScreenSql(screen);
      } catch (err) {
        logError(`${screen.id}: 判定SQLを読めません: ${err.message}`);
        failures.push({ id: screen.id, message: err.message });
        continue;
      }
      for (const d of dates) {
        const started = Date.now();
        try {
          const r = await runOne(connection, screen, sql, d);
          log(`${screen.id} ${d}: ${r.rows.toLocaleString()}銘柄を判定、当てはまる ${r.passed.toLocaleString()}銘柄 (${Math.round((Date.now() - started) / 1000)}秒)`);
        } catch (err) {
          await connection.rollback().catch(() => {});
          logError(`${screen.id} ${d}: ${err.message}`);
          failures.push({ id: screen.id, message: `${d}: ${err.message}` });
          break; // 同じふるいの残りの日は流さない(引き継ぎの since_date がずれるため)
        }
      }
    }
  });

  if (failures.length > 0) {
    throw new Error(`${failures.length}件のふるいが失敗しました:\n` + failures.map((f) => `  - ${f.id}: ${f.message}`).join('\n'));
  }
}

if (require.main === module) {
  main()
    .then(async () => {
      await db.closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      logError(`ふるいの判定が異常終了しました: ${err.message}`);
      await db.closePool().catch(() => {});
      process.exit(1);
    });
}

module.exports = { main, parseArgs, readScreenSql };
