--------------------------------------------------------------------------------
-- 判断(JNL_DECISION)を、銘柄への書き込みとして気軽に書けるようにする
-- 実行ユーザー: GD_JQUANTS(列もオブジェクトも増えないので、CLAUDE_RO への GRANT は不要)
-- SQL Developer なら「スクリプトの実行(F5)」。トリガーは / で区切ってある
--
-- 【なぜ】(2026-12-24)
--   判断を、売買があったときだけの記録から、その銘柄について考えたことの書き込みに変えるため。
--   個別チャート(/stockchart)の右の欄から、文章だけで書けるようにする。
--
-- 【変えること】
--   1. 行動(ACTION)と理由の分類(REASON_CAT)を必須から外す。NULL = 行動を伴わない書き込み
--   2. 書いた当日(日本時間)だけ、行を直せるようにする。翌日からは今までどおり直せない(訂正は新しい行)。
--      削除は当日もできない
--
-- 【既存の行】
--   影響なし。値は変わらない。書いた当日を過ぎているので、直すこともできない。
--------------------------------------------------------------------------------
ALTER TABLE jnl_decision MODIFY (action NULL, reason_cat NULL);

COMMENT ON TABLE jnl_decision IS '判断の記録(銘柄への書き込み)。書いた当日(日本時間)だけ直せる。翌日からはトリガーでUPDATEを拒否する。DELETEは常に拒否。見送り(PASS)も書く';
COMMENT ON COLUMN jnl_decision.action IS 'BUY=新規買い、ADD=買い増し、TRIM=一部売り、SELL=全部売り、PASS=見送り(買わなかった)、HOLD=売らずに持つと決めた、NULL=行動を伴わない書き込み(2026-12-24)';
COMMENT ON COLUMN jnl_decision.reason_cat IS '理由の分類。SHALLOW=深堀り不足(2026-11-15 追加)。NULL=選んでいない(2026-12-24)';

-- CREATED_AT は DB の時刻(UTC)なので、9時間足して日本時間の日付にする
CREATE OR REPLACE TRIGGER jnl_decision_append_only
BEFORE UPDATE OR DELETE ON jnl_decision
FOR EACH ROW
BEGIN
    IF DELETING THEN
        RAISE_APPLICATION_ERROR(-20001, 'JNL_DECISION の行は削除できません');
    END IF;
    IF TRUNC(CAST(:OLD.created_at AS DATE) + 9/24) <> TRUNC(CAST(SYS_EXTRACT_UTC(SYSTIMESTAMP) AS DATE) + 9/24) THEN
        RAISE_APPLICATION_ERROR(-20001,
            'JNL_DECISION を直せるのは書いた当日だけです。訂正は新しい行を入れて SUPERSEDES_ID で元の行を指してください');
    END IF;
    IF :NEW.decision_id <> :OLD.decision_id OR :NEW.created_at <> :OLD.created_at THEN
        RAISE_APPLICATION_ERROR(-20001, 'JNL_DECISION の DECISION_ID と CREATED_AT は変えられません');
    END IF;
END;
/
