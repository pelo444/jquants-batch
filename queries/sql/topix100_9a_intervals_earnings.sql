-- topix100_9a_take_profit_intervals.sql の258区間に、決算発表・業績予想の修正との営業日の差を付ける(2026-11-29)
--   決算     : financial_summary の DOC_TYPE が *FinancialStatements*(四半期・本決算、訂正も含む)
--   業績修正 : DOC_TYPE = 'EarnForecastRevision'
--   反映日   : 開示時刻 15:30 より前ならその日、15:30 以降なら次の営業日
--   営業日差 : その銘柄の終値がある日で数える。0 = 起点の日に反映、負 = 起点より前、正 = 買った日〜利確した日の間
--   営業日を正しく数えるため、株価は 2025-08-01 から読む(起点は 2025-11-28 以降のまま。区間の結果は変わらない)
WITH px AS (
 SELECT code, price_date, open_price*f o, close_price*f c, ROW_NUMBER() OVER (PARTITION BY code ORDER BY price_date) n
 FROM (SELECT p.code, p.price_date, p.open_price, p.close_price,
         NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) f
       FROM equity_price_daily p
       WHERE p.price_date >= DATE '2025-08-01' AND p.close_price IS NOT NULL
         AND p.code IN (SELECT code FROM equity_master WHERE scale_category IN ('TOPIX Core30','TOPIX Large70')))
), mx AS (SELECT code, MAX(n) mn FROM px GROUP BY code),
st AS (SELECT a.code, a.n n0, a.price_date d0, b.price_date d1, b.o p0 FROM px a JOIN px b ON b.code=a.code AND b.n=a.n+1 JOIN mx ON mx.code=a.code WHERE a.n+60<=mx.mn AND b.o>0 AND a.price_date >= DATE '2025-11-28'),
fw AS (SELECT s.code, s.n0, f.n-s.n0 k, f.c/s.p0 rel, f.price_date d FROM st s JOIN px f ON f.code=s.code AND f.n BETWEEN s.n0+1 AND s.n0+60),
f3 AS (SELECT code,n0,k,rel,d, MIN(CASE WHEN rel>=1.15 OR rel<=0.92 OR k=60 THEN k END) OVER (PARTITION BY code,n0) ka FROM fw),
ex AS (SELECT code,n0, MAX(ka) ka, MAX(CASE WHEN k=ka THEN rel END) rel, MAX(CASE WHEN k=ka THEN d END) dx FROM f3 GROUP BY code,n0),
w AS (SELECT s.code, s.n0, s.d0, s.d1, s.p0, e.ka, e.rel, e.dx FROM st s JOIN ex e ON e.code=s.code AND e.n0=s.n0 WHERE e.rel>=1.15),
g AS (SELECT w.*, n0 - ROW_NUMBER() OVER (PARTITION BY code ORDER BY n0) grp FROM w),
c AS (SELECT * FROM (SELECT g.*, ROW_NUMBER() OVER (PARTITION BY code, grp ORDER BY p0, n0) rk FROM g) WHERE rk=1),
p1 AS (SELECT * FROM (SELECT c.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ka, rel DESC, d0) q FROM c) WHERE q=1),
c2 AS (SELECT c.* FROM c JOIN p1 ON p1.code=c.code WHERE NOT (c.d0<=p1.dx AND p1.d0<=c.dx)),
p2 AS (SELECT * FROM (SELECT c2.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ka, rel DESC, d0) q FROM c2) WHERE q=1),
c3 AS (SELECT c2.* FROM c2 JOIN p2 ON p2.code=c2.code WHERE NOT (c2.d0<=p2.dx AND p2.d0<=c2.dx)),
p3 AS (SELECT * FROM (SELECT c3.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY ka, rel DESC, d0) q FROM c3) WHERE q=1),
pk AS (SELECT 1 o, p1.* FROM p1 UNION ALL SELECT 2, p2.* FROM p2 UNION ALL SELECT 3, p3.* FROM p3),
fs AS (SELECT f.code, f.disc_date, CASE WHEN f.doc_type LIKE '%FinancialStatements%' THEN 'K' ELSE 'R' END kind,
         CASE WHEN f.disc_time >= '15:30' THEN f.disc_date+1 ELSE f.disc_date END refl
       FROM financial_summary f WHERE f.code IN (SELECT code FROM pk) AND f.disc_date >= DATE '2025-08-01'
         AND (f.doc_type LIKE '%FinancialStatements%' OR f.doc_type='EarnForecastRevision')),
fsn AS (SELECT fs.code, fs.kind, fs.disc_date, MIN(px.n) nr FROM fs JOIN px ON px.code=fs.code AND px.price_date>=fs.refl GROUP BY fs.code, fs.kind, fs.disc_date),
r AS (SELECT pk.code, pk.o, pk.n0, pk.ka, pk.d0, pk.dx, pk.rel,
  MAX(CASE WHEN f.kind='K' AND f.nr<=pk.n0 THEN f.nr END) pk_n, MIN(CASE WHEN f.kind='K' AND f.nr>pk.n0 AND f.nr<=pk.n0+pk.ka THEN f.nr END) ik_n,
  MAX(CASE WHEN f.kind='R' AND f.nr<=pk.n0 THEN f.nr END) pr_n, MIN(CASE WHEN f.kind='R' AND f.nr>pk.n0 AND f.nr<=pk.n0+pk.ka THEN f.nr END) ir_n
  FROM pk LEFT JOIN fsn f ON f.code=pk.code GROUP BY pk.code, pk.o, pk.n0, pk.ka, pk.d0, pk.dx, pk.rel)
SELECT SUBSTR(r.code,1,4) c, r.o, TO_CHAR(r.d0,'MMDD') d0, r.ka, r.pk_n-r.n0 pko, (SELECT TO_CHAR(MAX(disc_date),'YYYY-MM-DD') FROM fsn WHERE fsn.code=r.code AND fsn.kind='K' AND fsn.nr=r.pk_n) pkd,
 r.ik_n-r.n0 iko, (SELECT TO_CHAR(MIN(disc_date),'YYYY-MM-DD') FROM fsn WHERE fsn.code=r.code AND fsn.kind='K' AND fsn.nr=r.ik_n) ikd,
 r.pr_n-r.n0 pro, (SELECT TO_CHAR(MAX(disc_date),'YYYY-MM-DD') FROM fsn WHERE fsn.code=r.code AND fsn.kind='R' AND fsn.nr=r.pr_n) prd,
 r.ir_n-r.n0 iro, (SELECT TO_CHAR(MIN(disc_date),'YYYY-MM-DD') FROM fsn WHERE fsn.code=r.code AND fsn.kind='R' AND fsn.nr=r.ir_n) ird
FROM r ORDER BY r.code, r.o
