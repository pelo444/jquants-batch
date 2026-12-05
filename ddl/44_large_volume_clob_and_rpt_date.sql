--------------------------------------------------------------------------------
-- 大量保有報告書: 自由記述欄をCLOBに変更 / 報告義務発生日・訂正元書類番号を追加
-- 実行ユーザー: GD_JQUANTS
--
-- 【なぜ】(2026-12-05)
--   1. 自由記述欄(保有目的・重要提案行為等・担保契約等・その他金額の内訳・変更事由)は
--      VARCHAR2(1000 CHAR) で、超えた分は取込時に切り詰めていた。
--      J-Quantsの仕様書にもEDINETの様式にも最大文字数の定めは無く、
--      1000文字で切れていた保有目的の多くがアクティビスト(オアシス、3D、ダルトン、
--      牧寛之など)の書類だった。上限を決める根拠が無いのでCLOBにして切り詰めをやめる。
--      (それ以外に切り詰めの多くを占めていたHTMLの書式(CSS)の混入は、J-Quants側で
--       2026-09-11〜14ごろに直っている。取り直せば消える)
--   2. 同じ時期にJ-Quantsの仕様に RptOblgDate(報告義務発生日)と
--      ParDocId(訂正元の書類管理番号)が追加され、訂正報告書(書類種別360、
--      大量保有書類種別コード6)の配信も始まった。
--      2026-05-01の制度改正をまたぐ報告は報告義務発生日で区分する、と仕様書にある。
--
-- 【VARCHAR2 → CLOB を MODIFY で済ませない理由】
--   ORA-22858(invalid alteration of datatype)になるため。
--   列ごとに「CLOBの列を足す → 古い列を消す → 名前を戻す」で替える。
--   テーブルを作り直さないのは、CLAUDE_RO への GRANT とシノニムを残すため。
--   中身は移さない(このあと全期間を取り直すため)。
--
-- 【適用手順】
--   1. このファイルを流す(古い列を消すので、5列の中身は取り直すまで空になる)
--   2. src/edinetMapper.js の変更を取込を動かす環境(Mac・OCI VM)に反映する
--   3. 取込済みの記録を全期間消して取り直す(末尾の「取り直し」参照)
--------------------------------------------------------------------------------


--------------------------------------------------------------------------------
-- 1. LARGE_VOLUME_SHAREHOLDER.CHG_RSN を CLOB に
--------------------------------------------------------------------------------
ALTER TABLE large_volume_shareholder ADD (chg_rsn_new CLOB);
ALTER TABLE large_volume_shareholder DROP COLUMN chg_rsn;
ALTER TABLE large_volume_shareholder RENAME COLUMN chg_rsn_new TO chg_rsn;

COMMENT ON COLUMN large_volume_shareholder.chg_rsn IS '報告義務発生日における変更事由(変更報告書のみ)(ChgRsn)。CLOB、切り詰めなし';


--------------------------------------------------------------------------------
-- 2. LARGE_VOLUME_SHAREHOLDER に報告義務発生日・訂正元書類番号を追加
--------------------------------------------------------------------------------
ALTER TABLE large_volume_shareholder ADD (
    rpt_oblg_date  DATE,
    par_doc_id     VARCHAR2(20 CHAR)
);

COMMENT ON COLUMN large_volume_shareholder.rpt_oblg_date IS '報告義務発生日(RptOblgDate)。2026-05-01の制度改正の新旧は提出日ではなくこの日で区分する';
COMMENT ON COLUMN large_volume_shareholder.par_doc_id    IS '訂正元書類の書類管理番号(ParDocId)。訂正報告書(大量保有書類種別コード6)のみ';
COMMENT ON COLUMN large_volume_shareholder.doc_type_code IS '書類種別コード(350=大量保有報告書関連/360=訂正大量保有報告書関連)(DocTypeCode)';
COMMENT ON COLUMN large_volume_shareholder.large_hldg_type_code IS '大量保有書類種別コード 1=大量保有報告書/2=変更報告書/3=変更報告書(短期大量譲渡)/4=大量保有報告書(特例対象株券等)/5=変更報告書(特例対象株券等)/6=訂正報告書/0=不明(LargeHldgTypeCode)';


--------------------------------------------------------------------------------
-- 3. LARGE_VOLUME_SHAREHOLDER_HOLDER の自由記述4列を CLOB に
--------------------------------------------------------------------------------
ALTER TABLE large_volume_shareholder_holder ADD (hldg_purp_new CLOB);
ALTER TABLE large_volume_shareholder_holder DROP COLUMN hldg_purp;
ALTER TABLE large_volume_shareholder_holder RENAME COLUMN hldg_purp_new TO hldg_purp;

ALTER TABLE large_volume_shareholder_holder ADD (imp_prop_new CLOB);
ALTER TABLE large_volume_shareholder_holder DROP COLUMN imp_prop;
ALTER TABLE large_volume_shareholder_holder RENAME COLUMN imp_prop_new TO imp_prop;

ALTER TABLE large_volume_shareholder_holder ADD (col_agr_new CLOB);
ALTER TABLE large_volume_shareholder_holder DROP COLUMN col_agr;
ALTER TABLE large_volume_shareholder_holder RENAME COLUMN col_agr_new TO col_agr;

ALTER TABLE large_volume_shareholder_holder ADD (other_brk_new CLOB);
ALTER TABLE large_volume_shareholder_holder DROP COLUMN other_brk;
ALTER TABLE large_volume_shareholder_holder RENAME COLUMN other_brk_new TO other_brk;

COMMENT ON COLUMN large_volume_shareholder_holder.hldg_purp IS '保有目的(HldgPurp)。CLOB、切り詰めなし';
COMMENT ON COLUMN large_volume_shareholder_holder.imp_prop  IS '重要提案行為等(ImpProp)。CLOB、切り詰めなし';
COMMENT ON COLUMN large_volume_shareholder_holder.col_agr   IS '担保契約等重要な契約(ColAgr)。CLOB、切り詰めなし';
COMMENT ON COLUMN large_volume_shareholder_holder.other_brk IS 'その他金額計の内訳(OtherBrk)。CLOB、切り詰めなし';


--------------------------------------------------------------------------------
-- 4. ビューの作り直し(列を消したので無効になっている。新しい2列も入れる)
--    CREATE OR REPLACE なので CLAUDE_RO への GRANT は残る
--------------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_large_volume_shareholder_detail AS
SELECT
    d.doc_id,
    d.code,
    d.edinet_code,
    d.isr_name,
    d.sub_date,
    d.rpt_oblg_date,
    d.doc_type_code,
    d.large_hldg_type_code,
    d.par_doc_id,
    d.doc_title,
    d.chg_rsn,
    d.total_shs_held,
    d.total_shs_ratio,
    d.total_shs_ratio_last,
    d.total_out_stks,
    h.hldr_seq,
    h.hldr_name,
    h.hldr_name_en,
    h.hldr_edinet_code,
    h.hldr_code,
    h.large_hldr_type_code,
    h.large_hldr_type_raw,
    h.hldg_purp,
    h.imp_prop,
    h.shs_held,
    h.shs_ratio,
    h.shs_ratio_last
FROM large_volume_shareholder d
JOIN large_volume_shareholder_holder h ON h.doc_id = d.doc_id;

COMMENT ON TABLE v_large_volume_shareholder_detail IS '大量保有報告書を書類×保有者単位で1行に展開したビュー(AcqDisp/BrwList/CredListは含まない)';


--------------------------------------------------------------------------------
-- 確認用
--------------------------------------------------------------------------------
-- SELECT table_name, column_name, data_type, char_length
-- FROM   user_tab_columns
-- WHERE  table_name IN ('LARGE_VOLUME_SHAREHOLDER', 'LARGE_VOLUME_SHAREHOLDER_HOLDER')
-- AND    column_name IN ('CHG_RSN','RPT_OBLG_DATE','PAR_DOC_ID','HLDG_PURP','IMP_PROP','COL_AGR','OTHER_BRK')
-- ORDER  BY table_name, column_name;
--
-- SELECT object_name, status FROM user_objects WHERE object_name = 'V_LARGE_VOLUME_SHAREHOLDER_DETAIL';


--------------------------------------------------------------------------------
-- 取り直し(edinetMapper.js の変更を反映してから)
--------------------------------------------------------------------------------
-- DELETE FROM load_progress WHERE endpoint_name = '/edinet/large-volume-shareholders';
-- COMMIT;
--
-- そのあと: node src/loadInitial.js --only edinet-large-volume
