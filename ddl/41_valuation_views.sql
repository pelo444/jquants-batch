--------------------------------------------------------------------------------
-- 株価指標(PER・PBR・ROE・ROA・配当利回りなど)を短く書くための関数とビュー
-- 実行ユーザー: 1〜3節は GD_JQUANTS、4節は CLAUDE_RO
--
-- 【何を作るか】
--   fn_split_factor     分割調整の係数。ある日より後(〜ある日まで)の ADJ_FACTOR の積
--   v_price_latest      銘柄ごとの最新の終値(売買が無く終値が NULL の日は飛ばす)
--   v_valuation_latest  最新の決算と最新の終値から出した株価指標(1銘柄 = 1行)
--
-- 【分割調整の考え方】
--   ADJ_FACTOR は権利落ち日に入る(1株→5株なら 0.2、それ以外の日は 1)。
--   ある日の1株あたりの値(EPS・BPS・配当・株価)を、今の株数の基準に直すには、
--   その日より後の ADJ_FACTOR を掛け合わせた値を掛ける。
--     例) 開示日の EPS × fn_split_factor(code, 開示日)
--         過去の終値   × fn_split_factor(code, その日)
--
-- 【v_valuation_latest の約束】
--   ・実績(EPS・BPS)は、実績のEPSがある最新の決算短信から取る。
--   ・予想は、決算短信と業績予想の修正のうち、予想EPSがある最新の開示から取る。
--     本決算の短信は翌期の予想(NXF_*)、四半期の短信と修正の開示は当期の予想(F_*)。
--     予想の対象の期が、最新の短信の期より古いもの(今期の予想を出していない)は使わない。
--   ・会社の予想EPSが無く、予想純利益があるときは、予想純利益 ÷ 期末の株式数で代える(fc_eps_src = 'NP')。
--   ・直近12か月のEPS = (今期の累計 + 前期の通期 − 前期の同じ時期までの累計) ÷ 期末の株式数。
--     前期がちょうど12か月前に無い(上場1年未満・決算期の変更)ときは NULL。
--   ・ROE・ROA の実績は最新の本決算の純利益 ÷ 前期末と当期末の平均。
--   ・PER・PBR は分母が0のとき NULL。赤字・債務超過の銘柄はマイナスの値になる。
--   ・銘柄は絞っていない。ETF などを除く列(prod_category 等)を持たせてあるので、使う側で絞る。
--------------------------------------------------------------------------------

--------------------------------------------------------------------------------
-- 1. 関数(GD_JQUANTS)
--------------------------------------------------------------------------------
--   p_from より後、p_to まで(p_to を省くと最新まで)の ADJ_FACTOR の積。分割が無ければ 1。
--   p_code か p_from が NULL なら NULL を返す。
CREATE OR REPLACE FUNCTION fn_split_factor (
    p_code IN VARCHAR2,
    p_from IN DATE,
    p_to   IN DATE DEFAULT NULL
) RETURN NUMBER
IS
    PRAGMA UDF;
    v_factor NUMBER;
BEGIN
    IF p_code IS NULL OR p_from IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT EXP(SUM(LN(p.adj_factor)))
      INTO v_factor
      FROM equity_price_daily p
     WHERE p.code = p_code
       AND p.price_date > p_from
       AND (p_to IS NULL OR p.price_date <= p_to)
       AND p.adj_factor <> 1;
    RETURN NVL(ROUND(v_factor, 10), 1);
END fn_split_factor;
/

--------------------------------------------------------------------------------
-- 2. ビュー(GD_JQUANTS)
--------------------------------------------------------------------------------

-- 2-1 最新の終値 ---------------------------------------------------------------
CREATE OR REPLACE VIEW v_price_latest AS
SELECT code, price_date, close_price, volume, turnover_value
FROM (
    SELECT p.code, p.price_date, p.close_price, p.volume, p.turnover_value,
           ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date DESC) AS rn
    FROM equity_price_daily p
    WHERE p.close_price IS NOT NULL
)
WHERE rn = 1;

COMMENT ON TABLE v_price_latest IS '銘柄ごとの最新の終値(終値が NULL の日は飛ばす。上場廃止銘柄は古い日付のまま残る)';

-- 2-2 株価指標 -----------------------------------------------------------------
CREATE OR REPLACE VIEW v_valuation_latest AS
WITH
fs AS (   -- 実績のEPSがある最新の決算短信
    SELECT f.*,
           CASE WHEN f.cur_per_type = 'FY' THEN f.nxf_np ELSE f.f_np END AS s_fc_np,
           f.sh_out_fy - NVL(f.tr_sh_fy, 0) AS sh_net,
           ROW_NUMBER() OVER (PARTITION BY f.code
                              ORDER BY f.disc_date DESC, f.disc_time DESC, f.disc_no DESC) AS rn
    FROM financial_summary f
    WHERE f.doc_type LIKE '%FinancialStatements%'
      AND f.eps IS NOT NULL
),
fy0 AS (  -- 本決算を 銘柄×事業年度 で1行に(訂正で同じ期の開示が2件あると、LAG が同じ期を拾うため)
    SELECT f.code, f.cur_fy_en, f.np, f.ta, f.sh_eq,
           ROW_NUMBER() OVER (PARTITION BY f.code, f.cur_fy_en
                              ORDER BY f.disc_date DESC, f.disc_time DESC, f.disc_no DESC) AS rn0
    FROM financial_summary f
    WHERE f.doc_type LIKE 'FYFinancialStatements%'
),
fy AS (   -- 本決算(ROE・ROA の実績)
    SELECT y.code, y.cur_fy_en, y.np, y.ta, y.sh_eq,
           LAG(y.ta)    OVER (PARTITION BY y.code ORDER BY y.cur_fy_en) AS prev_ta,
           LAG(y.sh_eq) OVER (PARTITION BY y.code ORDER BY y.cur_fy_en) AS prev_sh_eq,
           ROW_NUMBER() OVER (PARTITION BY y.code ORDER BY y.cur_fy_en DESC) AS rn
    FROM fy0 y
    WHERE y.rn0 = 1
),
fc_all AS (   -- 会社予想
    SELECT f.code, f.disc_date, f.disc_time, f.disc_no,
           CASE WHEN f.cur_per_type = 'FY' AND f.doc_type LIKE '%FinancialStatements%'
                THEN f.nxt_fy_en ELSE f.cur_fy_en END AS target_fy_en,
           CASE WHEN f.cur_per_type = 'FY' AND f.doc_type LIKE '%FinancialStatements%'
                THEN f.nxf_eps ELSE f.f_eps END AS fc_eps,
           CASE WHEN f.cur_per_type = 'FY' AND f.doc_type LIKE '%FinancialStatements%'
                THEN f.nxf_np ELSE f.f_np END AS fc_np,
           CASE WHEN f.cur_per_type = 'FY' AND f.doc_type LIKE '%FinancialStatements%'
                THEN f.nxf_div_ann ELSE f.f_div_ann END AS fc_div_ann
    FROM financial_summary f
),
fc AS (
    SELECT x.*,
           LAG(x.fc_eps) OVER (PARTITION BY x.code, x.target_fy_en
                               ORDER BY x.disc_date, x.disc_time, x.disc_no) AS prev_fc_eps,
           ROW_NUMBER() OVER (PARTITION BY x.code
                              ORDER BY x.disc_date DESC, x.disc_time DESC, x.disc_no DESC) AS rn
    FROM fc_all x
    WHERE x.fc_eps IS NOT NULL
),
st AS (   -- 決算短信を 銘柄×事業年度×期間 で1行に(直近12か月の材料)
    SELECT f.code, f.cur_fy_en, f.cur_per_type, f.np,
           ROW_NUMBER() OVER (PARTITION BY f.code, f.cur_fy_en, f.cur_per_type
                              ORDER BY f.disc_date DESC, f.disc_time DESC, f.disc_no DESC) AS rn
    FROM financial_summary f
    WHERE f.doc_type LIKE '%FinancialStatements%'
      AND f.np IS NOT NULL
),
b AS (   -- 1株あたりの値をそろえる(分割調整済み)
    SELECT m.code, m.co_name, m.market_code, m.market_name, m.sector33_code, m.sector33_name,
           m.prod_category, m.delisted_flag,
           px.price_date, px.close_price,
           fs.disc_date AS act_disc_date, fs.cur_per_type, fs.cur_per_en, fs.cur_fy_en,
           fc.disc_date AS fc_disc_date, fc.target_fy_en,
           fs.eps * fn_split_factor(m.code, fs.disc_date) AS eps_act,
           fs.sh_eq / NULLIF(fs.sh_net, 0) * fn_split_factor(m.code, fs.disc_date) AS bps,
           CASE WHEN fs.cur_per_type = 'FY' THEN fs.np ELSE fs.np + py.np - pq.np END
             / NULLIF(fs.sh_net, 0) * fn_split_factor(m.code, fs.disc_date) AS eps_ttm,
           COALESCE(fc.fc_eps * fn_split_factor(m.code, fc.disc_date),
                    fs.s_fc_np / NULLIF(fs.sh_net, 0) * fn_split_factor(m.code, fs.disc_date)) AS fc_eps,
           CASE WHEN fc.fc_eps IS NOT NULL THEN 'EPS'
                WHEN fs.s_fc_np IS NOT NULL THEN 'NP' END AS fc_eps_src,
           fc.prev_fc_eps * fn_split_factor(m.code, fc.disc_date) AS prev_fc_eps,
           fc.fc_div_ann * fn_split_factor(m.code, fc.disc_date) AS fc_div_ann,
           fc.fc_div_ann / NULLIF(fc.fc_eps, 0) * 100 AS payout_fc_pct,
           COALESCE(fc.fc_np, fs.s_fc_np) / NULLIF(fs.sh_eq, 0) * 100 AS roe_fc_pct,
           fy.cur_fy_en AS fy_en,
           fy.np / NULLIF((fy.sh_eq + fy.prev_sh_eq) / 2, 0) * 100 AS roe_act_pct,
           fy.np / NULLIF((fy.ta + fy.prev_ta) / 2, 0) * 100 AS roa_act_pct
    FROM equity_master m
    JOIN v_price_latest px ON px.code = m.code
    LEFT JOIN fs ON fs.code = m.code AND fs.rn = 1
    LEFT JOIN fy ON fy.code = m.code AND fy.rn = 1
    LEFT JOIN fc ON fc.code = m.code AND fc.rn = 1
               AND fc.target_fy_en >= fs.cur_fy_en
    LEFT JOIN st py ON py.code = fs.code AND py.rn = 1
                   AND py.cur_per_type = 'FY'
                   AND py.cur_fy_en = ADD_MONTHS(fs.cur_fy_en, -12)
    LEFT JOIN st pq ON pq.code = fs.code AND pq.rn = 1
                   AND pq.cur_per_type = fs.cur_per_type
                   AND pq.cur_fy_en = ADD_MONTHS(fs.cur_fy_en, -12)
)
SELECT b.code, b.co_name, b.market_code, b.market_name, b.sector33_code, b.sector33_name,
       b.prod_category, b.delisted_flag,
       b.price_date, b.close_price,
       b.act_disc_date, b.cur_per_type, b.cur_per_en,
       b.fc_disc_date, b.target_fy_en,
       ROUND(b.eps_act, 2)      AS eps_act,
       ROUND(b.eps_ttm, 2)      AS eps_ttm,
       ROUND(b.fc_eps, 2)       AS fc_eps,
       b.fc_eps_src,
       ROUND(b.prev_fc_eps, 2)  AS prev_fc_eps,
       ROUND(b.bps, 2)          AS bps,
       ROUND(b.close_price / NULLIF(b.fc_eps, 0), 1)  AS per_fc,
       ROUND(b.close_price / NULLIF(b.eps_ttm, 0), 1) AS per_ttm,
       ROUND(b.close_price / NULLIF(b.bps, 0), 2)     AS pbr,
       b.fy_en,
       ROUND(b.roe_act_pct, 1)  AS roe_act_pct,
       ROUND(b.roa_act_pct, 1)  AS roa_act_pct,
       ROUND(b.roe_fc_pct, 1)   AS roe_fc_pct,
       ROUND(b.fc_div_ann / NULLIF(b.close_price, 0) * 100, 2) AS div_yield_fc_pct,
       ROUND(b.payout_fc_pct, 1) AS payout_fc_pct
FROM b;

COMMENT ON TABLE  v_valuation_latest IS '最新の決算と最新の終値から出した株価指標(1銘柄 = 1行、分割調整済み)。銘柄は絞っていない';
COMMENT ON COLUMN v_valuation_latest.eps_act          IS '実績EPS(最新の決算短信。四半期は期首からの累計)';
COMMENT ON COLUMN v_valuation_latest.eps_ttm          IS '直近12か月のEPS(今期累計 + 前期通期 − 前期同時期累計)÷ 期末の株式数';
COMMENT ON COLUMN v_valuation_latest.fc_eps           IS '予想EPS(今期以降の会社予想。無ければ予想純利益 ÷ 期末の株式数)';
COMMENT ON COLUMN v_valuation_latest.fc_eps_src       IS 'fc_eps の元。EPS = 会社の予想EPS / NP = 予想純利益から計算';
COMMENT ON COLUMN v_valuation_latest.prev_fc_eps      IS '同じ期の一つ前の予想EPS(修正前)';
COMMENT ON COLUMN v_valuation_latest.bps              IS '自己資本 ÷ (期末発行済株式数 − 期末自己株式数)';
COMMENT ON COLUMN v_valuation_latest.per_fc           IS '予想PER = 終値 ÷ fc_eps';
COMMENT ON COLUMN v_valuation_latest.per_ttm          IS '実績PER = 終値 ÷ eps_ttm';
COMMENT ON COLUMN v_valuation_latest.pbr              IS 'PBR = 終値 ÷ bps';
COMMENT ON COLUMN v_valuation_latest.roe_act_pct      IS 'ROE実績(%) = 最新の本決算の純利益 ÷ 自己資本(前期末と当期末の平均)';
COMMENT ON COLUMN v_valuation_latest.roa_act_pct      IS 'ROA実績(%) = 最新の本決算の純利益 ÷ 総資産(前期末と当期末の平均)';
COMMENT ON COLUMN v_valuation_latest.roe_fc_pct       IS '予想ROE(%) = 予想純利益 ÷ 最新の自己資本';
COMMENT ON COLUMN v_valuation_latest.div_yield_fc_pct IS '予想配当利回り(%) = 予想年間配当 ÷ 終値';
COMMENT ON COLUMN v_valuation_latest.payout_fc_pct    IS '予想配当性向(%) = 予想年間配当 ÷ 会社の予想EPS';


--------------------------------------------------------------------------------
-- 3. CLAUDE_RO への権限(GD_JQUANTS)
--------------------------------------------------------------------------------
GRANT EXECUTE ON fn_split_factor    TO claude_ro;
GRANT SELECT  ON v_price_latest     TO claude_ro;
GRANT SELECT  ON v_valuation_latest TO claude_ro;

--------------------------------------------------------------------------------
-- 4. シノニム(CLAUDE_RO で接続し直して実行。先に SELECT USER FROM dual;)
--------------------------------------------------------------------------------
-- SELECT USER AS connected_as FROM dual;   -- CLAUDE_RO であること
CREATE OR REPLACE SYNONYM fn_split_factor    FOR gd_jquants.fn_split_factor;
CREATE OR REPLACE SYNONYM v_price_latest     FOR gd_jquants.v_price_latest;
CREATE OR REPLACE SYNONYM v_valuation_latest FOR gd_jquants.v_valuation_latest;


--------------------------------------------------------------------------------
-- 5. 動作確認(どちらのユーザーでも)
--------------------------------------------------------------------------------
-- トヨタ: per_fc 11.3 / pbr 1.06 / roe_act_pct 10.1(2026-11-27 終値で確認した値)
-- ソフトバンクG(99840): roe_act_pct 34.3。28.4 になったら fy0 の重複除去が効いていない
-- SELECT code, co_name, close_price, per_fc, per_ttm, pbr, roe_act_pct, div_yield_fc_pct
--   FROM v_valuation_latest WHERE code IN ('72030', '67580', '80350', '99840');
--
-- 分割の係数: 249A0 は 2026-09-01 に 1株→5株(ADJ_FACTOR 0.2)
-- SELECT fn_split_factor('249A0', DATE '2026-08-31') AS f FROM dual;   -- 0.2
