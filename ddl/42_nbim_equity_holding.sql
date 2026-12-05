--------------------------------------------------------------------------------
-- NBIM(ノルウェー政府年金基金グローバル)の日本株保有
-- 実行ユーザー: 0〜4節は GD_JQUANTS、5節は2段階(GD_JQUANTS → CLAUDE_RO)
--
-- 【何を作るか】
--   nbim_equity_holding      保有銘柄(基準日 × NBIMの社名 = 1行)。本表
--   nbim_code_map            NBIMの英語社名 → 銘柄コードの対応表(照合結果と手直しを残す)
--   nbim_equity_holding_stg  ステージング(変換したCSVの投入先)
--   fn_nbim_name_key         英語社名を照合用のキーにする関数
--   v_nbim_equity_holding    前回の基準日からの保有割合の変化を付けたビュー
--
-- 【取込元】(2026-12-05 に確認)
--   https://www.nbim.no/en/investments/all-investments/ で国=Japan・資産=Equity に絞り、
--   Excel で落としたもの。manual_dl_datas/NBIM/ に置く。
--   NBIM の公表は年2回(12月末と6月末)。過去分は年末(12/31)のみ取得している。
--
--   【ファイルの中に基準日が無い】
--   列は company / value (NOK) / sector / ownership / country / incorporation country の6列だけで、
--   シート名もファイル名(nbim-<ダウンロード時刻のミリ秒>.xlsx)も基準日を表さない。
--   そのため落としたら nbim_jp_YYYYMMDD.xlsx(基準日)に名前を付け替えて置き、取込はファイル名から基準日を読む。
--   (2026-12-05 に 2016〜2025年末と2026-06-30 の11本を付け替え済み)。取り違えに気づく手がかりは、上場・社名変更の時期が
--   分かっている銘柄の有無(例: キオクシア 2024/12上場、JX金属 2025/3上場、
--   東芝 2023/12上場廃止、Zホールディングス→LYの社名変更 2023/10、
--   ヤフー→Zホールディングス 2019/10)。
--
-- 【列の意味】
--   value (NOK)  … 基準日の時価(ノルウェー・クローネ)。ファイル上は文字列で入っている
--   ownership    … その会社の株式のうち NBIM が持つ割合(%)。1.55 は 1.55%(0.0155ではない)。
--                  小数2桁に丸めてあるため、ごく小さい保有は 0 になる
--   sector       … NBIM の業種分類(英語・10〜11種類)。東証33業種とは別物
--   NBIM の年次PDFには Voting(議決権割合)もあるが Excel には無い。日本株はほぼ同値。
--
-- 【銘柄コードの照合】
--   NBIM の社名は英語のみ。EQUITY_MASTER.CO_NAME_EN と、Corp / Co Ltd / Inc などを
--   除いた形で突き合わせて CODE を付ける。英語名だけでは決まらないもの
--   (Chiyoda Corp、Nomura Co Ltd、Shoei Co Ltd など)と、表記が違って自動で当たらないものは
--   nbim_code_map に手で決めた結果を残す。同じ英語名は年をまたいで何度も出てくるので、
--   一度決めた対応を再利用できるようにするのが nbim_code_map を分けた理由。
--   CODE は J-Quants と同じ5桁(72030)で持つ。EQUITY_MASTER とそのまま結合できるようにするため。
--   香港上場の Honma Golf など、東証に無いものは CODE を NULL のまま入れる(行は捨てない)。
--
-- 【co_name_ja】
--   取込時点の EQUITY_MASTER.CO_NAME(今の社名)。基準日当時の社名ではない
--   (例: 2016年の TIS Inc も ＴＩＳＩ になる)。当時の社名が要るときは EQUITY_MASTER_HIST を引く。
--
-- 前提: 01〜41 のDDLを実行済みであること。
--       EQUITY_MASTER への外部キーは張らない(CODE が NULL の行と、上場廃止で
--       マスタの状態が変わる銘柄があるため)。
--------------------------------------------------------------------------------


--------------------------------------------------------------------------------
-- 0. 照合用のキー(GD_JQUANTS)
--
-- 英語社名から、社名の形(Corp / Co Ltd / Inc / KK など)を取り除いて詰めた文字列にする。
--   p_loose = 0  … 厳密なキー。Holdings / Group は残す
--   p_loose = 1  … 緩いキー。Holdings / Group も取る(Sony Corp と Sony Group Corp が同じになる)
-- 照合は「緩いキーで候補を集め、厳密なキーが一致するものを優先」の順で使う。
-- NBIM側は "/Japan" "/Aichi" "/The" のような斜線以降の補足を、呼ぶ側で落としてから渡す。
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_nbim_name_key (
    p_name  IN VARCHAR2,
    p_loose IN NUMBER DEFAULT 0
) RETURN VARCHAR2 DETERMINISTIC
IS
    PRAGMA UDF;
    v VARCHAR2(4000);
BEGIN
    IF p_name IS NULL THEN
        RETURN NULL;
    END IF;
    -- 英数字以外を区切りにし、単語の前後に空白を置く(2つずつ置くのは隣り合う単語を両方消せるようにするため)
    v := ' ' || REGEXP_REPLACE(UPPER(p_name), '[^A-Z0-9]+', '  ') || ' ';
    v := REGEXP_REPLACE(v, ' (CO|LTD|CORP|CORPORATION|INC|INCORPORATED|LIMITED|KK|THE|COMPANY|COMPANIES|COS|AND|KABUSHIKI|KAISHA) ', ' ');
    v := REGEXP_REPLACE(v, ' (HD|HDS|HLDGS|HLDG|HDG|HOLDING) ', ' HOLDINGS ');
    v := REGEXP_REPLACE(v, ' GRP ', ' GROUP ');
    v := REGEXP_REPLACE(v, ' MFG ', ' MANUFACTURING ');
    IF p_loose = 1 THEN
        v := REGEXP_REPLACE(v, ' (HOLDINGS|GROUP) ', ' ');
    END IF;
    RETURN REPLACE(v, ' ', '');
END fn_nbim_name_key;
/


--------------------------------------------------------------------------------
-- 1. NBIM_EQUITY_HOLDING (本表)
--------------------------------------------------------------------------------
CREATE TABLE nbim_equity_holding (
    as_of_date            DATE                NOT NULL,
    report_year           NUMBER(4)           NOT NULL,
    period_type           VARCHAR2(2 CHAR)    NOT NULL,
    company_name_en       VARCHAR2(200 CHAR)  NOT NULL,
    co_name_ja            VARCHAR2(500 CHAR),
    code                  VARCHAR2(10),
    market_value_nok      NUMBER(20)          NOT NULL,
    sector                VARCHAR2(100 CHAR),
    ownership_pct         NUMBER(7,4)         NOT NULL,
    country               VARCHAR2(100 CHAR),
    incorporation_country VARCHAR2(100 CHAR),
    code_match            VARCHAR2(10 CHAR),
    src_file              VARCHAR2(200 CHAR),
    loaded_at             TIMESTAMP           DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_nbim_equity_holding PRIMARY KEY (as_of_date, company_name_en),
    CONSTRAINT ck_nbim_holding_period CHECK (period_type IN ('FY', 'H1')),
    CONSTRAINT ck_nbim_holding_year   CHECK (report_year = EXTRACT(YEAR FROM as_of_date))
);

CREATE INDEX ix_nbim_equity_holding_code ON nbim_equity_holding (code, as_of_date);

COMMENT ON TABLE  nbim_equity_holding                       IS 'NBIM(ノルウェー政府年金基金)の日本株保有(基準日×NBIMの社名=1行。nbim.no の Excel を手動取込)';
COMMENT ON COLUMN nbim_equity_holding.as_of_date            IS '基準日(12/31 または 6/30)。ファイル名 nbim_jp_YYYYMMDD.xlsx から取る';
COMMENT ON COLUMN nbim_equity_holding.report_year           IS '基準日の年';
COMMENT ON COLUMN nbim_equity_holding.period_type           IS 'FY=年末(12/31) / H1=半期(6/30)';
COMMENT ON COLUMN nbim_equity_holding.company_name_en       IS 'NBIMの社名(company列そのまま。例 77 Bank Ltd/The)';
COMMENT ON COLUMN nbim_equity_holding.co_name_ja            IS '日本語名(取込時点のEQUITY_MASTER.CO_NAME。基準日当時の社名ではない)';
COMMENT ON COLUMN nbim_equity_holding.code                  IS '銘柄コード(J-Quants形式5桁)。東証に無い会社はNULL';
COMMENT ON COLUMN nbim_equity_holding.market_value_nok      IS '時価(NOK)';
COMMENT ON COLUMN nbim_equity_holding.sector                IS 'NBIMの業種分類(英語)';
COMMENT ON COLUMN nbim_equity_holding.ownership_pct         IS '保有割合(%)。1.55は1.55%。小数2桁丸めのため0もある';
COMMENT ON COLUMN nbim_equity_holding.country               IS '国(NBIMの国分類。FTSE準拠)';
COMMENT ON COLUMN nbim_equity_holding.incorporation_country IS '設立国(Cayman Islands が1社ある)';
COMMENT ON COLUMN nbim_equity_holding.code_match            IS 'CODEの付け方 AUTO=英語名で自動 / MANUAL=手で決めた / NONE=東証に無い / UNRESOLVED=未解決(候補が無いか複数)';
COMMENT ON COLUMN nbim_equity_holding.src_file              IS '取込元ファイル名';
COMMENT ON COLUMN nbim_equity_holding.loaded_at             IS '取込日時';


--------------------------------------------------------------------------------
-- 2. NBIM_CODE_MAP (英語社名 → 銘柄コード)
--
-- 自動照合の結果と、人が直した結果の両方をここに残す。
-- 取込は「この表にあればそれを使う → 無ければ自動照合して AUTO で追加」の順。
-- MANUAL / NONE は scripts/nbim_code_map_manual.csv が元で、取込のたびにこの表へ反映する。
-- 自動照合は候補がちょうど1つに決まったときだけ入れる。決まらない名前は表に入らず、
-- 本表では code_match = 'UNRESOLVED' になる。CSVに足して取り込み直せば埋まる。
--------------------------------------------------------------------------------
CREATE TABLE nbim_code_map (
    company_name_en VARCHAR2(200 CHAR)  NOT NULL,
    code            VARCHAR2(10),
    match_method    VARCHAR2(10 CHAR)   NOT NULL,
    note            VARCHAR2(500 CHAR),
    updated_at      TIMESTAMP           DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_nbim_code_map PRIMARY KEY (company_name_en),
    CONSTRAINT ck_nbim_code_map_method CHECK (match_method IN ('AUTO', 'MANUAL', 'NONE'))
);

COMMENT ON TABLE  nbim_code_map                 IS 'NBIMの英語社名→銘柄コードの対応(自動照合の結果と手直し)';
COMMENT ON COLUMN nbim_code_map.company_name_en IS 'NBIMの社名(nbim_equity_holding.company_name_en と同じ表記)';
COMMENT ON COLUMN nbim_code_map.code            IS '銘柄コード(5桁)。NONE のときNULL';
COMMENT ON COLUMN nbim_code_map.match_method    IS 'AUTO=英語名で自動 / MANUAL=人が決めた / NONE=東証に無い';
COMMENT ON COLUMN nbim_code_map.note            IS '決めた理由(例: Chiyoda Corp は千代田化工建設。チヨダは Chiyoda Co Ltd)';
COMMENT ON COLUMN nbim_code_map.updated_at      IS '更新日時';


--------------------------------------------------------------------------------
-- 3. NBIM_EQUITY_HOLDING_STG (ステージング)
--------------------------------------------------------------------------------
CREATE TABLE nbim_equity_holding_stg (
    as_of_date            DATE,
    period_type           VARCHAR2(2 CHAR),
    company_name_en       VARCHAR2(200 CHAR),
    market_value_nok      NUMBER(20),
    sector                VARCHAR2(100 CHAR),
    ownership_pct         NUMBER(7,4),
    country               VARCHAR2(100 CHAR),
    incorporation_country VARCHAR2(100 CHAR),
    src_file              VARCHAR2(200 CHAR)
);

COMMENT ON TABLE nbim_equity_holding_stg IS 'NBIM日本株保有のステージング(CSV投入先)';


--------------------------------------------------------------------------------
-- 4. V_NBIM_EQUITY_HOLDING (前回の基準日からの変化つき)
--
-- 同じ会社を年をまたいで追うときは CODE で揃える(英語名は社名変更で変わるため)。
-- CODE が NULL の行は英語名で揃える。
-- prev_* は「同じ会社の一つ前の基準日」。前回保有が無かった(新規)ときは NULL。
-- 保有をやめた会社はこのビューに行が出ない(その基準日のファイルに載らないため)。
--------------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_nbim_equity_holding AS
SELECT h.as_of_date,
       h.report_year,
       h.period_type,
       h.code,
       NVL(h.co_name_ja, h.company_name_en)                         AS name,
       h.company_name_en,
       h.sector,
       h.ownership_pct,
       h.market_value_nok,
       LAG(h.as_of_date)    OVER (PARTITION BY NVL(h.code, h.company_name_en) ORDER BY h.as_of_date) AS prev_as_of_date,
       LAG(h.ownership_pct) OVER (PARTITION BY NVL(h.code, h.company_name_en) ORDER BY h.as_of_date) AS prev_ownership_pct,
       h.ownership_pct
         - LAG(h.ownership_pct) OVER (PARTITION BY NVL(h.code, h.company_name_en) ORDER BY h.as_of_date) AS ownership_chg_pt,
       h.code_match
FROM nbim_equity_holding h;

COMMENT ON TABLE v_nbim_equity_holding IS 'NBIM日本株保有に前回基準日からの保有割合の変化(ポイント)を付けたもの';


--------------------------------------------------------------------------------
-- 5. CLAUDE_RO への権限(1節は GD_JQUANTS、2節は CLAUDE_RO で実行。続けて流さない)
--------------------------------------------------------------------------------
-- (1) GD_JQUANTS で
-- GRANT SELECT ON nbim_equity_holding   TO claude_ro;
-- GRANT SELECT ON nbim_code_map         TO claude_ro;
-- GRANT SELECT ON v_nbim_equity_holding TO claude_ro;
--
-- (2) CLAUDE_RO で(SELECT USER FROM dual; で確認してから)
-- CREATE SYNONYM nbim_equity_holding   FOR gd_jquants.nbim_equity_holding;
-- CREATE SYNONYM nbim_code_map         FOR gd_jquants.nbim_code_map;
-- CREATE SYNONYM v_nbim_equity_holding FOR gd_jquants.v_nbim_equity_holding;


--------------------------------------------------------------------------------
-- 6. 取込後の確認
--------------------------------------------------------------------------------
-- 基準日ごとの件数と、コードが付かなかった件数
-- SELECT TO_CHAR(as_of_date,'YYYY-MM-DD') d, period_type, COUNT(*) cnt,
--        SUM(CASE WHEN code IS NULL THEN 1 ELSE 0 END) no_code,
--        ROUND(SUM(market_value_nok)/1e9, 1) value_bn_nok
-- FROM nbim_equity_holding GROUP BY as_of_date, period_type ORDER BY as_of_date;
--
-- 同じ基準日に同じ CODE が2行ある(照合の誤り)を探す
-- SELECT as_of_date, code, COUNT(*), LISTAGG(company_name_en, ' / ')
-- FROM nbim_equity_holding WHERE code IS NOT NULL
-- GROUP BY as_of_date, code HAVING COUNT(*) > 1;


--------------------------------------------------------------------------------
-- 7. 作り直したいとき
--   ビュー → ステージング → 本表 → 対応表 の順。
--   nbim_code_map の MANUAL 行は手作業の結果なので、落とす前に退避すること。
--------------------------------------------------------------------------------
-- CREATE TABLE nbim_code_map_bk AS SELECT * FROM nbim_code_map;
-- DROP VIEW  v_nbim_equity_holding;
-- DROP FUNCTION fn_nbim_name_key;
-- DROP TABLE nbim_equity_holding_stg PURGE;
-- DROP TABLE nbim_equity_holding     PURGE;
-- DROP TABLE nbim_code_map           PURGE;
