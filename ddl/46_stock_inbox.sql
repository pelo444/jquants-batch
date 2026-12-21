--------------------------------------------------------------------------------
-- 銘柄の受け皿(銘柄グループ画面 /groups の「受け皿」)
-- 実行ユーザー: 1〜2節は GD_JQUANTS、3節は CLAUDE_RO
--
-- 【何のための表か】
--   騰落率一覧・参考情報・シグナルの表で気になった銘柄を「＋」で放り込んでおく場所。
--   あとで銘柄グループ画面で見直し、グループ(ラベル)へ組み入れるか、要らなければ外す。
--   グループに組み入れた銘柄は受け皿から消える。
--   並びは入れた順(ADDED_AT、同じ時刻なら INBOX_ID)。
--   同じ銘柄は1回だけ。2回目に入れても何もしない(最初に入れた日時と出所のまま)。
--
-- 【行の消し方】
--   外した・グループへ組み入れた銘柄は行ごと消す(作業用なので履歴は残さない)。
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 1. 表(GD_JQUANTS)
--------------------------------------------------------------------------------
CREATE TABLE jnl_stock_inbox (
    inbox_id    NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code        VARCHAR2(10)  NOT NULL,
    source      VARCHAR2(20)  NOT NULL,
    added_at    TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT jnl_stock_inbox_code_uk UNIQUE (code)
);

COMMENT ON TABLE jnl_stock_inbox IS '銘柄の受け皿(/groups)。各画面の＋で入れる。並びは ADDED_AT・INBOX_ID の昇順。外した・グループへ入れたら行ごと消す';
COMMENT ON COLUMN jnl_stock_inbox.code IS '5桁コード(J-Quants と同じ)';
COMMENT ON COLUMN jnl_stock_inbox.source IS '入れた画面(performance=騰落率一覧 / reference=参考情報 / demand=シグナル)';
COMMENT ON COLUMN jnl_stock_inbox.added_at IS '入れた日時(SYSTIMESTAMP、協定世界時)';

--------------------------------------------------------------------------------
-- 2. CLAUDE_RO への権限(GD_JQUANTS)
--------------------------------------------------------------------------------
GRANT SELECT ON jnl_stock_inbox TO claude_ro;

--------------------------------------------------------------------------------
-- 3. シノニム(CLAUDE_RO で接続し直して実行。先に SELECT USER FROM dual;)
--------------------------------------------------------------------------------
-- SELECT USER FROM dual;
CREATE OR REPLACE SYNONYM jnl_stock_inbox FOR gd_jquants.jnl_stock_inbox;
