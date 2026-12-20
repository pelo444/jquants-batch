--------------------------------------------------------------------------------
-- LVS_TEXT_LABEL の自動の印付け(ddl/45)
-- 実行ユーザー: GD_JQUANTS。何度流してもよい(最後に COMMIT)。
-- 日次バッチでは src/lvsTextLabel.js がこのファイルの MERGE 文を読み込んで毎日流す(2026-12-20)。
-- MERGE 文の形(「MERGE INTO lvs_text_label」で始まり「;」で終わる)を変えるときは src/lvsTextLabel.js も見ること。
--
-- やること:
--   保有目的・重要提案行為等のうち「重要提案」か「経営」を含む文を、文の種類ごとに集め、
--     ・表に無い文 … 追加して、正規表現で付けた印を AUTO_LABEL と LABEL の両方に入れる
--     ・表にある文 … AUTO_LABEL を付け直す。LABELED_BY='AUTO' の行だけ LABEL も付け直す
--                    (読んで確定した MANUAL の行の LABEL は触らない)
--
-- 正規表現(2026-12-06 決定):
--   打ち消し … 「重要提案」か「経営」の後ろ40文字以内(句点をまたがない)に
--               ない/なく/ありません/ございません/なし/無し/しません/致しません/おりません
--   両方     … 打ち消しに当たり、かつ文のどこかに 可能性/場合があ/ことがあ/ことも/検討
--   肯定     … それ以外
--   「予断なく」は打ち消しではないので、判定の前に取り除く(2026-12-06。アクティビストの書簡の
--   「経営戦略オプションを予断なく検証することを提案し」が約50通り打ち消しの候補に入っていた)。
--   範囲の40文字は目安(根拠のある値ではない)。範囲を広げると関係のない打ち消し
--   (例: アクティビストの「株価に反映されていないと考えており」)まで拾う。
--------------------------------------------------------------------------------
MERGE INTO lvs_text_label t
USING (
    WITH src AS (
        SELECT 'HLDG_PURP' AS col_name, DBMS_LOB.SUBSTR(hldg_purp, 32767, 1) AS txt
        FROM   large_volume_shareholder_holder
        WHERE  hldg_purp LIKE '%重要提案%' OR hldg_purp LIKE '%経営%'
        UNION ALL
        SELECT 'IMP_PROP', DBMS_LOB.SUBSTR(imp_prop, 32767, 1)
        FROM   large_volume_shareholder_holder
        WHERE  imp_prop LIKE '%重要提案%' OR imp_prop LIKE '%経営%'
    ), g AS (
        SELECT col_name, STANDARD_HASH(txt, 'SHA256') AS text_key, MIN(txt) AS txt
        FROM   src
        GROUP  BY col_name, STANDARD_HASH(txt, 'SHA256')
    )
    SELECT col_name, text_key, txt,
           CASE
             WHEN REGEXP_LIKE(REPLACE(txt, '予断なく', ''), '(重要提案|経営)[^。]{0,40}(ない|なく|ありません|ございません|なし|無し|しません|致しません|おりません)')
               THEN CASE WHEN REGEXP_LIKE(txt, '可能性|場合があ|ことがあ|ことも|検討') THEN 'BOTH' ELSE 'NEG' END
             ELSE 'POS'
           END AS auto_label
    FROM g
) s
ON (t.col_name = s.col_name AND t.text_key = s.text_key)
WHEN MATCHED THEN UPDATE SET
    t.auto_label = s.auto_label,
    t.label      = CASE WHEN t.labeled_by = 'AUTO' THEN s.auto_label ELSE t.label END,
    t.updated_at = SYSTIMESTAMP
WHEN NOT MATCHED THEN INSERT (col_name, text_key, text_body, auto_label, label, labeled_by)
    VALUES (s.col_name, s.text_key, s.txt, s.auto_label, s.auto_label, 'AUTO');

COMMIT;

-- 確認:
-- SELECT col_name, label, labeled_by, COUNT(*) FROM lvs_text_label
-- GROUP BY col_name, label, labeled_by ORDER BY 1, 2, 3;
