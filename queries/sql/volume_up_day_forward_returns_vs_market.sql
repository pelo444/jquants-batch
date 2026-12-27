-- 出来高が増えて株価も上げた日の、その後 20・60・120 営業日を、相場全体の上げ下げと並べる(調べたいこと 1-1)
--
-- 当たった日の条件・対象・期間は volume_up_day_forward_returns_120d.sql と同じ。120 営業日後の終値がある回だけ
-- TOPIX             : 1回ごとに、当たった日から h 営業日後までの同じ日どうしの騰落率(配当を含まない)
-- 同じ日のふつうの銘柄 : 同じ日を起点にした全銘柄(当たった銘柄も含む)の真ん中の値と、上で終わった割合
-- 列: up=上で終わった割合 / base_up=ふつうの銘柄の上で終わった割合 / beat_base=ふつうの銘柄の真ん中を上回った割合
--     beat_topix=TOPIXを上回った割合 / med_ex_*=差の真ん中の値 / *_topix_up, *_topix_dn=その間にTOPIXが上げた回・下げた回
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
), w AS (
  SELECT px.*, ac / LAG(ac) OVER (PARTITION BY code ORDER BY price_date) - 1 AS ret,
    AVG(av) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS vb,
    COUNT(*) OVER (PARTITION BY code ORDER BY price_date ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS np,
    LEAD(ac, 20) OVER (PARTITION BY code ORDER BY price_date) AS c20, LEAD(price_date, 20) OVER (PARTITION BY code ORDER BY price_date) AS d20,
    LEAD(ac, 60) OVER (PARTITION BY code ORDER BY price_date) AS c60, LEAD(price_date, 60) OVER (PARTITION BY code ORDER BY price_date) AS d60,
    LEAD(ac, 120) OVER (PARTITION BY code ORDER BY price_date) AS c120, LEAD(price_date, 120) OVER (PARTITION BY code ORDER BY price_date) AS d120
  FROM px
), b AS (
  SELECT code, price_date, ac, ret, av, vb, d20, d60, d120,
         c20 / ac - 1 AS r20, c60 / ac - 1 AS r60, c120 / ac - 1 AS r120
  FROM w
  WHERE c120 IS NOT NULL AND np = 20 AND price_date BETWEEN DATE '2023-11-01' AND DATE '2026-10-16'
), m AS (
  SELECT price_date,
         MEDIAN(r20) AS m20, AVG(CASE WHEN r20 > 0 THEN 1 ELSE 0 END) AS u20,
         MEDIAN(r60) AS m60, AVG(CASE WHEN r60 > 0 THEN 1 ELSE 0 END) AS u60,
         MEDIAN(r120) AS m120, AVG(CASE WHEN r120 > 0 THEN 1 ELSE 0 END) AS u120
  FROM b GROUP BY price_date
), e AS (
  SELECT b.*, t0.close_price AS t0, t1.close_price AS t20, t2.close_price AS t60, t3.close_price AS t120,
         m.m20, m.m60, m.m120, m.u20, m.u60, m.u120
  FROM b
  JOIN m ON m.price_date = b.price_date
  JOIN topix_price_daily t0 ON t0.price_date = b.price_date
  LEFT JOIN topix_price_daily t1 ON t1.price_date = b.d20
  LEFT JOIN topix_price_daily t2 ON t2.price_date = b.d60
  LEFT JOIN topix_price_daily t3 ON t3.price_date = b.d120
  WHERE ret >= 0.05 AND vb > 0 AND av >= 2 * vb
), u AS (
  SELECT 20 AS h, price_date, r20 AS rr, t20 / t0 - 1 AS tp, m20 AS md, u20 AS us FROM e
  UNION ALL SELECT 60 AS h, price_date, r60 AS rr, t60 / t0 - 1 AS tp, m60 AS md, u60 AS us FROM e
  UNION ALL SELECT 120 AS h, price_date, r120 AS rr, t120 / t0 - 1 AS tp, m120 AS md, u120 AS us FROM e
)
SELECT NVL(TO_CHAR(price_date, 'YYYY'), 'ALL') AS yr, h, COUNT(*) AS n,
       ROUND(MEDIAN(rr) * 100, 1) AS med, ROUND(AVG(CASE WHEN rr > 0 THEN 1 ELSE 0 END) * 100, 1) AS up,
       ROUND(AVG(tp) * 100, 1) AS topix_avg, ROUND(MEDIAN(rr - tp) * 100, 1) AS med_ex_topix,
       ROUND(AVG(CASE WHEN rr > tp THEN 1 ELSE 0 END) * 100, 1) AS beat_topix,
       ROUND(AVG(us) * 100, 1) AS base_up, ROUND(AVG(md) * 100, 1) AS base_med,
       ROUND(MEDIAN(rr - md) * 100, 1) AS med_ex_base,
       ROUND(AVG(CASE WHEN rr > md THEN 1 ELSE 0 END) * 100, 1) AS beat_base,
       ROUND(AVG(CASE WHEN tp > 0 AND rr > 0 THEN 1 WHEN tp > 0 THEN 0 END) * 100, 1) AS up_topix_up,
       ROUND(AVG(CASE WHEN tp > 0 THEN us END) * 100, 1) AS base_up_topix_up,
       ROUND(AVG(CASE WHEN tp <= 0 AND rr > 0 THEN 1 WHEN tp <= 0 THEN 0 END) * 100, 1) AS up_topix_dn,
       ROUND(AVG(CASE WHEN tp <= 0 THEN us END) * 100, 1) AS base_up_topix_dn,
       COUNT(CASE WHEN tp > 0 THEN 1 END) AS n_topix_up, COUNT(CASE WHEN tp <= 0 THEN 1 END) AS n_topix_dn
FROM u
GROUP BY GROUPING SETS ((h), (TO_CHAR(price_date, 'YYYY'), h))
ORDER BY 2, 1
