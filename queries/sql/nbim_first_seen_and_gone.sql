-- NBIM 日本株保有: 2021年以降に「はじめて登場した銘柄」と「消えた銘柄」
--
-- 【定義】
--   はじめて登場 … 取り込んだ全期間(2016年末〜)で一度も無く、その基準日に初めて載った銘柄
--   消えた       … その基準日の一つ前の基準日を最後に、以後一度も載っていない銘柄
--                  (途中で消えて後で戻った銘柄は、どちらにも入らない)
--   event_date は「登場した基準日」/「載らなくなった最初の基準日」。
--   2026-06-30(半期)の一つ前は 2025-12-31。
--
-- 【同じ会社の判定】銘柄コード(コードが無い会社は英語社名)。
--   そのため、持株会社化などでコードが変わった会社は「消えた」と「登場」の両方に出る
--   (例: LITALICO 6187 → 7366 は 2021年に両方に出る)。co_name_ja で見比べること。
--
-- 【消えた理由の手がかり】now_listed
--   N … 今は上場していない(TOB・合併・上場廃止など。NBIMが売ったとは限らない)
--   Y … 今も上場している(NBIMが手放した、またはベンチマークから外れた)
WITH e AS (
    SELECT NVL(code, company_name_en) AS k,
           MIN(as_of_date) AS first_date,
           MAX(as_of_date) AS last_date
    FROM nbim_equity_holding
    GROUP BY NVL(code, company_name_en)
),
dates AS (
    SELECT as_of_date,
           LEAD(as_of_date) OVER (ORDER BY as_of_date) AS next_date
    FROM (SELECT DISTINCT as_of_date FROM nbim_equity_holding)
),
ev AS (
    SELECT '登場' AS event, e.first_date AS event_date, e.k, e.first_date AS row_date
    FROM e
    WHERE e.first_date >= DATE '2021-12-31'
    UNION ALL
    SELECT '消えた', d.next_date, e.k, e.last_date
    FROM e
    JOIN dates d ON d.as_of_date = e.last_date
    WHERE d.next_date >= DATE '2021-12-31'
)
SELECT ev.event,
       TO_CHAR(ev.event_date, 'YYYY-MM-DD')              AS event_date,
       SUBSTR(h.code, 1, 4)                               AS code,
       NVL(h.co_name_ja, h.company_name_en)               AS name,
       h.company_name_en,
       h.sector,
       TO_CHAR(ev.row_date, 'YYYY-MM-DD')                 AS row_date,   -- 下の2列の基準日(登場時/最後に載った時)
       h.ownership_pct,
       ROUND(h.market_value_nok / 1e6, 1)                 AS value_mil_nok,
       CASE WHEN h.code IS NULL THEN NULL
            WHEN em.delisted_flag = 'N' THEN 'Y' ELSE 'N' END AS now_listed,
       em.market_name
FROM ev
JOIN nbim_equity_holding h
  ON h.as_of_date = ev.row_date
 AND NVL(h.code, h.company_name_en) = ev.k
LEFT JOIN equity_master em ON em.code = h.code
ORDER BY ev.event, ev.event_date, h.market_value_nok DESC
