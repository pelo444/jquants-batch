-- ふるい ath20: 上場来高値(直近20営業日以内に更新)
-- src/screenDaily.js が判定日 :d('YYYY-MM-DD')を渡して実行し、結果を SCREEN_DAILY に入れる。
--
-- 対象   : いま上場している株式(equity_master の sector33_code <> '9999' かつ delisted_flag = 'N')。全銘柄に1行
-- 株価   : 終値。判定日までの分を、判定日の株数の基準に分割調整する(adj_factor を後ろの日から掛ける)
-- 手元の最高値: 手元の株価(2016-08-01 から)の終値の最大
-- 上場来の扱い(2026-12-20 PELO):
--   ・手元の最初の株価がデータの始まりから10日より後 … 手元の最高値 = 上場来高値
--   ・それより前から上場 … 株探などで見た上場来高値(終値)を EQUITY_ATH_MANUAL(ddl/48)に手で記録したら、それと比べる。
--     記録は1銘柄1回でよい(記録した日の株数の基準の値。その後の分割は adj_factor で換算する)。
--     記録が無いうちは「未確認」として当てはまる側に入れる(掛け合わせて残った銘柄だけ確かめればよいため)
-- 当てはまる(Y): 判定日を含む直近20営業日(株価のある日を全銘柄で数える)の終値の最大が、手元の最高値に届いていて、
--          記録した上場来高値(分割調整後)があれば、手元の最高値がその99.5%以上
--          (記録した値が手元の最高値そのもの、つまり2016年8月以降についた上場来高値でも当てはまるように。0.5%は端数の差の分)
-- val_num  : 判定日の終値の、最高値からの位置(%)。最高値は記録した上場来高値も含めた高いほう
-- val_text : 最高値の日付と値、上場来かどうか(上場来 / 2016-08より前は未確認 / 記録した上場来高値に届いた・届いていない)
-- since_date: 出さない(screenDaily.js が前の判定日から引き継ぐ)
WITH eq AS (
 SELECT code FROM equity_master WHERE sector33_code <> '9999' AND delisted_flag = 'N'
), cal AS (
 SELECT MIN(price_date) AS d20 FROM (
  SELECT DISTINCT price_date FROM equity_price_daily
  WHERE price_date <= TO_DATE(:d, 'YYYY-MM-DD')
  ORDER BY price_date DESC FETCH FIRST 20 ROWS ONLY)
), ds AS (
 SELECT MIN(price_date) AS data_start FROM equity_price_daily
), px AS (
 SELECT p.code, p.price_date AS dt, p.close_price AS raw_c,
  p.close_price * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date
                       ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)), 1) AS c
 FROM equity_price_daily p
 WHERE p.price_date <= TO_DATE(:d, 'YYYY-MM-DD') AND p.close_price > 0
   AND p.code IN (SELECT code FROM eq)
), g AS (
 SELECT px.code, MIN(px.dt) AS d0, MAX(px.c) AS cmax,
  MAX(px.dt) KEEP (DENSE_RANK LAST ORDER BY px.c, px.dt) AS dmax,
  MAX(px.raw_c) KEEP (DENSE_RANK LAST ORDER BY px.c, px.dt) AS raw_cmax,
  MAX(px.c) KEEP (DENSE_RANK LAST ORDER BY px.dt) AS clast,
  MAX(px.dt) AS dlast,
  MAX(CASE WHEN px.dt >= cal.d20 THEN px.c END) AS c20max
 FROM px CROSS JOIN cal
 GROUP BY px.code
), pre AS (
 SELECT h.code,
  h.ath_price * NVL((SELECT EXP(SUM(LN(p.adj_factor))) FROM equity_price_daily p
                     WHERE p.code = h.code AND p.price_date > h.basis_date
                       AND p.price_date <= TO_DATE(:d, 'YYYY-MM-DD')), 1) AS pre_high_adj,
  h.basis_date
 FROM equity_ath_manual h
 WHERE h.basis_date <= TO_DATE(:d, 'YYYY-MM-DD')
), j AS (
 SELECT e.code, g.d0, g.cmax, g.dmax, g.raw_cmax, g.clast, g.dlast, g.c20max, ds.data_start,
  CASE WHEN g.d0 > ds.data_start + 10 THEN 1 ELSE 0 END AS listed_after,
  pre.pre_high_adj, pre.basis_date
 FROM eq e
 CROSS JOIN ds
 LEFT JOIN g ON g.code = e.code
 LEFT JOIN pre ON pre.code = e.code
)
SELECT code,
 CASE WHEN c20max IS NOT NULL AND c20max >= cmax
       AND (listed_after = 1 OR pre_high_adj IS NULL OR cmax >= pre_high_adj * 0.995)
      THEN 'Y' ELSE 'N' END AS passed,
 CASE WHEN clast > 0 THEN ROUND((clast / GREATEST(cmax, NVL(pre_high_adj, 0)) - 1) * 100, 1) END AS val_num,
 CASE WHEN g_missing = 1 THEN '株価なし'
      ELSE '最高値 ' || TO_CHAR(dmax, 'YYYY-MM-DD') || ' ' || TO_CHAR(ROUND(cmax, 1), 'FM999,999,990.0')
        || CASE WHEN listed_after = 1 THEN ' / 上場来(上場 ' || TO_CHAR(d0, 'YYYY-MM-DD') || ')'
                WHEN pre_high_adj IS NULL THEN ' / 2016-08より前は未確認'
                WHEN cmax >= pre_high_adj * 0.995 THEN ' / 上場来(記録した上場来高値 ' || TO_CHAR(ROUND(pre_high_adj, 1), 'FM999,999,990.0') || 'に届いた)'
                ELSE ' / 記録した上場来高値 ' || TO_CHAR(ROUND(pre_high_adj, 1), 'FM999,999,990.0') || 'に届いていない' END
        || CASE WHEN dlast < TO_DATE(:d, 'YYYY-MM-DD') THEN ' / 最後の株価 ' || TO_CHAR(dlast, 'YYYY-MM-DD') END
 END AS val_text,
 CAST(NULL AS DATE) AS since_date
FROM (SELECT j.*, CASE WHEN j.cmax IS NULL THEN 1 ELSE 0 END AS g_missing FROM j)
