-- ふるい overhead15: +15%までの上に出来高が少ない(戻り売りが少ない)
-- src/screenDaily.js が判定日 :d('YYYY-MM-DD')を渡して実行し、結果を SCREEN_DAILY に入れる。
--
-- 考え方: 今の値段より上で売買した人は含み損を抱えていて、値段がそこまで戻ると売りが出やすい(戻り売り)。
--   利確+15%までの道のりに、その売りがどれだけ残っているかを、ふだんの出来高の何日分かで測る(2026-12-20 PELO)。
--
-- 対象   : いま上場している株式(equity_master の sector33_code <> '9999' かつ delisted_flag = 'N')。全銘柄に1行
-- 株価・出来高: 判定日の株数の基準に分割調整する(値段は adj_factor を掛け、出来高は割る)
-- 期間   : 判定日の6か月前の翌日〜判定日の日足
-- 上の出来高: 各日の出来高を、その日の安値〜高値に均等に配り(個別チャートの価格帯別出来高と同じ近似)、
--          判定日の終値より上 〜 終値の+15% の範囲に入った分を足したもの。
--          安値 = 高値 の日は、その値段が範囲に入っていれば全部を数える
-- ふだんの出来高: 判定日までの直近20営業日(その銘柄の株価のある日)の出来高の平均
-- val_num  : 上の出来高 ÷ ふだんの出来高(日分)
-- 当てはまる(Y): 上の出来高が8日分以下(2026-12-22 PELO。5日分から変更。残る銘柄が500以内に収まる線)。判定日の株価がない・ふだんの出来高が0の銘柄は N
-- val_text : 上の出来高とふだんの出来高(株)、6か月の高値(終値)までの距離
-- since_date: 出さない(screenDaily.js が前の判定日から引き継ぐ)
WITH eq AS (
 SELECT code FROM equity_master WHERE sector33_code <> '9999' AND delisted_flag = 'N'
), px AS (
 SELECT p.code, p.price_date AS dt, p.high_price, p.low_price, p.close_price, p.volume,
  NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date
          ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)), 1) AS f,
  ROW_NUMBER() OVER (PARTITION BY p.code ORDER BY p.price_date DESC) AS rn
 FROM equity_price_daily p
 WHERE p.price_date > ADD_MONTHS(TO_DATE(:d, 'YYYY-MM-DD'), -6)
   AND p.price_date <= TO_DATE(:d, 'YYYY-MM-DD')
   AND p.close_price > 0
   AND p.code IN (SELECT code FROM eq)
), a AS (
 SELECT code, dt, rn, high_price * f AS h, low_price * f AS l, close_price * f AS c,
        CASE WHEN f > 0 THEN NVL(volume, 0) / f ELSE 0 END AS v
 FROM px
), cur AS (
 SELECT a.code, a.c AS c0, a.dt AS d0 FROM a WHERE a.rn = 1
), avg20 AS (
 SELECT code, AVG(v) AS v20 FROM a WHERE rn <= 20 GROUP BY code
), ov AS (
 SELECT a.code,
  SUM(CASE
        WHEN a.h > a.l THEN a.v * GREATEST(0, LEAST(a.h, cur.c0 * 1.15) - GREATEST(a.l, cur.c0)) / (a.h - a.l)
        WHEN a.l > cur.c0 AND a.l <= cur.c0 * 1.15 THEN a.v
        ELSE 0 END) AS vol_above,
  MAX(a.c) AS cmax6
 FROM a JOIN cur ON cur.code = a.code
 GROUP BY a.code
), j AS (
 SELECT e.code, cur.c0, cur.d0, avg20.v20, ov.vol_above, ov.cmax6,
  CASE WHEN avg20.v20 > 0 THEN ov.vol_above / avg20.v20 END AS days_above
 FROM eq e
 LEFT JOIN cur ON cur.code = e.code
 LEFT JOIN avg20 ON avg20.code = e.code
 LEFT JOIN ov ON ov.code = e.code
)
SELECT code,
 CASE WHEN d0 = TO_DATE(:d, 'YYYY-MM-DD') AND days_above IS NOT NULL AND days_above <= 8 THEN 'Y' ELSE 'N' END AS passed,
 ROUND(days_above, 1) AS val_num,
 CASE WHEN c0 IS NULL THEN '6か月の株価なし'
      ELSE '上の出来高 ' || TO_CHAR(ROUND(vol_above), 'FM999,999,999,990') || '株 / 20日平均 '
        || TO_CHAR(ROUND(v20), 'FM999,999,999,990') || '株 / 6か月の高値まで '
        || CASE WHEN cmax6 > c0 THEN '+' || TO_CHAR(ROUND((cmax6 / c0 - 1) * 100, 1), 'FM99990.0') || '%' ELSE '0%(6か月の高値)' END
        || CASE WHEN d0 < TO_DATE(:d, 'YYYY-MM-DD') THEN ' / 最後の株価 ' || TO_CHAR(d0, 'YYYY-MM-DD') END
 END AS val_text,
 CAST(NULL AS DATE) AS since_date
FROM j
