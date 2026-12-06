-- 大量保有報告書: 新規(書類種別1・4、保有割合5%超)のうち
--   保有目的に「重要提案」「経営」を含む保有者がいない
--   保有者に個人がいて、その個人に直近60日の取得の記録がない
-- 書類について、提出日の翌営業日の始値から60営業日以内に、高値が起点の1.2倍以上に届いた書類の一覧。
-- (2026-12-06 表R の R-4。届いた242件)
--
-- 列:
--   FIRST_PX            … その銘柄の株価データの初日(2016-08-01 はデータの始まり)
--   DAYS_SINCE_FIRST_PX … 起点の日 - FIRST_PX(暦日)。小さければ上場直後の報告
--   HIT_DAY             … 初めて1.2倍以上に届いた日(起点の日を1日目とした営業日数)
--   MAX_UP_PCT          … 60営業日の中でいちばん高い高値が、起点から何%上か
-- 株式分割は ADJ_FACTOR で調整。営業日の数え方は TOPIX_PRICE_DAILY の日付を使う。
WITH h AS (
  SELECT h.doc_id, h.hldr_seq, h.hldr_name, h.large_hldr_type_code ht, h.shs_ratio,
    CASE WHEN h.hldg_purp LIKE '%重要提案%' OR h.hldg_purp LIKE '%経営%' THEN 1 ELSE 0 END kw
  FROM large_volume_shareholder_holder h
), acq AS (
  SELECT doc_id, hldr_seq,
    MAX(CASE WHEN txn_type_code='1' AND mkt_code='1' THEN 1 ELSE 0 END) mb,
    MAX(CASE WHEN txn_type_code='1' AND mkt_code='2' THEN 1 ELSE 0 END) ob
  FROM large_volume_shareholder_acq_disp GROUP BY doc_id, hldr_seq
), d AS (
  SELECT p.doc_id, p.code, p.isr_name, p.sub_date,
    COALESCE(p.total_shs_ratio, CASE WHEN COUNT(*)=1 THEN SUM(h.shs_ratio) END) cur,
    MAX(h.kw) kw, MAX(CASE WHEN h.ht='1' THEN 1 ELSE 0 END) ind,
    MAX(CASE WHEN h.ht='1' AND a.mb=1 THEN 1 ELSE 0 END) ind_mb,
    MAX(CASE WHEN h.ht='1' AND a.ob=1 THEN 1 ELSE 0 END) ind_ob,
    MIN(CASE WHEN h.ht='1' THEN h.hldr_name END) ind_name
  FROM large_volume_shareholder p JOIN h ON h.doc_id=p.doc_id
  LEFT JOIN acq a ON a.doc_id=h.doc_id AND a.hldr_seq=h.hldr_seq
  WHERE p.large_hldg_type_code IN ('1','4')
  GROUP BY p.doc_id, p.code, p.isr_name, p.sub_date, p.total_shs_ratio
), e AS (
  SELECT * FROM d WHERE cur > 0.05 AND kw=0 AND ind=1 AND ind_mb=0 AND ind_ob=0
), cal AS (
  SELECT price_date, ROW_NUMBER() OVER (ORDER BY price_date) rn,
         LAG(price_date) OVER (ORDER BY price_date) prev_date
  FROM topix_price_daily WHERE price_date >= DATE '2021-06-01'
), w AS (
  SELECT e.*, c1.price_date d1, c1.rn rn1, c2.price_date d2
  FROM e JOIN cal c1 ON e.sub_date >= c1.prev_date AND e.sub_date < c1.price_date
  JOIN cal c2 ON c2.rn = c1.rn + 59
), x AS (
  SELECT w.doc_id, c.rn - w.rn1 + 1 dn, q.high_price,
    EXP(SUM(CASE WHEN q.price_date > w.d1 AND q.adj_factor > 0 THEN LN(q.adj_factor) ELSE 0 END)
        OVER (PARTITION BY w.doc_id ORDER BY q.price_date ROWS UNBOUNDED PRECEDING)) f,
    FIRST_VALUE(q.open_price) OVER (PARTITION BY w.doc_id ORDER BY q.price_date) o_first,
    FIRST_VALUE(q.price_date) OVER (PARTITION BY w.doc_id ORDER BY q.price_date) d_first, w.d1
  FROM w JOIN equity_price_daily q ON q.code=w.code AND q.price_date BETWEEN w.d1 AND w.d2
  JOIN cal c ON c.price_date=q.price_date
), per AS (
  SELECT doc_id, MIN(CASE WHEN high_price/(o_first*f) >= 1.2 THEN dn END) hit_day,
    ROUND((MAX(high_price/(o_first*f)) - 1)*100,1) max_up_pct
  FROM x WHERE d_first = d1 AND o_first > 0 AND high_price > 0 GROUP BY doc_id
), fp AS (
  SELECT code, MIN(price_date) first_px FROM equity_price_daily
  WHERE code IN (SELECT code FROM e) GROUP BY code
)
SELECT w.sub_date, SUBSTR(w.code,1,4) code, w.isr_name, w.ind_name, ROUND(w.cur*100,2) ratio,
  fp.first_px, w.d1 - fp.first_px AS days_since_first_px,
  per.hit_day, per.max_up_pct, w.doc_id
FROM per JOIN w ON w.doc_id=per.doc_id JOIN fp ON fp.code=w.code
WHERE per.hit_day IS NOT NULL
ORDER BY w.sub_date
