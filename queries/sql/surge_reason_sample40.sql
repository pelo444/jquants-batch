-- 理由が見当たらない急騰(調べたいこと 1-18 の「どれにも当たらない」)から、その後に大きく上げた20件・下げた20件を抜き出す
-- 60営業日後の、同じ日の全銘柄の真ん中との差が +20pt以上 = UP、-20pt以下 = DOWN。2025-01〜2026-06、当日の売買代金1億円以上
-- 半年ごとに 7・7・6 件。同じ銘柄は1回だけ。抜き出しは ORA_HASH の固定の種なので、流し直しても同じ
WITH tgt AS (
  SELECT code, sector33_code AS s33, sector33_name AS sn, co_name FROM equity_master WHERE market_name IN ('プライム', 'スタンダード', 'グロース')
), px AS (
  SELECT p.code, tgt.s33, p.price_date, ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date) AS n,
         p.open_price * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 1) AS ao,
         p.close_price * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 1) AS ac,
         p.volume / NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 1) AS av
  FROM equity_price_daily p JOIN tgt ON tgt.code = p.code
  WHERE p.price_date >= DATE '2023-11-01' - 60 AND p.close_price IS NOT NULL AND p.adj_factor > 0
), w AS (
  SELECT px.*, ac / LAG(ac) OVER (PARTITION BY code ORDER BY price_date) - 1 AS ret,
         LAG(price_date) OVER (PARTITION BY code ORDER BY price_date) AS pd, LAG(price_date, 6) OVER (PARTITION BY code ORDER BY price_date) AS pd6,
         LEAD(ao) OVER (PARTITION BY code ORDER BY price_date) AS buy, LEAD(ac, 20) OVER (PARTITION BY code ORDER BY price_date) AS c20, LEAD(ac, 60) OVER (PARTITION BY code ORDER BY price_date) AS c60, LEAD(ac, 120) OVER (PARTITION BY code ORDER BY price_date) AS c120,
         AVG(av) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS vb,
         COUNT(*) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS np
  FROM px
), b AS (
  SELECT /*+ MATERIALIZE */ code, s33, n, price_date AS d, pd, pd6, buy,
         CASE WHEN ret >= 0.05 AND vb > 0 AND av >= 2 * vb THEN 1 ELSE 0 END AS hit,
         c60, c20 / ac - 1 AS r20, c60 / ac - 1 AS r60, c120 / ac - 1 AS r120
  FROM w WHERE np = 20 AND price_date BETWEEN DATE '2023-11-01' AND DATE '2026-10-16'
), m AS (   -- 同じ日を起点にした全銘柄の真ん中
  SELECT d, MEDIAN(r20) AS m20, MEDIAN(r60) AS m60, MEDIAN(r120) AS m120 FROM b WHERE r120 IS NOT NULL GROUP BY d
), ev AS (  -- 急騰の日。peers = 同じ日に急騰した同じ業種のほかの銘柄の数
  SELECT /*+ MATERIALIZE */ b.*, COUNT(*) OVER (PARTITION BY s33, d) - 1 AS peers FROM b WHERE hit = 1
), fs AS (
  SELECT code, disc_date AS dd, disc_time AS tm, disc_no,
         CASE WHEN doc_type LIKE '%FinancialStatements%' THEN 1 ELSE 0 END AS st
  FROM financial_summary WHERE disc_date >= DATE '2023-10-01'
), y0 AS (
  SELECT code, disc_no, disc_date, disc_time,
         CASE WHEN sales_up IS NULL OR op_up IS NULL THEN NULL WHEN sales_up = 1 AND op_up = 1 THEN 1 ELSE 0 END AS g
  FROM v_earn_yoy WHERE disc_date >= DATE '2023-05-01'
), yy AS (  -- g = 増収増益、pg = 一つ前の短信も増収増益
  SELECT code, disc_no, g, LAG(g) OVER (PARTITION BY code ORDER BY disc_date, disc_time, disc_no) AS pg FROM y0
), fu AS (
  SELECT code, disc_date AS dd, disc_time AS tm FROM v_earn_forecast_change
  WHERE disc_date >= DATE '2023-10-01' AND op_dir = 'UP'
), f0 AS (  -- win = 前の営業日の15:00以降から、当日の15:30より前までに出た開示
  SELECT e.code, e.d, f.st, yy.g, yy.pg,
         CASE WHEN f.dd = e.d OR f.dd > e.pd OR (f.dd = e.pd AND f.tm >= '15:00') THEN 1 ELSE 0 END AS win
  FROM ev e
  JOIN fs f ON f.code = e.code AND f.dd BETWEEN e.pd6 AND e.d AND NOT (f.dd = e.d AND f.tm >= '15:30')
  LEFT JOIN yy ON yy.code = f.code AND yy.disc_no = f.disc_no
), f1 AS (
  SELECT code, d, MAX(win) AS hit, MAX(win * st) AS hit_st, 1 AS near,
         MAX(CASE WHEN win = 1 THEN g END) AS g, MAX(CASE WHEN win = 1 THEN g * NVL(pg, 0) END) AS g2
  FROM f0 GROUP BY code, d
), f2 AS (
  SELECT DISTINCT e.code, e.d FROM ev e
  JOIN fu f ON f.code = e.code AND ((f.dd = e.d AND f.tm < '15:30')
       OR (f.dd < e.d AND f.dd >= e.pd AND (f.dd > e.pd OR f.tm >= '15:00')))
), lv AS (
  SELECT DISTINCT e.code, e.d FROM ev e
  JOIN large_volume_shareholder l ON l.code = e.code AND l.sub_date BETWEEN e.pd AND e.d
), tp AS (
  SELECT price_date AS d, close_price / LAG(close_price) OVER (ORDER BY price_date) - 1 AS tr
  FROM topix_price_daily WHERE price_date >= DATE '2023-10-01'
), c AS (
  SELECT /*+ MATERIALIZE */ e.*, m.m20, m.m60, m.m120,
         CASE WHEN f2.code IS NOT NULL THEN 'A 上方修正'
              WHEN f1.hit_st = 1 THEN 'B 決算短信'
              WHEN f1.hit = 1 THEN 'C ほかの修正'
              WHEN f1.near = 1 THEN 'D 1〜5営業日前に決算・修正'
              WHEN lv.code IS NOT NULL THEN 'E 大量保有報告'
              WHEN tp.tr >= 0.02 THEN 'F TOPIXが+2%以上'
              WHEN e.peers >= 5 THEN 'G 同じ業種で6銘柄以上'
              ELSE 'H どれにも当たらない' END AS cat,
         CASE WHEN f2.code IS NOT NULL OR f1.hit_st = 1 THEN
              CASE WHEN NVL(f1.hit_st, 0) = 0 THEN '4 短信なし' WHEN f1.g IS NULL THEN '3 比べられない'
                   WHEN f1.g2 = 1 THEN '1a 増収増益(前回も)' WHEN f1.g = 1 THEN '1b 増収増益(前回は違う)'
                   ELSE '2 増収増益でない' END ELSE '-' END AS sub
  FROM ev e
  JOIN m ON m.d = e.d
  LEFT JOIN f1 ON f1.code = e.code AND f1.d = e.d
  LEFT JOIN f2 ON f2.code = e.code AND f2.d = e.d
  LEFT JOIN lv ON lv.code = e.code AND lv.d = e.d
  LEFT JOIN tp ON tp.d = e.d
  WHERE e.r120 IS NOT NULL
), p AS (
  SELECT c.code, c.d, c.pd, c.r60 - c.m60 AS x60, c.r60, c.r120, q.turnover_value AS tv, q.close_price AS cl, q.upper_limit AS ul,
         CASE WHEN c.r60 - c.m60 >= 0.2 THEN 'UP' WHEN c.r60 - c.m60 <= -0.2 THEN 'DOWN' END AS grp,
         TO_CHAR(c.d, 'YYYY') || CASE WHEN TO_CHAR(c.d, 'MM') <= '06' THEN 'H1' ELSE 'H2' END AS hy
  FROM c JOIN equity_price_daily q ON q.code = c.code AND q.price_date = c.d
  WHERE c.cat LIKE 'H%' AND c.d BETWEEN DATE '2025-01-01' AND DATE '2026-06-30' AND q.turnover_value >= 1e8
), k AS (
  SELECT p.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ORA_HASH(code || TO_CHAR(d, 'YYYYMMDD'), 1000000, 27)) AS rc
  FROM p WHERE grp IS NOT NULL
), z AS (
  SELECT k.*, ROW_NUMBER() OVER (PARTITION BY grp, hy ORDER BY ORA_HASH(code || TO_CHAR(d, 'YYYYMMDD'), 1000000, 2026)) AS rs,
         COUNT(*) OVER (PARTITION BY grp) AS pool
  FROM k WHERE rc = 1
), pick AS (
  SELECT z.* FROM z WHERE rs <= CASE WHEN hy = '2026H1' THEN 6 ELSE 7 END
)
SELECT ROW_NUMBER() OVER (ORDER BY ORA_HASH(p.code || 'x', 1000000, 5)) AS no, p.code, t.co_name, t.sn, TO_CHAR(p.d, 'YYYY-MM-DD') AS d, ROUND(p.tv / 1e8, 1) AS oku, p.grp, ROUND(p.r60 * 100, 1) AS r60, ROUND(p.x60 * 100, 1) AS x60, ROUND(p.r120 * 100, 1) AS r120, p.pool
FROM pick p JOIN tgt t ON t.code = p.code
ORDER BY 1
