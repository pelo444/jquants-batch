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
