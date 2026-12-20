-- ふるい earn_growth2: 直近2回連続増収増益(間に下方修正なし)
-- src/screenDaily.js が判定日 :d('YYYY-MM-DD')を渡して実行し、結果を SCREEN_DAILY に入れる。
--
-- 対象   : いま上場している株式(equity_master の sector33_code <> '9999' かつ delisted_flag = 'N')。全銘柄に1行
-- 決算   : 判定日までに出た決算短信(1Q/2Q/3Q/通期、REIT除く)。同じ期・同じ四半期の訂正は最初の1件
-- 増収増益: 3か月単体(累計の差)の売上高・営業利益が、どちらも前年の同じ四半期より多い(赤字縮小も増益)
-- 当てはまる(Y): 新しい順に2回の決算がどちらも増収増益で、2回前の決算の開示日〜判定日に
--          通期営業利益予想の下方修正(決算短信の中での引き下げを含む)が無い
-- val_num  : 新しい決算から数えて続けて増収増益だった回数(判定日の30か月前からの決算の範囲で数える)
-- val_text : 直近2回の売上・営業利益の前年同期比と、下方修正の日付
-- since_date: 続けて2回になった決算の開示日(当てはまるときだけ)
WITH eq AS (
 SELECT code FROM equity_master WHERE sector33_code <> '9999' AND delisted_flag = 'N'
), fs AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.cur_per_type pt, f.cur_fy_st fy, f.nxt_fy_st nfy,
  CASE WHEN f.doc_type = 'EarnForecastRevision' THEN 'R' ELSE 'S' END kind,
  f.sales, f.op, f.f_op, f.fnc_op, f.nxf_op, f.nxfnc_op,
  CASE WHEN f.doc_type LIKE '%NonConsolidated%' THEN 1 ELSE 0 END nc
 FROM financial_summary f
 WHERE f.disc_date BETWEEN ADD_MONTHS(TO_DATE(:d, 'YYYY-MM-DD'), -30) AND TO_DATE(:d, 'YYYY-MM-DD')
   AND ((f.doc_type LIKE '%FinancialStatements%' AND f.doc_type NOT LIKE '%REIT%' AND f.doc_type NOT LIKE 'OtherPeriod%') OR f.doc_type = 'EarnForecastRevision')
   AND f.code IN (SELECT code FROM eq)
), conm AS (
 SELECT code, MAX(nc) KEEP (DENSE_RANK LAST ORDER BY disc_date) nc_co FROM fs WHERE kind = 'S' GROUP BY code
), st AS (
 SELECT * FROM (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY code, fy, pt ORDER BY disc_date, disc_no) rn0 FROM fs f
  WHERE kind = 'S' AND pt IN ('1Q','2Q','3Q','FY')) WHERE rn0 = 1
), sq AS (
 SELECT a.code, a.disc_no, a.disc_date, a.fy, a.pt,
  CASE WHEN a.pt = '1Q' THEN a.sales ELSE a.sales - b.sales END s1,
  CASE WHEN a.pt = '1Q' THEN a.op ELSE a.op - b.op END o1
 FROM st a LEFT JOIN st b ON b.code = a.code AND b.fy = a.fy
  AND b.pt = CASE a.pt WHEN '2Q' THEN '1Q' WHEN '3Q' THEN '2Q' WHEN 'FY' THEN '3Q' END
), yoy AS (
 SELECT c.code, c.disc_no, c.disc_date, c.pt, c.s1, c.o1, p.s1 ps1, p.o1 po1,
  CASE WHEN c.s1 > p.s1 AND c.o1 > p.o1 THEN 1
       WHEN c.s1 IS NOT NULL AND p.s1 IS NOT NULL AND c.o1 IS NOT NULL AND p.o1 IS NOT NULL THEN 0 END zz,
  CASE WHEN c.s1 IS NOT NULL AND p.s1 > 0 THEN TO_CHAR(ROUND((c.s1 / p.s1 - 1) * 100, 1), 'FM999990.0') || '%' ELSE '-' END s_txt,
  CASE WHEN c.o1 IS NULL OR p.o1 IS NULL THEN '-'
       WHEN p.o1 > 0 AND c.o1 > 0 THEN TO_CHAR(ROUND((c.o1 / p.o1 - 1) * 100, 1), 'FM999990.0') || '%'
       WHEN p.o1 <= 0 AND c.o1 > 0 THEN '赤→黒' WHEN p.o1 > 0 AND c.o1 <= 0 THEN '黒→赤'
       WHEN c.o1 > p.o1 THEN '赤字縮小' ELSE '赤字拡大' END o_txt
 FROM sq c LEFT JOIN sq p ON p.code = c.code AND p.pt = c.pt AND p.fy = ADD_MONTHS(c.fy, -12)
), rk AS (
 SELECT y.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY disc_date DESC, disc_no DESC) rn FROM yoy y
), stk AS (
 SELECT code,
  NVL(MIN(CASE WHEN zz IS NULL OR zz = 0 THEN rn END) - 1, MAX(rn)) streak,
  MAX(CASE WHEN rn = 2 THEN disc_date END) d2
 FROM rk GROUP BY code
), fc AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.kind,
  CASE WHEN f.pt = 'FY' AND f.kind = 'S' THEN f.nfy ELSE f.fy END tfy,
  CASE WHEN f.pt = 'FY' AND f.kind = 'S' THEN CASE WHEN m.nc_co = 1 THEN NVL(f.nxf_op, f.nxfnc_op) ELSE f.nxf_op END
       ELSE CASE WHEN m.nc_co = 1 THEN NVL(f.f_op, f.fnc_op) ELSE f.f_op END END fop
 FROM fs f JOIN conm m ON m.code = f.code
), fc2 AS (
 SELECT x.*,
  LAG(fop) IGNORE NULLS OVER (PARTITION BY code, tfy ORDER BY disc_date, disc_time, CASE kind WHEN 'R' THEN 0 ELSE 1 END, disc_no) pfop
 FROM fc x
), dn AS (
 SELECT c.code, MAX(c.disc_date) dn_date
 FROM fc2 c JOIN stk s ON s.code = c.code
 WHERE c.fop < c.pfop AND c.disc_date >= s.d2
 GROUP BY c.code
), r12 AS (
 SELECT code,
  MAX(CASE WHEN rn = 1 THEN zz END) zz1, MAX(CASE WHEN rn = 2 THEN zz END) zz2,
  MAX(CASE WHEN rn = 1 THEN pt || ' 売上' || s_txt || ' 営利' || o_txt
      || CASE WHEN zz IS NULL THEN '(判定不可)' WHEN zz = 1 THEN '(増収増益)' END END) t1,
  MAX(CASE WHEN rn = 2 THEN pt || ' 売上' || s_txt || ' 営利' || o_txt
      || CASE WHEN zz IS NULL THEN '(判定不可)' WHEN zz = 1 THEN '(増収増益)' END END) t2
 FROM rk WHERE rn <= 2 GROUP BY code
), since AS (
 SELECT k.code, MAX(k.disc_date) since_date
 FROM rk k JOIN stk s ON s.code = k.code
 WHERE s.streak >= 2 AND k.rn = s.streak - 1
 GROUP BY k.code
)
SELECT e.code,
 CASE WHEN r.zz1 = 1 AND r.zz2 = 1 AND d.code IS NULL THEN 'Y' ELSE 'N' END passed,
 NVL(s.streak, 0) val_num,
 CASE WHEN r.code IS NULL THEN '期間内の決算なし'
      ELSE r.t1 || ' / ' || NVL(r.t2, '前の決算なし')
        || CASE WHEN d.code IS NOT NULL THEN ' / 下方修正 ' || TO_CHAR(d.dn_date, 'YYYY-MM-DD') END
 END val_text,
 CASE WHEN r.zz1 = 1 AND r.zz2 = 1 AND d.code IS NULL THEN si.since_date END since_date
FROM eq e
LEFT JOIN r12 r ON r.code = e.code
LEFT JOIN stk s ON s.code = e.code
LEFT JOIN dn d ON d.code = e.code
LEFT JOIN since si ON si.code = e.code
