-- 出来高をともなう値上がりのあと、上昇に転じたか。そのとき上に待っていた売り(戻り売り)と、抜けたときの出来高(2026-12-21)
-- PELO の問い: 出来高が急増して値上がりした銘柄は、多くがそのあと下がっていた。上昇に転じた例はどのくらいあり、
--   あったとしたら、上に待っていた売り(買残・戻り売り)をどのくらいの出来高で突き抜けていたのか。
--
-- 対象   : 株式(equity_master の sector33_code <> '9999')。上場廃止の銘柄も含む。2016-08-01 以降の日足
-- 株価・出来高: 分割調整(値段は後ろの adj_factor の積を掛け、出来高は割る)
-- きっかけの日(表52-1): 出来高が直前20営業日(その日を含まない)の平均の2倍以上、かつ終値が前日の終値の+5%以上。
--          直前20営業日がそろっていること、2017-02-01以降、その後60営業日の株価があること
-- 同じ銘柄の重なり(表52-3): 数えたきっかけの日から60営業日以内のきっかけは数えない(MATCH_RECOGNIZE で前から順に)
-- その後(表52-2、理想の売買の定義 claude/ideal_move_definition.md と同じ): きっかけの翌営業日の始値で買い、
--          その後60営業日の終値で、+15%以上に先に届いたら WIN、−8%以下に先に届いたら LOSS、どちらもなければ EXP
-- 待っていた売り(ob_days): きっかけの前日の時点で、overhead15 と同じ数え方。前日の6か月前の翌日〜前日の日足で、
--          各日の出来高を安値〜高値に均等に配り、前日の終値より上〜+15% に入った分を足して、
--          直前20営業日の平均出来高で割ったもの(日分)
-- 抜けたときの出来高(bv_days、WIN だけ): きっかけの日から +15% に届いた日までの出来高の合計 ÷ 直前20営業日の平均出来高
-- win_days: きっかけの翌営業日(買った日)から +15% に届いた日までの営業日数
--
-- CLAUDE_RO の run_select(120秒)に収めるため、銘柄コードで区切って流し、結果を足す
--   (〜25000, 25000〜30000, 30000〜40000, 40000〜50000, 50000〜60000, 60000〜65000, 65000〜70000,
--    70000〜80000, 80000〜90000, 90000〜 の10個。下の code の条件を差し替える。1回20〜70秒)
-- 結果の記録: claude/volume_surge_overhead.md(プロジェクト資料)
WITH px AS (
 SELECT p.code, p.price_date AS d,
  ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date) AS n,
  NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date
          ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)), 1) AS f,
  p.open_price, p.high_price, p.low_price, p.close_price, p.volume
 FROM equity_price_daily p
 WHERE p.close_price > 0 AND p.open_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
   AND p.code >= '30000' AND p.code < '40000'
), a AS (
 SELECT code, d, n, open_price * f AS o, high_price * f AS h, low_price * f AS l, close_price * f AS c,
        NVL(volume, 0) / f AS v
 FROM px
), b AS (
 SELECT a.*,
  AVG(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS v20,
  COUNT(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS c20,
  LAG(c) OVER (PARTITION BY code ORDER BY n) AS cprev,
  LAG(d) OVER (PARTITION BY code ORDER BY n) AS dprev,
  MAX(n) OVER (PARTITION BY code) AS nmax
 FROM a
), ev0 AS (
 SELECT code, n, d, dprev, cprev, v20 FROM b
 WHERE c20 = 20 AND v20 > 0 AND v >= 2 * v20 AND c >= cprev * 1.05
   AND d >= DATE '2017-02-01' AND n + 60 <= nmax
), ev AS (
 SELECT * FROM ev0
 MATCH_RECOGNIZE (
  PARTITION BY code ORDER BY n
  MEASURES FIRST(s.n) AS n0, FIRST(s.d) AS d0, FIRST(s.dprev) AS dp, FIRST(s.cprev) AS cp, FIRST(s.v20) AS v20
  ONE ROW PER MATCH
  PATTERN (s t*)
  DEFINE t AS t.n - FIRST(s.n) <= 60
 )
), ov AS (
 SELECT e.code, e.n0,
  SUM(CASE
        WHEN a.h > a.l THEN a.v * GREATEST(0, LEAST(a.h, e.cp * 1.15) - GREATEST(a.l, e.cp)) / (a.h - a.l)
        WHEN a.l > e.cp AND a.l <= e.cp * 1.15 THEN a.v
        ELSE 0 END) / MAX(e.v20) AS ob_days
 FROM ev e JOIN a ON a.code = e.code AND a.d > ADD_MONTHS(e.dp, -6) AND a.d <= e.dp
 GROUP BY e.code, e.n0
), fw AS (
 SELECT e.code, e.n0, f.n - e.n0 - 1 AS k, f.c / en.o AS rel, f.v,
  SUM(f.v) OVER (PARTITION BY e.code, e.n0 ORDER BY f.n) AS cumv_after
 FROM ev e
 JOIN a en ON en.code = e.code AND en.n = e.n0 + 1
 JOIN a f ON f.code = e.code AND f.n BETWEEN e.n0 + 1 AND e.n0 + 60
), res AS (
 SELECT code, n0,
  MIN(CASE WHEN rel >= 1.15 THEN k END) AS kw,
  MIN(CASE WHEN rel <= 0.92 THEN k END) AS kl
 FROM fw GROUP BY code, n0
), r2 AS (
 SELECT r.code, r.n0,
  CASE WHEN r.kw IS NOT NULL AND (r.kl IS NULL OR r.kw < r.kl) THEN 'WIN'
       WHEN r.kl IS NOT NULL THEN 'LOSS' ELSE 'EXP' END AS outcome,
  r.kw
 FROM res r
), j AS (
 SELECT r2.code, r2.n0, r2.outcome, r2.kw, ov.ob_days,
  CASE WHEN r2.outcome = 'WIN'
       THEN (a0.v + (SELECT MAX(fw.cumv_after) FROM fw WHERE fw.code = r2.code AND fw.n0 = r2.n0 AND fw.k = r2.kw)) / e.v20 END AS bv_days
 FROM r2
 JOIN ev e ON e.code = r2.code AND e.n0 = r2.n0
 JOIN ov ON ov.code = r2.code AND ov.n0 = r2.n0
 JOIN a a0 ON a0.code = r2.code AND a0.n = r2.n0
)
SELECT
 CASE WHEN ob_days <= 0 THEN 'a 0日' WHEN ob_days <= 2 THEN 'b 〜2日' WHEN ob_days <= 5 THEN 'c 〜5日'
      WHEN ob_days <= 10 THEN 'd 〜10日' WHEN ob_days <= 20 THEN 'e 〜20日' WHEN ob_days <= 40 THEN 'f 〜40日'
      ELSE 'g 40日超' END AS ob_b,
 COUNT(*) AS n,
 COUNT(CASE WHEN outcome = 'WIN' THEN 1 END) AS n_win,
 COUNT(CASE WHEN outcome = 'LOSS' THEN 1 END) AS n_loss,
 COUNT(CASE WHEN outcome = 'EXP' THEN 1 END) AS n_exp,
 ROUND(SUM(CASE WHEN outcome = 'WIN' THEN bv_days END), 1) AS sum_bv,
 SUM(CASE WHEN outcome = 'WIN' THEN kw + 1 END) AS sum_wdays,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days <= 10 THEN 1 END) AS bv_10,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days > 10 AND bv_days <= 20 THEN 1 END) AS bv_20,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days > 20 AND bv_days <= 40 THEN 1 END) AS bv_40,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days > 40 AND bv_days <= 80 THEN 1 END) AS bv_80,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days > 80 THEN 1 END) AS bv_80over,
 COUNT(CASE WHEN outcome = 'WIN' AND bv_days >= ob_days THEN 1 END) AS bv_ge_ob
FROM j
GROUP BY CASE WHEN ob_days <= 0 THEN 'a 0日' WHEN ob_days <= 2 THEN 'b 〜2日' WHEN ob_days <= 5 THEN 'c 〜5日'
      WHEN ob_days <= 10 THEN 'd 〜10日' WHEN ob_days <= 20 THEN 'e 〜20日' WHEN ob_days <= 40 THEN 'f 〜40日'
      ELSE 'g 40日超' END
ORDER BY 1
