--------------------------------------------------------------------------------
-- 有価証券報告書・半期報告書の貸借対照表(金融庁 EDINET API)
-- 実行ユーザー: 1〜2節は GD_JQUANTS、3節は CLAUDE_RO
--
-- 【何のための表か】
--   割安株のふるい(ネットキャッシュ)に使う有利子負債・有価証券・投資有価証券が、
--   決算短信サマリー(FINANCIAL_SUMMARY)に無いため。取込は src/loadEdinetBs.js。
--
-- 【形】
--   EDINET_BS       書類1件 = 1行。取り終えた書類の記録も兼ねる(貸借対照表が読めなかった書類も STATUS で残す)
--   EDINET_BS_ITEM  貸借対照表の項目1つ = 1行。式に使う項目だけでなく全部入れる。
--                   有利子負債に入れる項目を後から変えても、書類を取り直さずに済むようにするため
--   どの書類を取るかは EDINET_MAJOR_SHAREHOLDER(DOC_ID、120=有報・160=半期)で決める。訂正報告書は対象外
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 1. 表(GD_JQUANTS)
--------------------------------------------------------------------------------
CREATE TABLE edinet_bs (
    doc_id         VARCHAR2(20)       NOT NULL,
    code           VARCHAR2(10)       NOT NULL,
    doc_type_code  VARCHAR2(10)       NOT NULL,
    period_end     DATE,
    sub_date       DATE               NOT NULL,
    status         VARCHAR2(10)       NOT NULL,
    scope          VARCHAR2(1),
    acct_std       VARCHAR2(30 CHAR),
    item_count     NUMBER(5)          NOT NULL,
    loaded_at      TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT edinet_bs_pk PRIMARY KEY (doc_id),
    CONSTRAINT edinet_bs_status_ck CHECK (status IN ('OK', 'NO_BS', 'NO_CSV')),
    CONSTRAINT edinet_bs_scope_ck CHECK (scope IN ('C', 'N'))
);
CREATE INDEX edinet_bs_ix1 ON edinet_bs (code, period_end);

CREATE TABLE edinet_bs_item (
    doc_id      VARCHAR2(20)        NOT NULL,
    item_seq    NUMBER(5)           NOT NULL,
    element_id  VARCHAR2(400 CHAR)  NOT NULL,
    label       VARCHAR2(400 CHAR),
    amount      NUMBER              NOT NULL,
    CONSTRAINT edinet_bs_item_pk PRIMARY KEY (doc_id, item_seq),
    CONSTRAINT edinet_bs_item_uk UNIQUE (doc_id, element_id),
    CONSTRAINT edinet_bs_item_fk FOREIGN KEY (doc_id) REFERENCES edinet_bs (doc_id) ON DELETE CASCADE
);

COMMENT ON TABLE edinet_bs IS '有報・半期報告書の貸借対照表の書類(1書類 = 1行)。EDINET API の CSV から。取込は src/loadEdinetBs.js';
COMMENT ON COLUMN edinet_bs.doc_id IS 'EDINET書類管理番号(EDINET_MAJOR_SHAREHOLDER.DOC_ID と同じ)';
COMMENT ON COLUMN edinet_bs.code IS '5桁コード(J-Quants と同じ)';
COMMENT ON COLUMN edinet_bs.doc_type_code IS '120=有価証券報告書 / 160=半期報告書';
COMMENT ON COLUMN edinet_bs.period_end IS '会計期間の終わり(貸借対照表の日付)';
COMMENT ON COLUMN edinet_bs.sub_date IS '提出日';
COMMENT ON COLUMN edinet_bs.status IS 'OK=読めた / NO_BS=CSVに円の貸借対照表の項目が無い(米国基準・外貨表示など) / NO_CSV=CSVが無い';
COMMENT ON COLUMN edinet_bs.scope IS 'C=連結 / N=単体(連結を作っていない会社)';
COMMENT ON COLUMN edinet_bs.acct_std IS '会計基準(書類に書かれた値。Japan GAAP / IFRS など)';
COMMENT ON COLUMN edinet_bs.item_count IS 'EDINET_BS_ITEM に入れた行数';
COMMENT ON TABLE edinet_bs_item IS '貸借対照表の項目(円)。同じ要素IDが2回出るときは最初の1つ';
COMMENT ON COLUMN edinet_bs_item.item_seq IS '書類の中での並び順';
COMMENT ON COLUMN edinet_bs_item.element_id IS '要素ID。jppfs_cor=日本基準 / jpigp_cor=IFRS / jpcrp…_E…=会社独自の項目';
COMMENT ON COLUMN edinet_bs_item.label IS '項目名(会社独自の項目は空のことが多い)';
COMMENT ON COLUMN edinet_bs_item.amount IS '金額(円)';

--------------------------------------------------------------------------------
-- 2. CLAUDE_RO への権限(GD_JQUANTS)
--------------------------------------------------------------------------------
GRANT SELECT ON edinet_bs TO claude_ro;
GRANT SELECT ON edinet_bs_item TO claude_ro;

--------------------------------------------------------------------------------
-- 3. シノニム(CLAUDE_RO で接続し直して実行。先に SELECT USER FROM dual;)
--------------------------------------------------------------------------------
-- SELECT USER FROM dual;
CREATE OR REPLACE SYNONYM edinet_bs FOR gd_jquants.edinet_bs;
CREATE OR REPLACE SYNONYM edinet_bs_item FOR gd_jquants.edinet_bs_item;
