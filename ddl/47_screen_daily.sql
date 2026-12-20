--------------------------------------------------------------------------------
-- ふるい(スクリーニング条件)の判定結果を毎日ためる表
-- 実行ユーザー: 1〜3節は GD_JQUANTS、4節は CLAUDE_RO
--
-- 【何のための表か】
--   週一のスクリーニングは、いくつかのふるいを重ねて絞る形にする(2026-12-20 PELO)。
--   ふるいごとに専用の画面を作るのではなく、どのふるいも同じ形でこの表に判定を入れておき、
--   掛け合わせる側(SQL、あとで画面)が使うふるいを選んで重ねる。
--
--   SCREEN_DAILY  1行 = 判定日 × ふるい × 銘柄。当てはまらない銘柄の行も入れる
--   SCREEN_MASTER ふるいの一覧。src/screens/index.js が正本で、src/screenDaily.js が毎回書き直す
--   v_screen_latest ふるいごとの一番新しい判定日の行に、会社名・業種・市場を付けたもの
--
-- 【書き込み】
--   src/screenDaily.js(日次バッチ scripts/run-daily.sh の取込の後)。
--   同じ判定日・同じふるいを流し直すと、その日の行を消して入れ直す。
--   判定日は株価(EQUITY_PRICE_DAILY)の一番新しい日付。
--
-- 【since_date(いつから当てはまっているか)】
--   ふるいのSQLが出せるときはその値(例: 増収増益が2回続いた決算の開示日)。
--   出さないふるいは、前の判定日にも当てはまっていればその since_date を引き継ぎ、
--   そうでなければ判定日を入れる。当てはまらない行は NULL。
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 1. 表(GD_JQUANTS)
--------------------------------------------------------------------------------
CREATE TABLE screen_master (
    screen_id    VARCHAR2(40)  NOT NULL,
    screen_name  VARCHAR2(100 CHAR) NOT NULL,
    kind         VARCHAR2(10)  NOT NULL,
    val_label    VARCHAR2(100 CHAR),
    description  VARCHAR2(1000 CHAR),
    updated_at   TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT screen_master_pk PRIMARY KEY (screen_id),
    CONSTRAINT screen_master_kind_ck CHECK (kind IN ('KEEP', 'DROP'))
);

COMMENT ON TABLE screen_master IS 'ふるい(スクリーニング条件)の一覧。正本は src/screens/index.js';
COMMENT ON COLUMN screen_master.screen_id IS 'ふるいの名前(英小文字とアンダースコア)';
COMMENT ON COLUMN screen_master.screen_name IS '日本語の名前';
COMMENT ON COLUMN screen_master.kind IS 'KEEP=当てはまる銘柄を残す / DROP=当てはまる銘柄を外す';
COMMENT ON COLUMN screen_master.val_label IS 'SCREEN_DAILY.VAL_NUM が何の数か';
COMMENT ON COLUMN screen_master.description IS '判定の決め方';

CREATE TABLE screen_daily (
    calc_date   DATE          NOT NULL,
    screen_id   VARCHAR2(40)  NOT NULL,
    code        VARCHAR2(10)  NOT NULL,
    passed      CHAR(1)       NOT NULL,
    val_num     NUMBER,
    val_text    VARCHAR2(400 CHAR),
    since_date  DATE,
    created_at  TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT screen_daily_pk PRIMARY KEY (screen_id, calc_date, code),
    CONSTRAINT screen_daily_passed_ck CHECK (passed IN ('Y', 'N'))
);

CREATE INDEX screen_daily_code_ix ON screen_daily (code, calc_date);

COMMENT ON TABLE screen_daily IS 'ふるいの判定結果(判定日 × ふるい × 銘柄)。src/screenDaily.js が毎日入れる';
COMMENT ON COLUMN screen_daily.calc_date IS '判定日(株価の一番新しい日付)';
COMMENT ON COLUMN screen_daily.screen_id IS 'ふるいの名前(SCREEN_MASTER)';
COMMENT ON COLUMN screen_daily.code IS '5桁コード(J-Quants と同じ)';
COMMENT ON COLUMN screen_daily.passed IS 'Y=当てはまる / N=当てはまらない';
COMMENT ON COLUMN screen_daily.val_num IS '判断に使う数(何の数かは SCREEN_MASTER.VAL_LABEL)';
COMMENT ON COLUMN screen_daily.val_text IS '判断に使う中身を文で';
COMMENT ON COLUMN screen_daily.since_date IS 'いつから当てはまっているか(当てはまらない行は NULL)';

--------------------------------------------------------------------------------
-- 2. ビュー(GD_JQUANTS)
--------------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_screen_latest AS
SELECT d.calc_date, d.screen_id, s.screen_name, s.kind,
       d.code, m.co_name, m.sector33_name, m.market_name,
       d.passed, d.val_num, s.val_label, d.val_text, d.since_date
FROM screen_daily d
JOIN screen_master s ON s.screen_id = d.screen_id
LEFT JOIN equity_master m ON m.code = d.code
WHERE d.calc_date = (SELECT MAX(x.calc_date) FROM screen_daily x WHERE x.screen_id = d.screen_id);

COMMENT ON TABLE v_screen_latest IS 'ふるいごとの一番新しい判定日の判定結果(会社名・業種・市場つき)';

--------------------------------------------------------------------------------
-- 3. CLAUDE_RO への権限(GD_JQUANTS)
--------------------------------------------------------------------------------
GRANT SELECT ON screen_master TO claude_ro;
GRANT SELECT ON screen_daily TO claude_ro;
GRANT SELECT ON v_screen_latest TO claude_ro;

--------------------------------------------------------------------------------
-- 4. シノニム(CLAUDE_RO で接続し直して実行。先に SELECT USER FROM dual;)
--------------------------------------------------------------------------------
-- SELECT USER FROM dual;
CREATE OR REPLACE SYNONYM screen_master FOR gd_jquants.screen_master;
CREATE OR REPLACE SYNONYM screen_daily FOR gd_jquants.screen_daily;
CREATE OR REPLACE SYNONYM v_screen_latest FOR gd_jquants.v_screen_latest;
