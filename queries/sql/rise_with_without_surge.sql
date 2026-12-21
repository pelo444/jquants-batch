-- +15%に届いた値上がりは、途中に出来高の急騰があったか、なかったか(2026-12-21)
-- PELO の問い: 値が戻るときには出来高の急騰がなく、じわじわ戻っていくのか。
--   claude/volume_surge_overhead.md は急騰の日から始めたので、急騰をともなわずに上がった例が入っていない。
--   ここでは上がった側から数える。
--
-- 対象   : 株式(equity_master の sector33_code <> '9999')。上場廃止の銘柄も含む。分割調整(値段は掛け、出来高は割る)
-- 起点(表59-2): 2017-02-01以降で、直前20営業日の出来高がそろった日を、銘柄ごとに最初の日から61営業日おきに取る
--          (同じ銘柄の起点が60営業日以内に重ならないようにする。全日を起点にして重なりを除いた形)
-- その後 : 起点の翌営業日の始値で買い、60営業日の終値で +15% に先に届いたら WIN、−8% に先に届いたら LOSS、
--          どちらもなければ EXP(理想の売買の定義と同じ)
-- 急騰の日(表59-1): 出来高が直前20営業日(その日を含まない)平均の2倍以上、かつ終値が前日比+5%以上
--          (volume_surge_overhead.sql のきっかけの日と同じ線)
-- WIN を分ける: 買った日〜+15%に届いた日に急騰の日が1日でもあれば SURGE、なければ NOSURGE
-- 測るもの(WIN のみ):
--   wdays   買った日〜+15%に届いた日の営業日数
--   bv      その間の出来高の合計 ÷ 起点の日までの20営業日の平均出来高(日分)
--   maxr    その間の1日の出来高の最大 ÷ 起点の日までの20営業日の平均出来高(倍)
--   ob      起点の日の時点の、上に待っていた売り(overhead15 と同じ数え方。起点の日の終値より上〜+15%、6か月、日分)
--
-- CLAUDE_RO の run_select(120秒)に収めるため、銘柄コードで区切って流し、結果を足す(下の code の条件を差し替える)
--   (10000〜30000, 30000〜35000, 35000〜40000, 40000〜50000, 50000〜60000, 60000〜70000, 70000〜80000, 80000〜 の8個。1回10〜35秒)
-- 結果の記録: claude/volume_surge_overhead.md の続き(プロジェクト資料)
WITH px AS (
 SELECT p.code, p.price_date AS d,
  ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date) AS n,
  NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date
          ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)), 1) AS f,
  p.open_price, p.high_price, p.low_price, p.close_price, p.volume
 FROM equity_price_daily p
 WHERE p.close_price > 0 AND p.open_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
   AND p.code >= '30000' AND p.code < '35000'
), a AS (
 SELECT code, d, n, open_price * f AS o, high_price * f AS h, low_price * f AS l, close_price * f AS c,
        NVL(volume, 0) / f AS v
 FROM px
), b AS (
 SELECT a.*,
  AVG(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS v20p,
  COUNT(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) AS c20p,
  AVG(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) AS v20c,
  LAG(c) OVER (PARTITION BY code ORDER BY n) AS cprev,
  MAX(n) OVER (PARTITION BY code) AS nmax
 FROM a
), b2 AS (
 SELECT b.*,
  CASE WHEN c20p = 20 AND v20p > 0 AND v >= 2 * v20p AND c >= cprev * 1.05 THEN 1 ELSE 0 END AS surge,
  MIN(CASE WHEN d >= DATE '2017-02-01' AND c20p = 20 THEN n END) OVER (PARTITION BY code) AS nfirst
 FROM b
), st AS (
 SELECT code, n AS n0, d AS d0, c AS c0, v20c FROM b2
 WHERE n >= nfirst AND MOD(n - nfirst, 61) = 0 AND n + 60 <= nmax AND v20c > 0
), fw AS (
 SELECT s.code, s.n0, f.n - s.n0 - 1 AS k, f.c / en.o AS rel, f.v, f.surge
 FROM st s
 JOIN b2 en ON en.code = s.code AND en.n = s.n0 + 1
 JOIN b2 f ON f.code = s.code AND f.n BETWEEN s.n0 + 1 AND s.n0 + 60
), res AS (
 SELECT code, n0,
  MIN(CASE WHEN rel >= 1.15 THEN k END) AS kw,
  MIN(CASE WHEN rel <= 0.92 THEN k END) AS kl
 FROM fw GROUP BY code, n0
), r2 AS (
 SELECT code, n0, kw,
  CASE WHEN kw IS NOT NULL AND (kl IS NULL OR kw < kl) THEN 'WIN'
       WHEN kl IS NOT NULL THEN 'LOSS' ELSE 'EXP' END AS outcome
 FROM res
), win AS (
 SELECT r.code, r.n0, r.kw, s.v20c, s.d0, s.c0,
  SUM(f.v) AS vsum, MAX(f.v) AS vmax, MAX(f.surge) AS has_surge
 FROM r2 r
 JOIN st s ON s.code = r.code AND s.n0 = r.n0
 JOIN fw f ON f.code = r.code AND f.n0 = r.n0 AND f.k <= r.kw
 WHERE r.outcome = 'WIN'
 GROUP BY r.code, r.n0, r.kw, s.v20c, s.d0, s.c0
), wob AS (
 SELECT w.code, w.n0,
  SUM(CASE
        WHEN a.h > a.l THEN a.v * GREATEST(0, LEAST(a.h, w.c0 * 1.15) - GREATEST(a.l, w.c0)) / (a.h - a.l)
        WHEN a.l > w.c0 AND a.l <= w.c0 * 1.15 THEN a.v
        ELSE 0 END) / MAX(w.v20c) AS ob
 FROM win w JOIN a ON a.code = w.code AND a.d > ADD_MONTHS(w.d0, -6) AND a.d <= w.d0
 GROUP BY w.code, w.n0
), j AS (
 SELECT w.code, w.n0,
  CASE WHEN w.has_surge = 1 THEN 'WIN_SURGE' ELSE 'WIN_NOSURGE' END AS cls,
  w.kw + 1 AS wdays, w.vsum / w.v20c AS bv, w.vmax / w.v20c AS maxr, o.ob
 FROM win w JOIN wob o ON o.code = w.code AND o.n0 = w.n0
 UNION ALL
 SELECT code, n0, outcome, NULL, NULL, NULL, NULL FROM r2 WHERE outcome <> 'WIN'
)
SELECT cls,
 CASE WHEN ob IS NULL THEN '-' WHEN ob <= 0 THEN 'a 0日' WHEN ob <= 2 THEN 'b 〜2日' WHEN ob <= 5 THEN 'c 〜5日'
      WHEN ob <= 10 THEN 'd 〜10日' WHEN ob <= 20 THEN 'e 〜20日' WHEN ob <= 40 THEN 'f 〜40日' ELSE 'g 40日超' END AS ob_b,
 COUNT(*) AS n,
 SUM(wdays) AS s_wdays,
 ROUND(SUM(bv), 1) AS s_bv,
 ROUND(SUM(maxr), 1) AS s_maxr,
 COUNT(CASE WHEN wdays <= 10 THEN 1 END) AS wd10,
 COUNT(CASE WHEN wdays > 10 AND wdays <= 20 THEN 1 END) AS wd20,
 COUNT(CASE WHEN wdays > 20 AND wdays <= 40 THEN 1 END) AS wd40,
 COUNT(CASE WHEN wdays > 40 THEN 1 END) AS wd60,
 COUNT(CASE WHEN bv <= 20 THEN 1 END) AS bv20,
 COUNT(CASE WHEN bv > 20 AND bv <= 40 THEN 1 END) AS bv40,
 COUNT(CASE WHEN bv > 40 AND bv <= 80 THEN 1 END) AS bv80,
 COUNT(CASE WHEN bv > 80 THEN 1 END) AS bv80o,
 COUNT(CASE WHEN maxr < 2 THEN 1 END) AS mr2,
 COUNT(CASE WHEN maxr >= 2 AND maxr < 3 THEN 1 END) AS mr3,
 COUNT(CASE WHEN maxr >= 3 THEN 1 END) AS mr3o
FROM j
GROUP BY cls,
 CASE WHEN ob IS NULL THEN '-' WHEN ob <= 0 THEN 'a 0日' WHEN ob <= 2 THEN 'b 〜2日' WHEN ob <= 5 THEN 'c 〜5日'
      WHEN ob <= 10 THEN 'd 〜10日' WHEN ob <= 20 THEN 'e 〜20日' WHEN ob <= 40 THEN 'f 〜40日' ELSE 'g 40日超' END
ORDER BY 1, 2
