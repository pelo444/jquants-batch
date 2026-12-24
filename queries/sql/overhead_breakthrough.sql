-- 上に待っていた厚い売りを突き抜けた銘柄の、その後の動き(2026-12-23)。記録は claude/overhead_breakthrough.md
--
-- 突き抜けた量(br、日分): 20営業日前の終値 c0 より上〜+15% の価格帯にあった出来高(20営業日前までの122営業日、
--   各日の出来高を安値〜高値に均等に配る)のうち、今の終値までに通り抜けた分 ÷ ふだんの出来高(20営業日前までの20日平均)
-- 起点: br が40日分以上に変わった日。同じ銘柄で60営業日以内の重なりは最初の1件
-- 対象: 売買代金(20日平均)1億円/日以上
-- 売買: 翌営業日の始値で買い、終値で +15% / −8% / 60営業日(理想の売買の定義)
-- 比べる相手(C): 同じ日の、売買代金1億円/日以上の銘柄から、起点の件数の2倍を無作為に
-- g='E' 起点 / 'C' 比べる相手。ab=1 20日間の出来高 ≧ 突き抜けた量、su=1 起点の日が急騰(出来高2倍以上かつ+5%以上)、
-- rb 20営業日の上昇率 1:5%未満 2:5〜10% 3:10〜20% 4:20%以上
-- n 件数 / w +15%に先に届いた / l −8%に先に届いた / sr 60営業日後の騰落率の合計 / sm 同じ日の中央値の合計
-- bt 同じ日の中央値を上回った件数 / ps プラスの件数
-- 重いので ORA_HASH(p.code,9) = 0〜9 に分けて1つずつ流す(1回約60秒)。2026-12-23 は 0・1・2 を流した
WITH p0 AS (SELECT p.code, p.price_date dt, p.open_price o, p.high_price h, p.low_price l, p.close_price c, p.volume v, p.turnover_value tv, NVL(EXP(SUM(LN(CASE WHEN p.adj_factor>0 THEN p.adj_factor ELSE 1 END)) OVER (PARTITION BY p.code ORDER BY p.price_date ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)),1) f FROM equity_price_daily p WHERE p.close_price>0 AND p.volume>0 AND ORA_HASH(p.code,9)=0 AND p.code IN (SELECT code FROM equity_master WHERE sector33_code<>'9999')),
a AS (SELECT /*+ MATERIALIZE */ code, dt, o*f o, h*f h, l*f l, c*f c, v/f v, tv, ROW_NUMBER() OVER (PARTITION BY code ORDER BY dt) n FROM p0),
s AS (SELECT a.*, LAG(c,20) OVER w c0, LAG(c) OVER w cp, AVG(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 39 PRECEDING AND 20 PRECEDING) v20r, AVG(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 20 PRECEDING AND 1 PRECEDING) v20p, SUM(v) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) sv, AVG(tv) OVER (PARTITION BY code ORDER BY n ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) tv20, LEAD(o) OVER w o1, LEAD(c,61) OVER w c60 FROM a WINDOW w AS (PARTITION BY code ORDER BY n)),
u AS (SELECT /*+ MATERIALIZE */ s.*, 100*(c60/o1-1) r60, MEDIAN(100*(c60/o1-1)) OVER (PARTITION BY dt) m60 FROM s WHERE n>=142 AND tv20>=1e8 AND o1>0 AND c60 IS NOT NULL),
cand AS (SELECT /*+ MATERIALIZE */ code, n, c, c0, v20r FROM u WHERE c>c0*1.01),
b AS (SELECT /*+ MATERIALIZE */ d.code, d.n, SUM(CASE WHEN q.h>q.l THEN q.v*GREATEST(0,LEAST(q.h,d.c0*1.15,d.c)-GREATEST(q.l,d.c0))/(q.h-q.l) WHEN q.l>d.c0 AND q.l<=LEAST(d.c0*1.15,d.c) THEN q.v ELSE 0 END)/MAX(d.v20r) br FROM cand d JOIN a q ON q.code=d.code AND q.n BETWEEN d.n-141 AND d.n-20 AND q.h>d.c0 GROUP BY d.code,d.n),
x AS (SELECT u.*, NVL(b.br,0) br, LAG(NVL(b.br,0)) OVER (PARTITION BY u.code ORDER BY u.n) pbr FROM u LEFT JOIN b ON b.code=u.code AND b.n=u.n),
cr AS (SELECT * FROM x WHERE br>=40 AND pbr<40),
e2 AS (SELECT /*+ MATERIALIZE */ code,n,dt,c,cp,c0,v,v20p,sv,v20r,br,o1,r60,m60 FROM cr MATCH_RECOGNIZE (PARTITION BY code ORDER BY n MEASURES FIRST(st.dt) dt, FIRST(st.n) n, FIRST(st.c) c, FIRST(st.cp) cp, FIRST(st.c0) c0, FIRST(st.v) v, FIRST(st.v20p) v20p, FIRST(st.sv) sv, FIRST(st.v20r) v20r, FIRST(st.br) br, FIRST(st.o1) o1, FIRST(st.r60) r60, FIRST(st.m60) m60 ONE ROW PER MATCH PATTERN (st tt*) DEFINE tt AS tt.n-FIRST(st.n)<=60)),
ec AS (SELECT dt, COUNT(*) k FROM e2 GROUP BY dt),
ct AS (SELECT /*+ MATERIALIZE */ * FROM (SELECT u.code,u.n,u.dt,u.o1,u.r60,u.m60, ec.k, ROW_NUMBER() OVER (PARTITION BY u.dt ORDER BY ORA_HASH(u.code||TO_CHAR(u.dt,'YYYYMMDD'),1000000)) rk FROM u JOIN ec ON ec.dt=u.dt) WHERE rk<=2*k),
al AS (SELECT 'E' g, code,n,dt,o1,r60,m60, CASE WHEN sv/v20r>=br THEN 1 ELSE 0 END ab, CASE WHEN v>=2*v20p AND c>=1.05*cp THEN 1 ELSE 0 END su, CASE WHEN c/c0<1.05 THEN 1 WHEN c/c0<1.1 THEN 2 WHEN c/c0<1.2 THEN 3 ELSE 4 END rb FROM e2 UNION ALL SELECT 'C', code,n,dt,o1,r60,m60,-1,-1,-1 FROM ct),
oc AS (SELECT /*+ MATERIALIZE */ al.g, al.code, al.n, MIN(CASE WHEN q.c>=1.15*al.o1 THEN q.n END) w, MIN(CASE WHEN q.c<=0.92*al.o1 THEN q.n END) ls FROM al JOIN a q ON q.code=al.code AND q.n BETWEEN al.n+1 AND al.n+60 GROUP BY al.g, al.code, al.n),
f AS (SELECT al.*, CASE WHEN oc.w IS NOT NULL AND (oc.ls IS NULL OR oc.w<oc.ls) THEN 'W' WHEN oc.ls IS NOT NULL THEN 'L' ELSE 'X' END res FROM al JOIN oc ON oc.g=al.g AND oc.code=al.code AND oc.n=al.n)
SELECT g, ab, su, rb, COUNT(*) n, SUM(CASE res WHEN 'W' THEN 1 ELSE 0 END) w, SUM(CASE res WHEN 'L' THEN 1 ELSE 0 END) l, ROUND(SUM(r60),1) sr, ROUND(SUM(m60),1) sm, SUM(CASE WHEN r60>m60 THEN 1 ELSE 0 END) bt, SUM(CASE WHEN r60>0 THEN 1 ELSE 0 END) ps FROM f GROUP BY GROUPING SETS ((g),(g,ab),(g,su),(g,rb)) HAVING g='E' OR (GROUPING(ab)=1 AND GROUPING(su)=1 AND GROUPING(rb)=1) ORDER BY 1,2,3,4
