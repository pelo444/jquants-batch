--------------------------------------------------------------------------------
-- 大量保有報告書: 保有目的・重要提案行為等の「文ごとの印」の対応表
-- 実行ユーザー: GD_JQUANTS
--
-- 【なぜ】(2026-12-06)
--   シグナルのページの大量保有タブでは、保有目的(HLDG_PURP)か重要提案行為等(IMP_PROP)に
--   「重要提案」か「経営」を含む書類を「キーワードあり」として扱う。
--   ところが「重要提案行為等を行う予定はありません」のような打ち消しの文も
--   語を含むので、そのままでは真逆の意味の書類が「キーワードあり」に入る。
--
--   同じ文が何十回・何百回と出てくる(保有目的でキーワードを含む文は約2,700通り・約2万行、
--   重要提案行為等は80通り・約2,500行)ので、文の種類ごとに1回だけ印を付ける表を持ち、
--   判定はこの表の印を見る。
--
-- 【印】
--   POS  … 肯定(キーワードありとして扱う)
--   NEG  … 打ち消し(キーワードありとして扱わない)
--   BOTH … 打ち消しと可能性の両方を書いている
--          (例: 「現時点で具体的な重要提案行為等の予定はありませんが、…検討する可能性があります」)
--          どちらとして扱うかは未定(2026-12-06)
--
-- 【AUTO_LABEL と LABEL を分けている理由】
--   AUTO_LABEL は正規表現で付けた印(queries/sql/lvs_text_label_refresh.sql が毎回付け直す)。
--   LABEL は採用する印。読んで直したら LABEL を書き換えて LABELED_BY='MANUAL' にする。
--   MANUAL の行は refresh で LABEL を上書きしない。AUTO_LABEL と LABEL が違う行を見れば、
--   正規表現が外した文が分かる。
--
-- 【文のキー】
--   TEXT_KEY = STANDARD_HASH(DBMS_LOB.SUBSTR(本文, 32767, 1), 'SHA256')。
--   本文は取込時に空白を詰めてある(edinetMapper.js の longText)ので、そのままハッシュする。
--   STANDARD_HASH は CLOB を受け付けないため DBMS_LOB.SUBSTR で文字列にしている
--   (MAX_STRING_SIZE=EXTENDED のため 4000バイトを超えても通る。2026-12-06時点の最長は約5,000バイト)。
--
-- 【適用手順】
--   1. このファイルの 1〜2 を GD_JQUANTS で流す
--   2. queries/sql/lvs_text_label_refresh.sql を GD_JQUANTS で流す(初回の自動の印付け)
--   3. 3 の GRANT / シノニムを流す(続けて流さない。(2) は CLAUDE_RO で)
--------------------------------------------------------------------------------


--------------------------------------------------------------------------------
-- 1. LVS_TEXT_LABEL
--------------------------------------------------------------------------------
CREATE TABLE lvs_text_label (
    col_name       VARCHAR2(30)        NOT NULL,
    text_key       RAW(32)             NOT NULL,
    text_body      CLOB                NOT NULL,
    auto_label     VARCHAR2(10)        NOT NULL,
    label          VARCHAR2(10)        NOT NULL,
    labeled_by     VARCHAR2(10)        DEFAULT 'AUTO' NOT NULL,
    note           VARCHAR2(1000 CHAR),
    first_seen_at  TIMESTAMP           DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at     TIMESTAMP,
    CONSTRAINT pk_lvs_text_label PRIMARY KEY (col_name, text_key),
    CONSTRAINT ck_lvs_text_label_col   CHECK (col_name   IN ('HLDG_PURP', 'IMP_PROP')),
    CONSTRAINT ck_lvs_text_label_auto  CHECK (auto_label IN ('POS', 'NEG', 'BOTH')),
    CONSTRAINT ck_lvs_text_label_label CHECK (label      IN ('POS', 'NEG', 'BOTH')),
    CONSTRAINT ck_lvs_text_label_by    CHECK (labeled_by IN ('AUTO', 'MANUAL'))
);

COMMENT ON TABLE lvs_text_label IS '大量保有報告書の保有目的・重要提案行為等のうち「重要提案」「経営」を含む文に、文の種類ごとに1回だけ付けた印(肯定/打ち消し/両方)';
COMMENT ON COLUMN lvs_text_label.col_name      IS 'どの欄の文か HLDG_PURP=保有目的 / IMP_PROP=重要提案行為等';
COMMENT ON COLUMN lvs_text_label.text_key      IS '文のキー STANDARD_HASH(DBMS_LOB.SUBSTR(本文,32767,1),''SHA256'')';
COMMENT ON COLUMN lvs_text_label.text_body     IS '文の全文(読んで印を確かめるため)';
COMMENT ON COLUMN lvs_text_label.auto_label    IS '正規表現で付けた印 POS/NEG/BOTH。refresh のたびに付け直す';
COMMENT ON COLUMN lvs_text_label.label         IS '採用する印 POS=肯定/NEG=打ち消し/BOTH=両方。読んで直したらここを書き換える';
COMMENT ON COLUMN lvs_text_label.labeled_by    IS 'AUTO=自動のまま(未確認) / MANUAL=読んで確定。MANUAL は refresh で上書きしない';
COMMENT ON COLUMN lvs_text_label.note          IS '読んだときのメモ';
COMMENT ON COLUMN lvs_text_label.first_seen_at IS 'この文が初めて表に入った日時';
COMMENT ON COLUMN lvs_text_label.updated_at    IS '最後に印を更新した日時';


--------------------------------------------------------------------------------
-- 2. 確認用
--------------------------------------------------------------------------------
-- SELECT col_name, label, labeled_by, COUNT(*) FROM lvs_text_label
-- GROUP BY col_name, label, labeled_by ORDER BY 1, 2, 3;


--------------------------------------------------------------------------------
-- 3. CLAUDE_RO への権限(1節は GD_JQUANTS、2節は CLAUDE_RO で実行。続けて流さない)
--------------------------------------------------------------------------------
-- (1) GD_JQUANTS で
-- GRANT SELECT ON lvs_text_label TO claude_ro;
--
-- (2) CLAUDE_RO で(SELECT USER FROM dual; で確認してから)
-- CREATE SYNONYM lvs_text_label FOR gd_jquants.lvs_text_label;
