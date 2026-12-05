--------------------------------------------------------------------------------
-- fn_nbim_name_key の修正: "K.K." 表記を社名の形として取り除く
-- 実行ユーザー: GD_JQUANTS
--
-- 【なぜ】(2026-12-05 初回投入で判明)
--   EQUITY_MASTER の英語名は "Showa Denko K.K." のように K.K. と書く会社がある。
--   ddl/42 の関数は英数字以外を区切りにするので "K" "K" の2語になり、
--   NBIM 側の "KK" と一致しなかった。初回の未解決29件のうち約10件がこれだった
--   (Showa Denko、Freee、Hennge、HEALIOS、Toyo Kanetsu など)。
--   それらは scripts/nbim_code_map_manual.csv に手で入れてあるので、
--   この修正は今後の新しいファイルで同じ漏れを減らすためのもの。
--
-- 【適用】このファイルを流すだけ(CREATE OR REPLACE)。
--   既に NBIM_CODE_MAP に入っている AUTO の行は変わらない。
--   付け直したいときは node src/loadNbim.js <csv> --rematch
--------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_nbim_name_key (
    p_name  IN VARCHAR2,
    p_loose IN NUMBER DEFAULT 0
) RETURN VARCHAR2 DETERMINISTIC
IS
    PRAGMA UDF;
    v VARCHAR2(4000);
BEGIN
    IF p_name IS NULL THEN
        RETURN NULL;
    END IF;
    v := ' ' || REGEXP_REPLACE(UPPER(p_name), '[^A-Z0-9]+', '  ') || ' ';
    -- "K.K." は "K" "K" の2語になるので、続いて現れたものを先に消す
    v := REGEXP_REPLACE(v, ' K  K ', ' ');
    v := REGEXP_REPLACE(v, ' (CO|LTD|CORP|CORPORATION|INC|INCORPORATED|LIMITED|KK|THE|COMPANY|COMPANIES|COS|AND|KABUSHIKI|KAISHA) ', ' ');
    v := REGEXP_REPLACE(v, ' (HD|HDS|HLDGS|HLDG|HDG|HOLDING) ', ' HOLDINGS ');
    v := REGEXP_REPLACE(v, ' GRP ', ' GROUP ');
    v := REGEXP_REPLACE(v, ' MFG ', ' MANUFACTURING ');
    IF p_loose = 1 THEN
        v := REGEXP_REPLACE(v, ' (HOLDINGS|GROUP) ', ' ');
    END IF;
    RETURN REPLACE(v, ' ', '');
END fn_nbim_name_key;
/
