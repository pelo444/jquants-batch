--------------------------------------------------------------------------------
-- 調べたいことを「カテゴリー → 調べたいこと → 日付ごとのコメント」の3段にする
-- 実行ユーザー: 1〜4節は GD_JQUANTS、5節は CLAUDE_RO
-- SQL Developer なら「スクリプトの実行(F5)」。1回だけ流す
--
-- 【番号】(2026-12-27 PELO。Claude への指示で使う)
--   カテゴリー 1 / 調べたいこと 1-3 / コメント 1-3-2。どれも一度付けたら変えず、使い回さない。
--   調べたいことを別のカテゴリーへ移したときだけ、移った先の新しい番号になる(元の番号は欠番)。
--
-- 【状態】
--   コメントごとに、その日の状態を残す(JNL_QUESTION_LOG.STATUS)。
--   JNL_QUESTION.STATUS は一番新しいコメントの状態の写し。画面が書き換える。
--
-- 【今まで入っていた行】(4節)
--   すべてカテゴリー6「気になる疑問」に入れ、QUESTION_ID の順に 6-1 から番号を付ける。
--   BACKGROUND(なぜ知りたいか)は最初のコメント、ANSWER(答え)は「結果」の行に写す。
--   元の列(BACKGROUND・ANSWER・ANSWER_REF・ANSWERED_BY・ANSWERED_AT)は残すが、画面はもう使わない。
--
-- 前提: ddl/27_journal_questions.sql を実行済み。
--------------------------------------------------------------------------------


--------------------------------------------------------------------------------
-- 1. カテゴリー
--------------------------------------------------------------------------------
CREATE TABLE jnl_question_category (
    category_no       NUMBER             NOT NULL,
    name              VARCHAR2(100 CHAR) NOT NULL,
    is_default        VARCHAR2(1)        DEFAULT 'N' NOT NULL,
    last_question_no  NUMBER             DEFAULT 0 NOT NULL,
    created_at        TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at        TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT jnl_question_category_pk PRIMARY KEY (category_no),
    CONSTRAINT jnl_question_category_name_uk UNIQUE (name),
    CONSTRAINT jnl_question_category_def_ck CHECK (is_default IN ('Y', 'N'))
);

COMMENT ON TABLE jnl_question_category IS '調べたいことのカテゴリー。番号は変えない・使い回さない。名前は画面で変えられる';
COMMENT ON COLUMN jnl_question_category.category_no IS 'カテゴリーの番号(1 から)';
COMMENT ON COLUMN jnl_question_category.is_default IS 'Y=判断・メモと一緒に書いた調べたいことを入れるカテゴリー(1つだけ)';
COMMENT ON COLUMN jnl_question_category.last_question_no IS 'このカテゴリーで最後に付けた調べたいことの番号(移した分も数える)';

INSERT INTO jnl_question_category (category_no, name) VALUES (1, '買うきっかけとその後');
INSERT INTO jnl_question_category (category_no, name) VALUES (2, '売り方・損を避ける');
INSERT INTO jnl_question_category (category_no, name) VALUES (3, '決算・開示');
INSERT INTO jnl_question_category (category_no, name) VALUES (4, '信用残・空売り・投資部門');
INSERT INTO jnl_question_category (category_no, name) VALUES (5, '相場全体・業種');
INSERT INTO jnl_question_category (category_no, name, is_default) VALUES (6, '気になる疑問', 'Y');


--------------------------------------------------------------------------------
-- 2. 調べたいことに番号と、もとの調査を足す
--------------------------------------------------------------------------------
ALTER TABLE jnl_question ADD (
    category_no         NUMBER,
    question_no         NUMBER,
    parent_question_id  NUMBER
);

MERGE INTO jnl_question q
USING (SELECT question_id, ROW_NUMBER() OVER (ORDER BY question_id) AS rn FROM jnl_question) s
ON (q.question_id = s.question_id)
WHEN MATCHED THEN UPDATE SET q.category_no = 6, q.question_no = s.rn;

UPDATE jnl_question_category
   SET last_question_no = (SELECT COUNT(*) FROM jnl_question)
 WHERE category_no = 6;

ALTER TABLE jnl_question MODIFY (category_no NOT NULL, question_no NOT NULL);
ALTER TABLE jnl_question ADD CONSTRAINT jnl_question_category_fk
    FOREIGN KEY (category_no) REFERENCES jnl_question_category (category_no);
ALTER TABLE jnl_question ADD CONSTRAINT jnl_question_parent_fk
    FOREIGN KEY (parent_question_id) REFERENCES jnl_question (question_id);
ALTER TABLE jnl_question ADD CONSTRAINT jnl_question_no_uk UNIQUE (category_no, question_no);

COMMENT ON COLUMN jnl_question.category_no IS 'カテゴリーの番号';
COMMENT ON COLUMN jnl_question.question_no IS 'カテゴリーの中の番号。画面では CATEGORY_NO-QUESTION_NO(例: 1-3)';
COMMENT ON COLUMN jnl_question.parent_question_id IS 'もとの調査(別パターンとして派生させたとき)';
COMMENT ON COLUMN jnl_question.status IS '今の状態。一番新しいコメント(JNL_QUESTION_LOG)の状態の写し';


--------------------------------------------------------------------------------
-- 3. 日付ごとのコメント
--------------------------------------------------------------------------------
CREATE TABLE jnl_question_log (
    log_id       NUMBER GENERATED ALWAYS AS IDENTITY,
    question_id  NUMBER       NOT NULL,
    log_no       NUMBER       NOT NULL,
    log_date     DATE         NOT NULL,
    kind         VARCHAR2(10) DEFAULT 'NOTE' NOT NULL,
    status       VARCHAR2(10) NOT NULL,
    body         CLOB         NOT NULL,
    detail       CLOB,
    source_ref   VARCHAR2(1000 CHAR),
    created_at   TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    updated_at   TIMESTAMP DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT jnl_question_log_pk PRIMARY KEY (log_id),
    CONSTRAINT jnl_question_log_no_uk UNIQUE (question_id, log_no),
    CONSTRAINT jnl_question_log_q_fk FOREIGN KEY (question_id) REFERENCES jnl_question (question_id),
    CONSTRAINT jnl_question_log_kind_ck CHECK (kind IN ('NOTE', 'RESULT')),
    CONSTRAINT jnl_question_log_status_ck CHECK (status IN ('OPEN', 'DOING', 'DONE', 'DROPPED'))
);

COMMENT ON TABLE jnl_question_log IS '調べたいことに付ける日付ごとのコメント。いつでも直せる';
COMMENT ON COLUMN jnl_question_log.log_no IS '調べたいことの中の番号。画面では 1-3-2 の形';
COMMENT ON COLUMN jnl_question_log.kind IS 'NOTE=自分のコメント、RESULT=調査の結果';
COMMENT ON COLUMN jnl_question_log.status IS 'その日の状態。OPEN=未着手、DOING=調査中、DONE=答えあり、DROPPED=見送り';
COMMENT ON COLUMN jnl_question_log.body IS 'コメント、または結果の要点';
COMMENT ON COLUMN jnl_question_log.detail IS '条件と表(RESULT のとき。見出し ##、箇条書き -、表 | | の書き方)';
COMMENT ON COLUMN jnl_question_log.source_ref IS '元の会話・資料・SQLの場所';


--------------------------------------------------------------------------------
-- 4. 今まで入っていた内容を写す + CLAUDE_RO への権限
--------------------------------------------------------------------------------
INSERT INTO jnl_question_log (question_id, log_no, log_date, kind, status, body)
SELECT question_id, 1, asked_date, 'NOTE',
       CASE WHEN answer IS NULL THEN status ELSE 'OPEN' END,
       TO_CLOB(background)
  FROM jnl_question
 WHERE background IS NOT NULL;

-- 答えの1行目を要点、2行目からを「条件と表」に分ける。ANSWERED_AT は UTC なので9時間足す
INSERT INTO jnl_question_log (question_id, log_no, log_date, kind, status, body, detail, source_ref)
SELECT question_id, CASE WHEN background IS NULL THEN 1 ELSE 2 END,
       TRUNC(CAST(NVL(answered_at, updated_at) AS DATE) + 9/24), 'RESULT', status,
       CASE WHEN DBMS_LOB.INSTR(answer, CHR(10)) > 1
            THEN SUBSTR(answer, 1, DBMS_LOB.INSTR(answer, CHR(10)) - 1)
            ELSE answer END,
       CASE WHEN DBMS_LOB.INSTR(answer, CHR(10)) > 1
            THEN SUBSTR(answer, DBMS_LOB.INSTR(answer, CHR(10)) + 1) END,
       answer_ref
  FROM jnl_question
 WHERE answer IS NOT NULL;

COMMIT;

GRANT SELECT ON jnl_question_category TO claude_ro;
GRANT SELECT ON jnl_question_log TO claude_ro;


--------------------------------------------------------------------------------
-- 5. シノニム(CLAUDE_RO で接続し直して実行)
--   先に SELECT USER FROM dual; で CLAUDE_RO であることを確認する
--------------------------------------------------------------------------------
-- SELECT USER FROM dual;
CREATE OR REPLACE SYNONYM jnl_question_category FOR gd_jquants.jnl_question_category;
CREATE OR REPLACE SYNONYM jnl_question_log FOR gd_jquants.jnl_question_log;
