-- TOPIX100(Core30+Large70)で、9-A(+15%利確/-8%損切り/60営業日)の利確に届いた区間を、銘柄ごとに3つまで選ぶ(2026-11-29)
--   定義は claude/ideal_move_definition.md(買値=翌営業日の始値、終値で判定、その日の終値で手放す)
--   区間   : 利確に届く起点が続いたひと続きを1区間にまとめる。代表の起点は、その中で買値がいちばん安い日
--   選び方 : 利確までの営業日数が少ない順(同じなら損益が大きい順、日付の古い順)。起点〜利確した日が重なる区間は外す
--   期間   : 2025-11-28 以降の株価。起点は60営業日先までデータがある日
WITH px AS (
 SELECT code, price_date, open_price*f o, close_price*f c, ROW_NUMBER() OVER (PARTITION BY code ORDER BY price_date) n
 FROM (SELECT p.code, p.price_date, p.open_price, p.close_price,
         NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) f
       FROM equity_price_daily p
       WHERE p.price_date >= DATE '2025-11-28' AND p.close_price IS NOT NULL
         AND p.code IN (SELECT code FROM equity_master WHERE scale_category IN ('TOPIX Core30','TOPIX Large70')))
), mx AS (SELECT code, MAX(n) mn FROM px GROUP BY code),
st AS (SELECT a.code, a.n n0, a.price_date d0, b.price_date d1, b.o p0 FROM px a JOIN px b ON b.code=a.code AND b.n=a.n+1 JOIN mx ON mx.code=a.code WHERE a.n+60<=mx.mn AND b.o>0),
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
pk AS (SELECT 1 o, p1.* FROM p1 UNION ALL SELECT 2, p2.* FROM p2 UNION ALL SELECT 3, p3.* FROM p3)
SELECT pk.code, m.co_name nm, m.scale_category sc, pk.o, TO_CHAR(d0,'YYYY-MM-DD') d0, TO_CHAR(d1,'YYYY-MM-DD') bd, ROUND(p0,1) bp, TO_CHAR(dx,'YYYY-MM-DD') xd, ka, ROUND((rel-1)*100,1) rt
FROM pk JOIN equity_master m ON m.code=pk.code ORDER BY pk.code, pk.o
