-- 2組目(2026-11-29、PELOが「軌道にのったらこれ」とした数字): 9-A/9-E +15%/-8%、9-D 最高値から5%、9-E の引き上げは +6% のまま
-- 売り方3つ(9-A / 9-D / 9-E)を、全銘柄・全日の起点に当てはめたときの損益(2026-11-29)
--   対象   : 株式(equity_master の sector33_code <> '9999')。いま上場している銘柄のみ
--   期間   : 2025-11-28 以降の株価。起点は60営業日先までデータがある日
--   起点   : n 行目の日。買値は n+1 行目の始値(分割調整後)
--   判定   : 終値だけ。ラインを越えた日の終値で手放す。60営業日目に届かなければその日の終値で手放す
--   9-A    : +15% 利確 / -8% 損切り
--   9-D    : 買値と買ってからの終値の最高値から 5% 下げたら手放す(利確・固定の損切りなし)
--   9-E    : +15% / -8% で始め、終値が +6% に届いたら翌日から損切りラインを買値へ
--   営業日 : 終値がある日を1日と数える
--   CLAUDE_RO の run_select(120秒)に収めるため、銘柄コードで区切って流す
--   (〜30000, 30000〜40000, ..., 90000〜 の8つ。下の code の条件を差し替える)
WITH px AS (
 SELECT code, price_date, open_price*f o, close_price*f c, ROW_NUMBER() OVER (PARTITION BY code ORDER BY price_date) n
 FROM (SELECT p.code, p.price_date, p.open_price, p.close_price,
         NVL(EXP(SUM(LN(p.adj_factor)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) f
       FROM equity_price_daily p
       WHERE p.price_date >= DATE '2025-11-28' AND p.close_price IS NOT NULL
         AND p.code IN (SELECT code FROM equity_master WHERE sector33_code <> '9999')
         AND p.code >= '30000' AND p.code < '40000')
), mx AS (SELECT code, MAX(n) mn FROM px GROUP BY code),
st AS (SELECT a.code, a.n n0, b.o p0 FROM px a JOIN px b ON b.code=a.code AND b.n=a.n+1 JOIN mx ON mx.code=a.code WHERE a.n+60<=mx.mn AND b.o>0),
fw AS (SELECT s.code, s.n0, f.n-s.n0 k, f.c/s.p0 rel FROM st s JOIN px f ON f.code=s.code AND f.n BETWEEN s.n0+1 AND s.n0+60),
f2 AS (SELECT code,n0,k,rel,
  MIN(CASE WHEN rel>=1.06 THEN k END) OVER (PARTITION BY code,n0) kt,
  GREATEST(1, MAX(rel) OVER (PARTITION BY code,n0 ORDER BY k ROWS UNBOUNDED PRECEDING)) pk FROM fw),
f3 AS (SELECT code,n0,k,rel,kt,
  MIN(CASE WHEN rel>=1.15 OR rel<=0.92 OR k=60 THEN k END) OVER (PARTITION BY code,n0) ka,
  MIN(CASE WHEN rel<=0.95*pk OR k=60 THEN k END) OVER (PARTITION BY code,n0) kd,
  MIN(CASE WHEN rel>=1.15 OR rel<=0.92 OR (k>kt AND rel<=1) OR k=60 THEN k END) OVER (PARTITION BY code,n0) ke FROM f2),
ex AS (SELECT code,n0, MAX(kt) kt,
  MAX(ka) ka, MAX(CASE WHEN k=ka THEN rel END)-1 ra,
  MAX(kd) kd, MAX(CASE WHEN k=kd THEN rel END)-1 rd,
  MAX(ke) ke, MAX(CASE WHEN k=ke THEN rel END)-1 re FROM f3 GROUP BY code,n0),
lg AS (
 SELECT 'A' rule, CASE WHEN ka=60 THEN '期限' WHEN ra>=0.15 THEN '利確' ELSE '損切り' END rsn, ka days, ra r FROM ex
 UNION ALL SELECT 'D', CASE WHEN kd=60 THEN '期限' ELSE '高値から5%' END, kd, rd FROM ex
 UNION ALL SELECT 'E', CASE WHEN ke=60 THEN '期限' WHEN re>=0.15 THEN '利確' WHEN kt IS NOT NULL AND ke>kt THEN '買値割れ' ELSE '損切り' END, ke, re FROM ex)
SELECT rule, rsn, COUNT(*) n, ROUND(SUM(r),4) sr, SUM(days) sd,
 SUM(CASE WHEN r>0 THEN 1 ELSE 0 END) npos, ROUND(SUM(CASE WHEN r>0 THEN r END),4) spos,
 SUM(CASE WHEN r<0 THEN 1 ELSE 0 END) nneg, ROUND(SUM(CASE WHEN r<0 THEN r END),4) sneg
FROM lg GROUP BY rule, rsn ORDER BY rule, rsn
