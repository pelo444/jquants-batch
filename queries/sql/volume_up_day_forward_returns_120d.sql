-- 出来高が増えて株価も上げた日の、その後 5・10・20・60・120 営業日の値動きを集計する(調べたいこと 1-1)
--
-- 条件に当たった日(ev): 出来高が直前 20 営業日平均の 2 倍以上、かつ終値が前日比 +5% 以上。2023-11-01〜2026-10-16
-- 基準             : 条件に当たった日の終値(分割調整済み)
-- 対象             : プライム・スタンダード・グロース
-- 数え方           : 同じ銘柄が続けて当たった日も 1 日ずつ別に数える
-- g                : そろえた回 = 120 営業日後の終値がある回だけ。どの期間も同じ回を見る
--                    全部の回   = 期間ごとに、その日数後の終値がある回をすべて使う
-- av(平均)         : ビート・ホールディングス(93990)の 2024-03-15 以前は、併合の未反映なので外す
-- mlo / mhi        : 期間の途中で一番安かった終値 / 一番高かった終値の、真ん中の値(20 営業日以上だけ)
-- 実行時間の目安: 約 45 秒
WITH tgt AS (
  SELECT code FROM equity_master WHERE market_name IN ('プライム', 'スタンダード', 'グロース')
), px AS (
  SELECT p.code, p.price_date,
         p.close_price * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date DESC
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 1) AS ac,
         p.volume / NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date DESC
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)), 1) AS av
  FROM equity_price_daily p JOIN tgt ON tgt.code = p.code
  WHERE p.price_date >= DATE '2023-11-01' - 60 AND p.close_price IS NOT NULL AND p.adj_factor > 0
), r AS (
  SELECT px.*, ac / LAG(ac) OVER (PARTITION BY code ORDER BY price_date) - 1 AS ret FROM px
), w AS (
  SELECT r.*,
    AVG(av) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS vb,
    COUNT(*) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS np,
    LEAD(ac, 5) OVER (PARTITION BY code ORDER BY price_date) AS c5,
    LEAD(ac, 10) OVER (PARTITION BY code ORDER BY price_date) AS c10,
    LEAD(ac, 20) OVER (PARTITION BY code ORDER BY price_date) AS c20,
    LEAD(ac, 60) OVER (PARTITION BY code ORDER BY price_date) AS c60,
    LEAD(ac, 120) OVER (PARTITION BY code ORDER BY price_date) AS c120,
    MIN(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 20 FOLLOWING) AS l20,
    MIN(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 60 FOLLOWING) AS l60,
    MIN(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 120 FOLLOWING) AS l120,
    MAX(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 20 FOLLOWING) AS h20,
    MAX(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 60 FOLLOWING) AS h60,
    MAX(ac) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 1 FOLLOWING AND 120 FOLLOWING) AS h120
  FROM r
), ev AS (
  SELECT * FROM w
  WHERE np = 20 AND price_date BETWEEN DATE '2023-11-01' AND DATE '2026-10-16'
    AND ret >= 0.05 AND vb > 0 AND av >= 2 * vb
), u AS (
  SELECT 5 AS h, code, price_date, c120, c5 / ac - 1 AS rr, NULL AS lo, NULL AS hi FROM ev
  UNION ALL SELECT 10 AS h, code, price_date, c120, c10 / ac - 1 AS rr, NULL AS lo, NULL AS hi FROM ev
  UNION ALL SELECT 20 AS h, code, price_date, c120, c20 / ac - 1 AS rr, l20 / ac - 1 AS lo, h20 / ac - 1 AS hi FROM ev
  UNION ALL SELECT 60 AS h, code, price_date, c120, c60 / ac - 1 AS rr, l60 / ac - 1 AS lo, h60 / ac - 1 AS hi FROM ev
  UNION ALL SELECT 120 AS h, code, price_date, c120, c120 / ac - 1 AS rr, l120 / ac - 1 AS lo, h120 / ac - 1 AS hi FROM ev
), s AS (
  SELECT 'そろえた回' AS g, u.* FROM u WHERE c120 IS NOT NULL
  UNION ALL SELECT '全部の回', u.* FROM u WHERE rr IS NOT NULL
)
SELECT g, NVL(TO_CHAR(price_date, 'YYYY'), 'ALL') AS yr, h, COUNT(*) AS n, COUNT(DISTINCT code) AS codes,
       TO_CHAR(MAX(price_date), 'YYYY-MM-DD') AS last_d,
       ROUND(MEDIAN(rr) * 100, 1) AS med,
       ROUND(PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY rr) * 100, 1) AS p25,
       ROUND(PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY rr) * 100, 1) AS p75,
       ROUND(AVG(CASE WHEN rr > 0 THEN 1 ELSE 0 END) * 100, 1) AS up,
       ROUND(AVG(CASE WHEN code = '93990' AND price_date <= DATE '2024-03-15' THEN NULL ELSE rr END) * 100, 1) AS av,
       ROUND(MEDIAN(lo) * 100, 1) AS mlo, ROUND(MEDIAN(hi) * 100, 1) AS mhi
FROM s
GROUP BY g, GROUPING SETS ((h), (TO_CHAR(price_date, 'YYYY'), h))
ORDER BY 1, 2, 3
