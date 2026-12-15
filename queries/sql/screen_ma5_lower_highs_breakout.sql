-- 5日線をなぞって、山の切り下がりのあとの上抜け(山超え)とダブルボトムを探す(PL/SQL 無名ブロック)
--
-- 実行: GD_JQUANTS で SQL Developer の「スクリプトの実行」(F5) または SQLcl
--
-- 用語
--   5日線      : 分割調整後の終値の5営業日単純平均(個別チャートの青線と同じ)。最初の4日は引かない
--   下限(谷1)  : 前の山を確定してからの5日線の最安値(v_trough)
--   山の候補   : 下限をつけてからの5日線の最高値(v_cand)。ダブルボトムではネックライン
--   谷2        : ネックラインをつけてからの5日線の最安値(v_pull)
--   山の確定   : 5日線が下限を割った時点で、それまでの山の候補を山として確定する
--                (下げに転じても、下限を割るまでは押し目として扱い、山とみなさない)
--
-- 当たり
--   山超え       : 山が c_min_cycles 回以上続けて切り下がったあと、5日線が確定した直近の山を超えた日
--                  (同じ山では1回だけ)
--   ダブルボトム : 同じく山の切り下がりが続いたあと、谷2 が 谷1 から c_max_gap 以内の上で止まり、
--                  ネックラインから c_min_pull 以上押していて、5日線がネックラインを超えた日
--                  (同じネックラインでは1回だけ。谷2 が 谷1 を割った場合は山超えの流れに入る)
--
-- 仮に置いた数字(DECLARE の中。ここを書き換える)
--   c_months     何ヶ月遡るか 12
--   c_code       銘柄コード。NULL で全銘柄
--   c_since      この日以降の当たりだけ表示(例: TRUNC(SYSDATE) - 7)。NULL で全部
--   c_min_cycles 切り下がる山がいくつ続いたら突破を待つか 2
--   c_max_gap    谷2 は 谷1 から何%上までか 0.03(仮の値)
--   c_min_pull   ネックラインから 谷2 まで何%以上押したか 0.03(仮の値)
--
-- 出力
--   当たりの種類・コード・社名・33業種・当たりの日・5日線・調整後終値・直近の山(またはネックラインと谷1・谷2)
--   並びは 33業種コード順、同じ業種の中ではコード順
--
-- 読むときの注意
--   分割調整は期間の最後の日を基準にしているので、個別チャートの値(最新日基準)と一致する
--   山・谷・ネックラインの値はすべて5日線の値で、終値ではない
--   当たりの判定は、山の候補・押し目・下限を更新する前の値で行う
--
-- 2026-11-29 作成。同じ判定を CLAUDE_RO の SELECT で再現したもの(MODEL 句)でも、
-- トヨタ(72030)は 2026-07-07 が山超えの当たり、2026-05-26 は当たりにならないことを確認

SET SERVEROUTPUT ON SIZE UNLIMITED
DECLARE
  c_months     CONSTANT PLS_INTEGER  := 12;       -- 何ヶ月遡るか
  c_code       CONSTANT VARCHAR2(10) := '72030';  -- NULL にすると全銘柄
  c_since      CONSTANT DATE         := NULL;     -- この日以降の当たりだけ表示（例: TRUNC(SYSDATE) - 7）
  c_min_cycles CONSTANT PLS_INTEGER  := 2;        -- 切り下がる山がいくつ続いたら突破を待つか
  c_max_gap    CONSTANT NUMBER       := 0.03;     -- ダブルボトム：2つ目の谷は1つ目の谷から何%上までか（仮の値）
  c_min_pull   CONSTANT NUMBER       := 0.03;     -- ダブルボトム：ネックラインから2つ目の谷まで何%以上押したか（仮の値）

  TYPE t_dates IS TABLE OF DATE;
  TYPE t_nums  IS TABLE OF NUMBER;
  v_dates t_dates;
  v_c     t_nums;    -- 5日線
  v_close t_nums;    -- 調整後終値（表示用）

  v_end       DATE;
  v_trough    NUMBER;        -- 直近の下限（前の山を確定してからの最安値）＝1つ目の谷
  v_cand      NUMBER;        -- 山の候補（下限をつけてからの最高値）＝ネックライン
  v_cand_date DATE;
  v_pull      NUMBER;        -- ネックラインをつけてからの最安値＝2つ目の谷
  v_peak      NUMBER;        -- 確定した直近の山
  v_peak_date DATE;
  v_chain     PLS_INTEGER;   -- 切り下がる山がいくつ続いているか
  v_first     NUMBER;        -- 連続の最初の山（表示用）
  v_done      BOOLEAN;       -- 山超え：同じ山で2回出さないため
  v_done_db   BOOLEAN;       -- ダブルボトム：同じネックラインで2回出さないため
  v_cnt       PLS_INTEGER := 0;
BEGIN
  SELECT MAX(price_date) INTO v_end FROM equity_price_daily;

  FOR rc IN (SELECT e.code, m.co_name, m.sector33_code, m.sector33_name
               FROM (SELECT DISTINCT code
                       FROM equity_price_daily
                      WHERE price_date > ADD_MONTHS(v_end, -c_months)
                        AND (c_code IS NULL OR code = c_code)) e
               LEFT JOIN equity_master m ON m.code = e.code
              ORDER BY m.sector33_code, e.code) LOOP

    SELECT price_date, ma5, adj_c
      BULK COLLECT INTO v_dates, v_c, v_close
      FROM (
        SELECT price_date, adj_c,
               AVG(adj_c) OVER (ORDER BY price_date ROWS BETWEEN 4 PRECEDING AND CURRENT ROW) AS ma5,
               ROW_NUMBER() OVER (ORDER BY price_date) AS rn
          FROM (
            SELECT price_date,
                   close_price * NVL(EXP(SUM(LN(adj_factor)) OVER (ORDER BY price_date
                         ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)), 1) AS adj_c
              FROM equity_price_daily
             WHERE code = rc.code
               AND price_date > ADD_MONTHS(v_end, -c_months)
               AND close_price IS NOT NULL
          )
      )
     WHERE rn >= 5          -- 5日そろわない最初の4日は、チャートと同じく線を引かない
     ORDER BY price_date;

    v_trough := NULL; v_cand := NULL; v_cand_date := NULL; v_pull := NULL;
    v_peak := NULL; v_peak_date := NULL;
    v_chain := 0; v_first := NULL; v_done := FALSE; v_done_db := FALSE;

    FOR i IN 1 .. v_c.COUNT LOOP

      -- 当たり1：切り下がる山が続いたあと、5日線が確定した直近の山を超えた
      IF NOT v_done AND v_chain >= c_min_cycles AND v_c(i) > v_peak THEN
        v_done := TRUE;
        IF c_since IS NULL OR v_dates(i) >= c_since THEN
          DBMS_OUTPUT.PUT_LINE(
               '山超え　　　 ' || rc.code
            || '  ' || NVL(rc.co_name, '(社名なし)')
            || '  [' || NVL(rc.sector33_name, '-') || ']'
            || '  当たり ' || TO_CHAR(v_dates(i), 'YYYY-MM-DD')
            || '  5日線 '  || TO_CHAR(v_c(i), 'FM999,990.00')
            || '  終値 '   || TO_CHAR(v_close(i), 'FM999,990')
            || '  直近の山(5日線) ' || TO_CHAR(v_peak_date, 'YYYY-MM-DD') || ' ' || TO_CHAR(v_peak, 'FM999,990.00')
            || '  連続 ' || v_chain || '（最初の山 ' || TO_CHAR(v_first, 'FM999,990.00') || '）');
          v_cnt := v_cnt + 1;
        END IF;
      END IF;

      -- 当たり2：ダブルボトム。2つ目の谷が1つ目と同じか上で止まり、5日線がネックラインを超えた
      IF NOT v_done_db
         AND v_chain >= c_min_cycles
         AND v_cand IS NOT NULL AND v_pull IS NOT NULL
         AND v_pull <= v_trough * (1 + c_max_gap)     -- 2つ目の谷が1つ目に近い
         AND v_pull <= v_cand * (1 - c_min_pull)      -- ネックラインから十分押した
         AND v_c(i) > v_cand THEN                     -- ネックラインを超えた
        v_done_db := TRUE;
        IF c_since IS NULL OR v_dates(i) >= c_since THEN
          DBMS_OUTPUT.PUT_LINE(
               'ダブルボトム ' || rc.code
            || '  ' || NVL(rc.co_name, '(社名なし)')
            || '  [' || NVL(rc.sector33_name, '-') || ']'
            || '  当たり ' || TO_CHAR(v_dates(i), 'YYYY-MM-DD')
            || '  5日線 '  || TO_CHAR(v_c(i), 'FM999,990.00')
            || '  終値 '   || TO_CHAR(v_close(i), 'FM999,990')
            || '  ネックライン(5日線) ' || TO_CHAR(v_cand_date, 'YYYY-MM-DD') || ' ' || TO_CHAR(v_cand, 'FM999,990.00')
            || '  谷1 ' || TO_CHAR(v_trough, 'FM999,990.00')
            || '  谷2 ' || TO_CHAR(v_pull, 'FM999,990.00'));
          v_cnt := v_cnt + 1;
        END IF;
      END IF;

      IF v_trough IS NULL THEN
        v_trough := v_c(i);                               -- 最初の日

      ELSIF v_c(i) < v_trough THEN
        -- 直近の下限を割った：下限をつけたあとに上げていたなら、その最高値を山として確定
        IF v_cand IS NOT NULL THEN
          IF v_peak IS NOT NULL AND v_cand < v_peak THEN
            v_chain := v_chain + 1;                       -- 前の山より低い：連続を伸ばす
          ELSE
            v_chain := 1;                                 -- 最初の山、または前より高い：数え直し
            v_first := v_cand;
          END IF;
          v_peak      := v_cand;
          v_peak_date := v_cand_date;
          v_done      := FALSE;
        END IF;
        v_trough    := v_c(i);                            -- 新しい下限。山の候補と押し目は測り直し
        v_cand      := NULL;
        v_cand_date := NULL;
        v_pull      := NULL;
        v_done_db   := FALSE;

      ELSIF v_cand IS NULL OR v_c(i) > v_cand THEN
        -- 下限より上で最高値を更新：ネックラインの候補を更新し、押し目は測り直し
        v_cand      := v_c(i);
        v_cand_date := v_dates(i);
        v_pull      := NULL;

      ELSE
        -- ネックラインより下、下限より上：2つ目の谷の候補を更新
        v_pull := LEAST(NVL(v_pull, v_c(i)), v_c(i));
      END IF;

    END LOOP;
  END LOOP;

  DBMS_OUTPUT.PUT_LINE(v_cnt || ' 件');
END;
/
