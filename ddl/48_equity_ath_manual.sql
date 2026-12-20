--------------------------------------------------------------------------------
-- 手で記録する上場来高値(ふるい ath20 が使う)
-- 実行ユーザー: 1〜2節は GD_JQUANTS、3節は CLAUDE_RO
--
-- 【何のための表か】
--   手元の株価は 2016-08-01 からなので、それより前から上場している銘柄は、
--   手元の最高値が本当の上場来高値かどうか分からない(J-Quants Standard は10年前まで。2026-12-20)。
--   ふるい ath20 に当てはまった銘柄のうち、それより前から上場している銘柄だけ、
--   株探などで上場来高値を見て、ここに記録する。記録は1銘柄1回でよい。
--   株探の上場来高値は取引時間中の高値で出ている(2026-12-20、綜研化学で確認)ので、その値をそのまま入れる。
--
--   ath20 は、手元の高値(取引時間中)の最大が記録した値(分割調整後)以上なら、
--   上場来高値は手元の期間(2016-08-01以降)の中でついたとみなす(2026-12-20 PELO)。
--   記録した値のほうが高ければ、上場来高値は2016年8月より前についている。
--
-- 【値の基準】
--   ATH_PRICE は BASIS_DATE の株数の基準の値(株探などは見た時点の分割を反映した値を出している)。
--   BASIS_DATE より後に分割があれば、ath20 が EQUITY_PRICE_DAILY.ADJ_FACTOR で換算する。
--   記録は scripts/record-ath.js を使う(BASIS_DATE には手元の株価の一番新しい日付が入る)。
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 1. 表(GD_JQUANTS)
--------------------------------------------------------------------------------
CREATE TABLE equity_ath_manual (
    code         VARCHAR2(10)  NOT NULL,
    ath_price    NUMBER(14,2)  NOT NULL,
    basis_date   DATE          NOT NULL,
    ath_date     DATE,
    source       VARCHAR2(50 CHAR),
    note         VARCHAR2(400 CHAR),
    recorded_at  TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT equity_ath_manual_pk PRIMARY KEY (code),
    CONSTRAINT equity_ath_manual_price_ck CHECK (ath_price > 0)
);

COMMENT ON TABLE equity_ath_manual IS '手で記録した上場来高値(株探などの値。取引時間中の高値)。手元の株価(2016-08-01から)より前から上場している銘柄の分。ふるい ath20 が使う';
COMMENT ON COLUMN equity_ath_manual.code IS '5桁コード(J-Quants と同じ)';
COMMENT ON COLUMN equity_ath_manual.ath_price IS '上場来高値(取引時間中の高値)。BASIS_DATE の株数の基準の値';
COMMENT ON COLUMN equity_ath_manual.basis_date IS 'ATH_PRICE の株数の基準日。これより後の分割は ADJ_FACTOR で換算する';
COMMENT ON COLUMN equity_ath_manual.ath_date IS '上場来高値をつけた日(分かれば。判定には使わない)';
COMMENT ON COLUMN equity_ath_manual.source IS 'どこで見たか(株探など)';
COMMENT ON COLUMN equity_ath_manual.note IS 'メモ';
COMMENT ON COLUMN equity_ath_manual.recorded_at IS '記録した日時(SYSTIMESTAMP、協定世界時)';

--------------------------------------------------------------------------------
-- 2. CLAUDE_RO への権限(GD_JQUANTS)
--------------------------------------------------------------------------------
GRANT SELECT ON equity_ath_manual TO claude_ro;

--------------------------------------------------------------------------------
-- 3. シノニム(CLAUDE_RO で接続し直して実行。先に SELECT USER FROM dual;)
--------------------------------------------------------------------------------
-- SELECT USER FROM dual;
CREATE OR REPLACE SYNONYM equity_ath_manual FOR gd_jquants.equity_ath_manual;
