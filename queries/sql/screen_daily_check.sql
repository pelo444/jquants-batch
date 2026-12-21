-- ふるいの判定結果を見る(SCREEN_DAILY / v_screen_latest、ddl/47)
-- CLAUDE_RO の run_select か scripts/claude-query.js で1文ずつ流す

-- 1. ふるいごと・判定日ごとの、当てはまる銘柄数(新しい日から)
SELECT d.screen_id, d.calc_date,
       COUNT(*) AS n_all,
       COUNT(CASE WHEN d.passed = 'Y' THEN 1 END) AS n_passed,
       COUNT(CASE WHEN d.passed = 'Y' AND d.since_date = d.calc_date THEN 1 END) AS n_new_today
FROM screen_daily d
GROUP BY d.screen_id, d.calc_date
ORDER BY d.screen_id, d.calc_date DESC;

-- 2. 直近2回連続増収増益に、いま当てはまる銘柄(当てはまり始めた日の新しい順)
SELECT code, co_name, sector33_name, market_name, val_num AS streak, val_text, since_date
FROM v_screen_latest
WHERE screen_id = 'earn_growth2' AND passed = 'Y'
ORDER BY since_date DESC, val_num DESC, code;

-- 3. 前の判定日から新しく当てはまった銘柄・外れた銘柄
SELECT c.code, m.co_name, m.sector33_name,
       CASE WHEN c.passed = 'Y' THEN '新しく当てはまった' ELSE '外れた' END AS change,
       c.val_text
FROM screen_daily c
JOIN screen_daily p ON p.screen_id = c.screen_id AND p.code = c.code
 AND p.calc_date = (SELECT MAX(x.calc_date) FROM screen_daily x WHERE x.screen_id = c.screen_id AND x.calc_date < c.calc_date)
LEFT JOIN equity_master m ON m.code = c.code
WHERE c.screen_id = 'earn_growth2'
  AND c.calc_date = (SELECT MAX(calc_date) FROM screen_daily WHERE screen_id = 'earn_growth2')
  AND c.passed <> p.passed
ORDER BY change, c.code;

-- 4. 大量保有ランクA・Bに、いま当てはまる銘柄(一番良いランク順、当てはまり始めた日の新しい順)
SELECT code, co_name, sector33_name, market_name, val_num AS best_rank_n, val_text, since_date
FROM v_screen_latest
WHERE screen_id = 'lvs_rank_ab' AND passed = 'Y'
ORDER BY val_num, since_date DESC, code;

-- 5. 2つのふるいの両方に当てはまる銘柄(掛け合わせの例)
SELECT e.code, e.co_name, e.sector33_name,
       e.val_text AS earn_growth2, l.val_text AS lvs_rank_ab
FROM v_screen_latest e
JOIN v_screen_latest l ON l.code = e.code AND l.screen_id = 'lvs_rank_ab' AND l.passed = 'Y'
WHERE e.screen_id = 'earn_growth2' AND e.passed = 'Y'
ORDER BY l.val_num, e.code;

-- 6. 上場来高値(直近20営業日以内)に、いま当てはまる銘柄(最高値に近い順)
SELECT code, co_name, sector33_name, market_name, val_num AS from_high_pct, val_text, since_date
FROM v_screen_latest
WHERE screen_id = 'ath20' AND passed = 'Y'
ORDER BY val_num DESC, code;

-- 7. 上場来高値の確認待ち: ほかのふるいと掛け合わせて残った銘柄のうち、2016-08より前が未確認のもの
--    (scripts/record-ath.js で記録する。ここでは earn_growth2 との掛け合わせの例)
SELECT a.code, a.co_name, a.val_text AS ath20, e.val_text AS earn_growth2
FROM v_screen_latest a
JOIN v_screen_latest e ON e.code = a.code AND e.screen_id = 'earn_growth2' AND e.passed = 'Y'
WHERE a.screen_id = 'ath20' AND a.passed = 'Y' AND a.val_text LIKE '%未確認%'
ORDER BY a.code;

-- 8. +15%までの上に出来高が少ない銘柄(上の出来高が少ない順)
SELECT code, co_name, sector33_name, market_name, val_num AS days_above, val_text, since_date
FROM v_screen_latest
WHERE screen_id = 'overhead15' AND passed = 'Y'
ORDER BY val_num, code;

-- 9. 4つのふるいの当てはまり方(銘柄ごとに、当てはまったふるいの数の多い順)
SELECT code, MAX(co_name) AS co_name,
       COUNT(CASE WHEN passed = 'Y' THEN 1 END) AS n_passed,
       MAX(CASE WHEN screen_id = 'earn_growth2' THEN passed END) AS earn_growth2,
       MAX(CASE WHEN screen_id = 'lvs_rank_ab'  THEN passed END) AS lvs_rank_ab,
       MAX(CASE WHEN screen_id = 'ath20'        THEN passed END) AS ath20,
       MAX(CASE WHEN screen_id = 'overhead15'   THEN passed END) AS overhead15
FROM v_screen_latest
GROUP BY code
HAVING COUNT(CASE WHEN passed = 'Y' THEN 1 END) >= 3
ORDER BY n_passed DESC, code;
