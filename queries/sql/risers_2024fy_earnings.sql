-- 2024-04-01〜2025-03-31 に +15%以上上げた銘柄の、期間内の決算(2026-12-20)
--   対象   : 株式(equity_master の sector33_code <> '9999')のうち、2024-04-01 と 2025-03-31 の両方に終値がある 3,712銘柄
--            上昇率は 2024-04-01 終値 → 2025-03-31 終値(分割調整後)。+15%以上が 722銘柄
--   開示   : financial_summary の決算短信(1Q/2Q/3Q/通期、REIT除く)と業績予想の修正(EarnForecastRevision)
--            期間内の開示日のもの。ただし前期の通期決算(当会計期間の終了日が 2024-04-01 より前の通期)は入れない
--            訂正で同じ期・同じ四半期の短信が複数あるときは最初の1件
--   前年同期比: 3か月単体(累計の差)。1Q=1Q累計、2Q=2Q累計−1Q累計、3Q=3Q累計−2Q累計、通期=通期−3Q累計
--            前年同期の値が0以下のときは%を出さず、赤→黒/黒→赤/赤字縮小/赤字拡大の文字で出す
--   増収増益: 単体の売上高・営業利益の両方が前年同期より多い(赤字縮小も増益に数える)
--   会社予想: 通期の営業利益予想(単体決算の会社は非連結の予想)。同じ事業年度を対象にした一つ前の予想と比べて上方/下方/据置
--            通期短信が出す来期予想は来期を対象にした最初の予想として扱う。2Q予想だけの修正は数えない
--            同じ日に修正と短信が出たときは修正を先に並べる(変化は修正の行に出る)
--   進捗率 : 1Q〜3Q 短信の 累計営業利益 ÷ 同じ短信の通期営業利益予想
--   来期の伸び: 通期短信の 来期営業利益予想 ÷ 当期営業利益 − 1
--   区間   : 開示が市場の終了時刻(2024-11-04まで15:00、以降15:30)以降ならその日の終値、前ならその前の営業日の終値を起点に、
--            次の開示の起点(最後は 2025-03-31)までの終値の上昇率。同じ起点の開示は同じ区間
--   実行   : CLAUDE_RO の run_select か scripts/claude-query.js で1文ずつ。queries/output/risers_2024fy_*.sql に単文で置いた

-- 表2 1行＝1回の開示(+15%以上の722銘柄)
WITH px0 AS (
 SELECT p.code, p.price_date d, p.close_price
  * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) c
 FROM equity_price_daily p
 WHERE p.price_date BETWEEN DATE '2024-03-15' AND DATE '2025-03-31' AND p.close_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
), se AS (
 SELECT code, MAX(CASE WHEN d=DATE '2024-04-01' THEN c END) c0, MAX(CASE WHEN d=DATE '2025-03-31' THEN c END) c1
 FROM px0 GROUP BY code
), uni AS (
 SELECT code, c0, c1, c1/c0-1 r_all, CASE WHEN c1/c0>=1.15 THEN 1 ELSE 0 END up15 FROM se WHERE c0>0 AND c1>0
), fs AS (
 SELECT code, disc_no, disc_date, disc_time, cur_per_type pt, cur_per_en pe, cur_fy_st fy, nxt_fy_st nfy,
  CASE WHEN doc_type = 'EarnForecastRevision' THEN 'R' ELSE 'S' END kind,
  sales, op, f_op, fnc_op, nxf_op, nxfnc_op,
  CASE WHEN doc_type LIKE '%NonConsolidated%' THEN 1 ELSE 0 END nc
 FROM financial_summary
 WHERE disc_date BETWEEN DATE '2023-01-01' AND DATE '2025-03-31'
   AND ((doc_type LIKE '%FinancialStatements%' AND doc_type NOT LIKE '%REIT%' AND doc_type NOT LIKE 'OtherPeriod%') OR doc_type = 'EarnForecastRevision')
   AND code IN (SELECT code FROM uni)
), conm AS (
 SELECT code, MAX(nc) KEEP (DENSE_RANK LAST ORDER BY disc_date) nc_co FROM fs WHERE kind='S' GROUP BY code
), st AS (
 SELECT * FROM (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY code, fy, pt ORDER BY disc_date, disc_no) rn FROM fs f
  WHERE kind='S' AND pt IN ('1Q','2Q','3Q','FY')) WHERE rn=1
), sq AS (
 SELECT a.code, a.disc_no, a.fy, a.pt, a.op cum_op, a.f_op,
  CASE WHEN a.pt='1Q' THEN a.sales ELSE a.sales - b.sales END s1,
  CASE WHEN a.pt='1Q' THEN a.op ELSE a.op - b.op END o1
 FROM st a LEFT JOIN st b ON b.code=a.code AND b.fy=a.fy
  AND b.pt = CASE a.pt WHEN '2Q' THEN '1Q' WHEN '3Q' THEN '2Q' WHEN 'FY' THEN '3Q' END
), yoy AS (
 SELECT c.disc_no, c.s1, c.o1, p.s1 ps1, p.o1 po1, c.cum_op, c.pt
 FROM sq c LEFT JOIN sq p ON p.code=c.code AND p.pt=c.pt AND p.fy=ADD_MONTHS(c.fy,-12)
), fc AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.kind, f.pt, f.pe, f.op,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN f.nfy ELSE f.fy END tfy,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN CASE WHEN m.nc_co=1 THEN NVL(f.nxf_op,f.nxfnc_op) ELSE f.nxf_op END
       ELSE CASE WHEN m.nc_co=1 THEN NVL(f.f_op,f.fnc_op) ELSE f.f_op END END fop
 FROM fs f JOIN conm m ON m.code=f.code
), fc2 AS (
 SELECT x.*,
  LAG(fop) IGNORE NULLS OVER (PARTITION BY code, tfy ORDER BY disc_date, disc_time, CASE kind WHEN 'R' THEN 0 ELSE 1 END, disc_no) pfop
 FROM fc x
), ev AS (
 SELECT g.code, g.disc_no, g.disc_date, g.disc_time, g.kind, g.pt, g.fop, g.pfop, g.op fy_op,
  y.s1, y.o1, y.ps1, y.po1, y.cum_op,
  CASE WHEN g.disc_time >= CASE WHEN g.disc_date < DATE '2024-11-05' THEN '15:00:00' ELSE '15:30:00' END
       THEN g.disc_date ELSE g.disc_date - 1 END d_eff
 FROM fc2 g LEFT JOIN yoy y ON y.disc_no=g.disc_no
 WHERE g.disc_date BETWEEN DATE '2024-04-01' AND DATE '2025-03-31'
   AND NOT (g.kind='S' AND g.pt='FY' AND g.pe < DATE '2024-04-01')
   AND (g.kind='R' OR g.disc_no IN (SELECT disc_no FROM st))
), evb AS (
 SELECT e.disc_no, MAX(p.d) bd
 FROM ev e JOIN px0 p ON p.code=e.code AND p.d <= e.d_eff AND p.d > e.d_eff - 15
 GROUP BY e.disc_no
), bds AS (
 SELECT code, bd, LEAD(bd) OVER (PARTITION BY code ORDER BY bd) nbd
 FROM (SELECT DISTINCT e.code, b.bd FROM ev e JOIN evb b ON b.disc_no=e.disc_no)
), seg AS (
 SELECT s.code, s.bd, NVL(s.nbd, DATE '2025-03-31') ed, p2.c / p1.c - 1 r_seg
 FROM bds s JOIN px0 p1 ON p1.code=s.code AND p1.d=s.bd
  JOIN px0 p2 ON p2.code=s.code AND p2.d=NVL(s.nbd, DATE '2025-03-31')
), t2 AS (
 SELECT e.code, e.disc_no, e.disc_date, e.disc_time, e.kind, e.pt,
  CASE WHEN e.kind='R' THEN '修正' WHEN e.pt='FY' THEN '通期' ELSE e.pt END typ,
  e.s1, e.ps1, e.o1, e.po1,
  CASE WHEN e.ps1 > 0 THEN e.s1/e.ps1 - 1 END s_yoy,
  CASE WHEN e.po1 > 0 THEN e.o1/e.po1 - 1 END o_yoy,
  CASE WHEN e.po1 IS NULL OR e.o1 IS NULL THEN NULL
       WHEN e.po1 > 0 AND e.o1 > 0 THEN NULL
       WHEN e.po1 <= 0 AND e.o1 > 0 THEN '赤→黒' WHEN e.po1 > 0 AND e.o1 <= 0 THEN '黒→赤'
       WHEN e.o1 > e.po1 THEN '赤字縮小' ELSE '赤字拡大' END o_sign,
  CASE WHEN e.s1 > 0 THEN e.o1/e.s1 END om, CASE WHEN e.ps1 > 0 THEN e.po1/e.ps1 END pom,
  CASE WHEN e.s1 > e.ps1 AND e.o1 > e.po1 THEN 1 WHEN e.s1 IS NOT NULL AND e.ps1 IS NOT NULL AND e.o1 IS NOT NULL AND e.po1 IS NOT NULL THEN 0 END zz,
  e.fop, e.pfop,
  CASE WHEN e.fop > e.pfop THEN '上方' WHEN e.fop < e.pfop THEN '下方' WHEN e.fop = e.pfop THEN '据置' END rev,
  CASE WHEN e.pfop > 0 THEN e.fop/e.pfop - 1 END rev_pct,
  CASE WHEN e.kind='S' AND e.pt IN ('1Q','2Q','3Q') AND e.fop > 0 THEN e.cum_op / e.fop END prog,
  CASE WHEN e.kind='S' AND e.pt='FY' AND e.fy_op > 0 THEN e.fop / e.fy_op - 1 END next_g,
  b.bd, sg.ed, sg.r_seg
 FROM ev e JOIN evb b ON b.disc_no=e.disc_no LEFT JOIN seg sg ON sg.code=e.code AND sg.bd=b.bd
)
SELECT t.code, m.co_name, ROUND(u.r_all*100,1) r_all_pct, TO_CHAR(t.disc_date,'YYYY-MM-DD') disc_date, SUBSTR(t.disc_time,1,5) tm, t.typ,
 ROUND(t.s_yoy*100,1) s_yoy, ROUND(t.o_yoy*100,1) o_yoy, t.o_sign,
 ROUND(t.om*100,1) om, ROUND((t.om-t.pom)*100,1) om_d,
 ROUND(t.fop/1e6) fop_m, ROUND(t.pfop/1e6) pfop_m, t.rev, ROUND(t.rev_pct*100,1) rev_pct,
 ROUND(t.prog*100,1) prog, ROUND(t.next_g*100,1) next_g,
 TO_CHAR(t.bd,'YYYY-MM-DD') bd, TO_CHAR(t.ed,'YYYY-MM-DD') ed, ROUND(t.r_seg*100,1) r_seg
FROM t2 t JOIN uni u ON u.code=t.code JOIN equity_master m ON m.code=t.code
WHERE u.up15=1
ORDER BY t.code, t.disc_date, t.disc_time, t.disc_no;

-- 表3 1行＝1銘柄(3,712銘柄)
WITH px0 AS (
 SELECT p.code, p.price_date d, p.close_price
  * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) c
 FROM equity_price_daily p
 WHERE p.price_date BETWEEN DATE '2024-03-15' AND DATE '2025-03-31' AND p.close_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
), se AS (
 SELECT code, MAX(CASE WHEN d=DATE '2024-04-01' THEN c END) c0, MAX(CASE WHEN d=DATE '2025-03-31' THEN c END) c1
 FROM px0 GROUP BY code
), uni AS (
 SELECT code, c0, c1, c1/c0-1 r_all, CASE WHEN c1/c0>=1.15 THEN 1 ELSE 0 END up15 FROM se WHERE c0>0 AND c1>0
), fs AS (
 SELECT code, disc_no, disc_date, disc_time, cur_per_type pt, cur_per_en pe, cur_fy_st fy, nxt_fy_st nfy,
  CASE WHEN doc_type = 'EarnForecastRevision' THEN 'R' ELSE 'S' END kind,
  sales, op, f_op, fnc_op, nxf_op, nxfnc_op,
  CASE WHEN doc_type LIKE '%NonConsolidated%' THEN 1 ELSE 0 END nc
 FROM financial_summary
 WHERE disc_date BETWEEN DATE '2023-01-01' AND DATE '2025-03-31'
   AND ((doc_type LIKE '%FinancialStatements%' AND doc_type NOT LIKE '%REIT%' AND doc_type NOT LIKE 'OtherPeriod%') OR doc_type = 'EarnForecastRevision')
   AND code IN (SELECT code FROM uni)
), conm AS (
 SELECT code, MAX(nc) KEEP (DENSE_RANK LAST ORDER BY disc_date) nc_co FROM fs WHERE kind='S' GROUP BY code
), st AS (
 SELECT * FROM (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY code, fy, pt ORDER BY disc_date, disc_no) rn FROM fs f
  WHERE kind='S' AND pt IN ('1Q','2Q','3Q','FY')) WHERE rn=1
), sq AS (
 SELECT a.code, a.disc_no, a.fy, a.pt, a.op cum_op, a.f_op,
  CASE WHEN a.pt='1Q' THEN a.sales ELSE a.sales - b.sales END s1,
  CASE WHEN a.pt='1Q' THEN a.op ELSE a.op - b.op END o1
 FROM st a LEFT JOIN st b ON b.code=a.code AND b.fy=a.fy
  AND b.pt = CASE a.pt WHEN '2Q' THEN '1Q' WHEN '3Q' THEN '2Q' WHEN 'FY' THEN '3Q' END
), yoy AS (
 SELECT c.disc_no, c.s1, c.o1, p.s1 ps1, p.o1 po1, c.cum_op, c.pt
 FROM sq c LEFT JOIN sq p ON p.code=c.code AND p.pt=c.pt AND p.fy=ADD_MONTHS(c.fy,-12)
), fc AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.kind, f.pt, f.pe, f.op,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN f.nfy ELSE f.fy END tfy,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN CASE WHEN m.nc_co=1 THEN NVL(f.nxf_op,f.nxfnc_op) ELSE f.nxf_op END
       ELSE CASE WHEN m.nc_co=1 THEN NVL(f.f_op,f.fnc_op) ELSE f.f_op END END fop
 FROM fs f JOIN conm m ON m.code=f.code
), fc2 AS (
 SELECT x.*,
  LAG(fop) IGNORE NULLS OVER (PARTITION BY code, tfy ORDER BY disc_date, disc_time, CASE kind WHEN 'R' THEN 0 ELSE 1 END, disc_no) pfop
 FROM fc x
), ev AS (
 SELECT g.code, g.disc_no, g.disc_date, g.disc_time, g.kind, g.pt, g.fop, g.pfop, g.op fy_op,
  y.s1, y.o1, y.ps1, y.po1, y.cum_op,
  CASE WHEN g.disc_time >= CASE WHEN g.disc_date < DATE '2024-11-05' THEN '15:00:00' ELSE '15:30:00' END
       THEN g.disc_date ELSE g.disc_date - 1 END d_eff
 FROM fc2 g LEFT JOIN yoy y ON y.disc_no=g.disc_no
 WHERE g.disc_date BETWEEN DATE '2024-04-01' AND DATE '2025-03-31'
   AND NOT (g.kind='S' AND g.pt='FY' AND g.pe < DATE '2024-04-01')
   AND (g.kind='R' OR g.disc_no IN (SELECT disc_no FROM st))
), evb AS (
 SELECT e.disc_no, MAX(p.d) bd
 FROM ev e JOIN px0 p ON p.code=e.code AND p.d <= e.d_eff AND p.d > e.d_eff - 15
 GROUP BY e.disc_no
), bds AS (
 SELECT code, bd, LEAD(bd) OVER (PARTITION BY code ORDER BY bd) nbd
 FROM (SELECT DISTINCT e.code, b.bd FROM ev e JOIN evb b ON b.disc_no=e.disc_no)
), seg AS (
 SELECT s.code, s.bd, NVL(s.nbd, DATE '2025-03-31') ed, p2.c / p1.c - 1 r_seg
 FROM bds s JOIN px0 p1 ON p1.code=s.code AND p1.d=s.bd
  JOIN px0 p2 ON p2.code=s.code AND p2.d=NVL(s.nbd, DATE '2025-03-31')
), t2 AS (
 SELECT e.code, e.disc_no, e.disc_date, e.disc_time, e.kind, e.pt,
  CASE WHEN e.kind='R' THEN '修正' WHEN e.pt='FY' THEN '通期' ELSE e.pt END typ,
  e.s1, e.ps1, e.o1, e.po1,
  CASE WHEN e.ps1 > 0 THEN e.s1/e.ps1 - 1 END s_yoy,
  CASE WHEN e.po1 > 0 THEN e.o1/e.po1 - 1 END o_yoy,
  CASE WHEN e.po1 IS NULL OR e.o1 IS NULL THEN NULL
       WHEN e.po1 > 0 AND e.o1 > 0 THEN NULL
       WHEN e.po1 <= 0 AND e.o1 > 0 THEN '赤→黒' WHEN e.po1 > 0 AND e.o1 <= 0 THEN '黒→赤'
       WHEN e.o1 > e.po1 THEN '赤字縮小' ELSE '赤字拡大' END o_sign,
  CASE WHEN e.s1 > 0 THEN e.o1/e.s1 END om, CASE WHEN e.ps1 > 0 THEN e.po1/e.ps1 END pom,
  CASE WHEN e.s1 > e.ps1 AND e.o1 > e.po1 THEN 1 WHEN e.s1 IS NOT NULL AND e.ps1 IS NOT NULL AND e.o1 IS NOT NULL AND e.po1 IS NOT NULL THEN 0 END zz,
  e.fop, e.pfop,
  CASE WHEN e.fop > e.pfop THEN '上方' WHEN e.fop < e.pfop THEN '下方' WHEN e.fop = e.pfop THEN '据置' END rev,
  CASE WHEN e.pfop > 0 THEN e.fop/e.pfop - 1 END rev_pct,
  CASE WHEN e.kind='S' AND e.pt IN ('1Q','2Q','3Q') AND e.fop > 0 THEN e.cum_op / e.fop END prog,
  CASE WHEN e.kind='S' AND e.pt='FY' AND e.fy_op > 0 THEN e.fop / e.fy_op - 1 END next_g,
  b.bd, sg.ed, sg.r_seg
 FROM ev e JOIN evb b ON b.disc_no=e.disc_no LEFT JOIN seg sg ON sg.code=e.code AND sg.bd=b.bd
)
, t3 AS (
 SELECT u.code, u.up15, u.r_all,
  COUNT(CASE WHEN t.kind='S' THEN 1 END) n_s,
  COUNT(t.zz) n_judge, NVL(SUM(t.zz),0) n_zz,
  COUNT(CASE WHEN t.rev='上方' THEN 1 END) n_up,
  COUNT(CASE WHEN t.rev='下方' THEN 1 END) n_dn,
  MIN(t.bd) fbd
 FROM uni u LEFT JOIN t2 t ON t.code=u.code
 GROUP BY u.code, u.up15, u.r_all
)
SELECT x.code, m.co_name, m.sector33_name, x.up15, ROUND(x.r_all*100,1) r_all_pct,
 x.n_s, x.n_judge, x.n_zz, x.n_judge - x.n_zz n_miss, x.n_up, x.n_dn,
 TO_CHAR(x.fbd,'YYYY-MM-DD') first_bd, ROUND((p.c/u.c0-1)*100,1) r_pre_pct
FROM t3 x JOIN uni u ON u.code=x.code JOIN equity_master m ON m.code=x.code
 LEFT JOIN px0 p ON p.code=x.code AND p.d=x.fbd
ORDER BY x.up15 DESC, x.r_all DESC;

-- 表4 増収増益を外した回数 × 予想の修正の組み合わせの銘柄数
WITH px0 AS (
 SELECT p.code, p.price_date d, p.close_price
  * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) c
 FROM equity_price_daily p
 WHERE p.price_date BETWEEN DATE '2024-03-15' AND DATE '2025-03-31' AND p.close_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
), se AS (
 SELECT code, MAX(CASE WHEN d=DATE '2024-04-01' THEN c END) c0, MAX(CASE WHEN d=DATE '2025-03-31' THEN c END) c1
 FROM px0 GROUP BY code
), uni AS (
 SELECT code, c0, c1, c1/c0-1 r_all, CASE WHEN c1/c0>=1.15 THEN 1 ELSE 0 END up15 FROM se WHERE c0>0 AND c1>0
), fs AS (
 SELECT code, disc_no, disc_date, disc_time, cur_per_type pt, cur_per_en pe, cur_fy_st fy, nxt_fy_st nfy,
  CASE WHEN doc_type = 'EarnForecastRevision' THEN 'R' ELSE 'S' END kind,
  sales, op, f_op, fnc_op, nxf_op, nxfnc_op,
  CASE WHEN doc_type LIKE '%NonConsolidated%' THEN 1 ELSE 0 END nc
 FROM financial_summary
 WHERE disc_date BETWEEN DATE '2023-01-01' AND DATE '2025-03-31'
   AND ((doc_type LIKE '%FinancialStatements%' AND doc_type NOT LIKE '%REIT%' AND doc_type NOT LIKE 'OtherPeriod%') OR doc_type = 'EarnForecastRevision')
   AND code IN (SELECT code FROM uni)
), conm AS (
 SELECT code, MAX(nc) KEEP (DENSE_RANK LAST ORDER BY disc_date) nc_co FROM fs WHERE kind='S' GROUP BY code
), st AS (
 SELECT * FROM (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY code, fy, pt ORDER BY disc_date, disc_no) rn FROM fs f
  WHERE kind='S' AND pt IN ('1Q','2Q','3Q','FY')) WHERE rn=1
), sq AS (
 SELECT a.code, a.disc_no, a.fy, a.pt, a.op cum_op, a.f_op,
  CASE WHEN a.pt='1Q' THEN a.sales ELSE a.sales - b.sales END s1,
  CASE WHEN a.pt='1Q' THEN a.op ELSE a.op - b.op END o1
 FROM st a LEFT JOIN st b ON b.code=a.code AND b.fy=a.fy
  AND b.pt = CASE a.pt WHEN '2Q' THEN '1Q' WHEN '3Q' THEN '2Q' WHEN 'FY' THEN '3Q' END
), yoy AS (
 SELECT c.disc_no, c.s1, c.o1, p.s1 ps1, p.o1 po1, c.cum_op, c.pt
 FROM sq c LEFT JOIN sq p ON p.code=c.code AND p.pt=c.pt AND p.fy=ADD_MONTHS(c.fy,-12)
), fc AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.kind, f.pt, f.pe, f.op,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN f.nfy ELSE f.fy END tfy,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN CASE WHEN m.nc_co=1 THEN NVL(f.nxf_op,f.nxfnc_op) ELSE f.nxf_op END
       ELSE CASE WHEN m.nc_co=1 THEN NVL(f.f_op,f.fnc_op) ELSE f.f_op END END fop
 FROM fs f JOIN conm m ON m.code=f.code
), fc2 AS (
 SELECT x.*,
  LAG(fop) IGNORE NULLS OVER (PARTITION BY code, tfy ORDER BY disc_date, disc_time, CASE kind WHEN 'R' THEN 0 ELSE 1 END, disc_no) pfop
 FROM fc x
), ev AS (
 SELECT g.code, g.disc_no, g.disc_date, g.disc_time, g.kind, g.pt, g.fop, g.pfop, g.op fy_op,
  y.s1, y.o1, y.ps1, y.po1, y.cum_op,
  CASE WHEN g.disc_time >= CASE WHEN g.disc_date < DATE '2024-11-05' THEN '15:00:00' ELSE '15:30:00' END
       THEN g.disc_date ELSE g.disc_date - 1 END d_eff
 FROM fc2 g LEFT JOIN yoy y ON y.disc_no=g.disc_no
 WHERE g.disc_date BETWEEN DATE '2024-04-01' AND DATE '2025-03-31'
   AND NOT (g.kind='S' AND g.pt='FY' AND g.pe < DATE '2024-04-01')
   AND (g.kind='R' OR g.disc_no IN (SELECT disc_no FROM st))
), evb AS (
 SELECT e.disc_no, MAX(p.d) bd
 FROM ev e JOIN px0 p ON p.code=e.code AND p.d <= e.d_eff AND p.d > e.d_eff - 15
 GROUP BY e.disc_no
), bds AS (
 SELECT code, bd, LEAD(bd) OVER (PARTITION BY code ORDER BY bd) nbd
 FROM (SELECT DISTINCT e.code, b.bd FROM ev e JOIN evb b ON b.disc_no=e.disc_no)
), seg AS (
 SELECT s.code, s.bd, NVL(s.nbd, DATE '2025-03-31') ed, p2.c / p1.c - 1 r_seg
 FROM bds s JOIN px0 p1 ON p1.code=s.code AND p1.d=s.bd
  JOIN px0 p2 ON p2.code=s.code AND p2.d=NVL(s.nbd, DATE '2025-03-31')
), t2 AS (
 SELECT e.code, e.disc_no, e.disc_date, e.disc_time, e.kind, e.pt,
  CASE WHEN e.kind='R' THEN '修正' WHEN e.pt='FY' THEN '通期' ELSE e.pt END typ,
  e.s1, e.ps1, e.o1, e.po1,
  CASE WHEN e.ps1 > 0 THEN e.s1/e.ps1 - 1 END s_yoy,
  CASE WHEN e.po1 > 0 THEN e.o1/e.po1 - 1 END o_yoy,
  CASE WHEN e.po1 IS NULL OR e.o1 IS NULL THEN NULL
       WHEN e.po1 > 0 AND e.o1 > 0 THEN NULL
       WHEN e.po1 <= 0 AND e.o1 > 0 THEN '赤→黒' WHEN e.po1 > 0 AND e.o1 <= 0 THEN '黒→赤'
       WHEN e.o1 > e.po1 THEN '赤字縮小' ELSE '赤字拡大' END o_sign,
  CASE WHEN e.s1 > 0 THEN e.o1/e.s1 END om, CASE WHEN e.ps1 > 0 THEN e.po1/e.ps1 END pom,
  CASE WHEN e.s1 > e.ps1 AND e.o1 > e.po1 THEN 1 WHEN e.s1 IS NOT NULL AND e.ps1 IS NOT NULL AND e.o1 IS NOT NULL AND e.po1 IS NOT NULL THEN 0 END zz,
  e.fop, e.pfop,
  CASE WHEN e.fop > e.pfop THEN '上方' WHEN e.fop < e.pfop THEN '下方' WHEN e.fop = e.pfop THEN '据置' END rev,
  CASE WHEN e.pfop > 0 THEN e.fop/e.pfop - 1 END rev_pct,
  CASE WHEN e.kind='S' AND e.pt IN ('1Q','2Q','3Q') AND e.fop > 0 THEN e.cum_op / e.fop END prog,
  CASE WHEN e.kind='S' AND e.pt='FY' AND e.fy_op > 0 THEN e.fop / e.fy_op - 1 END next_g,
  b.bd, sg.ed, sg.r_seg
 FROM ev e JOIN evb b ON b.disc_no=e.disc_no LEFT JOIN seg sg ON sg.code=e.code AND sg.bd=b.bd
)
, t3 AS (
 SELECT u.code, u.up15, u.r_all,
  COUNT(CASE WHEN t.kind='S' THEN 1 END) n_s,
  COUNT(t.zz) n_judge, NVL(SUM(t.zz),0) n_zz,
  COUNT(CASE WHEN t.rev='上方' THEN 1 END) n_up,
  COUNT(CASE WHEN t.rev='下方' THEN 1 END) n_dn,
  MIN(t.bd) fbd
 FROM uni u LEFT JOIN t2 t ON t.code=u.code
 GROUP BY u.code, u.up15, u.r_all
)
SELECT up15,
 CASE WHEN n_judge < 3 THEN '9 判定2回以下' WHEN n_judge-n_zz=0 THEN '0回' WHEN n_judge-n_zz=1 THEN '1回' WHEN n_judge-n_zz=2 THEN '2回' ELSE '3回以上' END miss,
 CASE WHEN n_up>0 AND n_dn=0 THEN 'A 上方のみ' WHEN n_up>0 AND n_dn>0 THEN 'B 上方と下方' WHEN n_dn>0 THEN 'C 下方のみ' ELSE 'D どちらもなし' END rp,
 COUNT(*) n
FROM t3
GROUP BY up15,
 CASE WHEN n_judge < 3 THEN '9 判定2回以下' WHEN n_judge-n_zz=0 THEN '0回' WHEN n_judge-n_zz=1 THEN '1回' WHEN n_judge-n_zz=2 THEN '2回' ELSE '3回以上' END,
 CASE WHEN n_up>0 AND n_dn=0 THEN 'A 上方のみ' WHEN n_up>0 AND n_dn>0 THEN 'B 上方と下方' WHEN n_dn>0 THEN 'C 下方のみ' ELSE 'D どちらもなし' END
ORDER BY 1 DESC, 2, 3;

-- 表5 +15%以上の722銘柄で、どの区間で一番上げたか(MAX)と、区間全体(ALL)
WITH px0 AS (
 SELECT p.code, p.price_date d, p.close_price
  * NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) c
 FROM equity_price_daily p
 WHERE p.price_date BETWEEN DATE '2024-03-15' AND DATE '2025-03-31' AND p.close_price > 0
   AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
), se AS (
 SELECT code, MAX(CASE WHEN d=DATE '2024-04-01' THEN c END) c0, MAX(CASE WHEN d=DATE '2025-03-31' THEN c END) c1
 FROM px0 GROUP BY code
), uni AS (
 SELECT code, c0, c1, c1/c0-1 r_all, CASE WHEN c1/c0>=1.15 THEN 1 ELSE 0 END up15 FROM se WHERE c0>0 AND c1>0
), fs AS (
 SELECT code, disc_no, disc_date, disc_time, cur_per_type pt, cur_per_en pe, cur_fy_st fy, nxt_fy_st nfy,
  CASE WHEN doc_type = 'EarnForecastRevision' THEN 'R' ELSE 'S' END kind,
  sales, op, f_op, fnc_op, nxf_op, nxfnc_op,
  CASE WHEN doc_type LIKE '%NonConsolidated%' THEN 1 ELSE 0 END nc
 FROM financial_summary
 WHERE disc_date BETWEEN DATE '2023-01-01' AND DATE '2025-03-31'
   AND ((doc_type LIKE '%FinancialStatements%' AND doc_type NOT LIKE '%REIT%' AND doc_type NOT LIKE 'OtherPeriod%') OR doc_type = 'EarnForecastRevision')
   AND code IN (SELECT code FROM uni)
), conm AS (
 SELECT code, MAX(nc) KEEP (DENSE_RANK LAST ORDER BY disc_date) nc_co FROM fs WHERE kind='S' GROUP BY code
), st AS (
 SELECT * FROM (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY code, fy, pt ORDER BY disc_date, disc_no) rn FROM fs f
  WHERE kind='S' AND pt IN ('1Q','2Q','3Q','FY')) WHERE rn=1
), sq AS (
 SELECT a.code, a.disc_no, a.fy, a.pt, a.op cum_op, a.f_op,
  CASE WHEN a.pt='1Q' THEN a.sales ELSE a.sales - b.sales END s1,
  CASE WHEN a.pt='1Q' THEN a.op ELSE a.op - b.op END o1
 FROM st a LEFT JOIN st b ON b.code=a.code AND b.fy=a.fy
  AND b.pt = CASE a.pt WHEN '2Q' THEN '1Q' WHEN '3Q' THEN '2Q' WHEN 'FY' THEN '3Q' END
), yoy AS (
 SELECT c.disc_no, c.s1, c.o1, p.s1 ps1, p.o1 po1, c.cum_op, c.pt
 FROM sq c LEFT JOIN sq p ON p.code=c.code AND p.pt=c.pt AND p.fy=ADD_MONTHS(c.fy,-12)
), fc AS (
 SELECT f.code, f.disc_no, f.disc_date, f.disc_time, f.kind, f.pt, f.pe, f.op,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN f.nfy ELSE f.fy END tfy,
  CASE WHEN f.pt='FY' AND f.kind='S' THEN CASE WHEN m.nc_co=1 THEN NVL(f.nxf_op,f.nxfnc_op) ELSE f.nxf_op END
       ELSE CASE WHEN m.nc_co=1 THEN NVL(f.f_op,f.fnc_op) ELSE f.f_op END END fop
 FROM fs f JOIN conm m ON m.code=f.code
), fc2 AS (
 SELECT x.*,
  LAG(fop) IGNORE NULLS OVER (PARTITION BY code, tfy ORDER BY disc_date, disc_time, CASE kind WHEN 'R' THEN 0 ELSE 1 END, disc_no) pfop
 FROM fc x
), ev AS (
 SELECT g.code, g.disc_no, g.disc_date, g.disc_time, g.kind, g.pt, g.fop, g.pfop, g.op fy_op,
  y.s1, y.o1, y.ps1, y.po1, y.cum_op,
  CASE WHEN g.disc_time >= CASE WHEN g.disc_date < DATE '2024-11-05' THEN '15:00:00' ELSE '15:30:00' END
       THEN g.disc_date ELSE g.disc_date - 1 END d_eff
 FROM fc2 g LEFT JOIN yoy y ON y.disc_no=g.disc_no
 WHERE g.disc_date BETWEEN DATE '2024-04-01' AND DATE '2025-03-31'
   AND NOT (g.kind='S' AND g.pt='FY' AND g.pe < DATE '2024-04-01')
   AND (g.kind='R' OR g.disc_no IN (SELECT disc_no FROM st))
), evb AS (
 SELECT e.disc_no, MAX(p.d) bd
 FROM ev e JOIN px0 p ON p.code=e.code AND p.d <= e.d_eff AND p.d > e.d_eff - 15
 GROUP BY e.disc_no
), bds AS (
 SELECT code, bd, LEAD(bd) OVER (PARTITION BY code ORDER BY bd) nbd
 FROM (SELECT DISTINCT e.code, b.bd FROM ev e JOIN evb b ON b.disc_no=e.disc_no)
), seg AS (
 SELECT s.code, s.bd, NVL(s.nbd, DATE '2025-03-31') ed, p2.c / p1.c - 1 r_seg
 FROM bds s JOIN px0 p1 ON p1.code=s.code AND p1.d=s.bd
  JOIN px0 p2 ON p2.code=s.code AND p2.d=NVL(s.nbd, DATE '2025-03-31')
), t2 AS (
 SELECT e.code, e.disc_no, e.disc_date, e.disc_time, e.kind, e.pt,
  CASE WHEN e.kind='R' THEN '修正' WHEN e.pt='FY' THEN '通期' ELSE e.pt END typ,
  e.s1, e.ps1, e.o1, e.po1,
  CASE WHEN e.ps1 > 0 THEN e.s1/e.ps1 - 1 END s_yoy,
  CASE WHEN e.po1 > 0 THEN e.o1/e.po1 - 1 END o_yoy,
  CASE WHEN e.po1 IS NULL OR e.o1 IS NULL THEN NULL
       WHEN e.po1 > 0 AND e.o1 > 0 THEN NULL
       WHEN e.po1 <= 0 AND e.o1 > 0 THEN '赤→黒' WHEN e.po1 > 0 AND e.o1 <= 0 THEN '黒→赤'
       WHEN e.o1 > e.po1 THEN '赤字縮小' ELSE '赤字拡大' END o_sign,
  CASE WHEN e.s1 > 0 THEN e.o1/e.s1 END om, CASE WHEN e.ps1 > 0 THEN e.po1/e.ps1 END pom,
  CASE WHEN e.s1 > e.ps1 AND e.o1 > e.po1 THEN 1 WHEN e.s1 IS NOT NULL AND e.ps1 IS NOT NULL AND e.o1 IS NOT NULL AND e.po1 IS NOT NULL THEN 0 END zz,
  e.fop, e.pfop,
  CASE WHEN e.fop > e.pfop THEN '上方' WHEN e.fop < e.pfop THEN '下方' WHEN e.fop = e.pfop THEN '据置' END rev,
  CASE WHEN e.pfop > 0 THEN e.fop/e.pfop - 1 END rev_pct,
  CASE WHEN e.kind='S' AND e.pt IN ('1Q','2Q','3Q') AND e.fop > 0 THEN e.cum_op / e.fop END prog,
  CASE WHEN e.kind='S' AND e.pt='FY' AND e.fy_op > 0 THEN e.fop / e.fy_op - 1 END next_g,
  b.bd, sg.ed, sg.r_seg
 FROM ev e JOIN evb b ON b.disc_no=e.disc_no LEFT JOIN seg sg ON sg.code=e.code AND sg.bd=b.bd
)

, bb AS (
 SELECT t.code, t.bd, MAX(t.r_seg) r_seg,
  MAX(CASE WHEN t.rev='上方' THEN 1 ELSE 0 END) up, MAX(CASE WHEN t.rev='下方' THEN 1 ELSE 0 END) dn,
  MAX(t.zz) zz, MAX(CASE WHEN t.kind='S' THEN 1 ELSE 0 END) has_s
 FROM t2 t JOIN uni u ON u.code=t.code WHERE u.up15=1 GROUP BY t.code, t.bd
), pre AS (
 SELECT u.code, MIN(b.bd) fbd FROM uni u JOIN bb b ON b.code=u.code GROUP BY u.code
), cand AS (
 SELECT code, r_seg, CASE WHEN has_s=0 THEN '修正のみの日' WHEN zz=1 THEN '決算(増収増益)' WHEN zz=0 THEN '決算(増収増益でない)' ELSE '決算(判定不可)' END kd,
  CASE WHEN up=1 THEN '上方あり' WHEN dn=1 THEN '下方あり' ELSE '修正なし' END rv FROM bb
 UNION ALL
 SELECT p.code, p1.c/u.c0-1, '最初の開示より前', '-' FROM pre p JOIN uni u ON u.code=p.code JOIN px0 p1 ON p1.code=p.code AND p1.d=p.fbd
), mx AS (
 SELECT code, kd, rv, r_seg, ROW_NUMBER() OVER (PARTITION BY code ORDER BY r_seg DESC) rn FROM cand
)
SELECT 'MAX' w, kd, rv, COUNT(*) n, ROUND(AVG(r_seg)*100,1) avg_r FROM mx WHERE rn=1 GROUP BY kd, rv
UNION ALL
SELECT 'ALL', kd, rv, COUNT(*), ROUND(AVG(r_seg)*100,1) FROM cand GROUP BY kd, rv
ORDER BY 1,2,3;
