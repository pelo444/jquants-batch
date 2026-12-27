'use strict';

/**
 * 調べたいこと(/journal の「調べたいこと」タブ)のDBアクセス。
 * カテゴリー → 調べたいこと → 日付ごとのコメント の3段。表の定義と約束は ddl/50_question_log.sql。
 *
 * 番号(Claude への指示で使う): カテゴリー 1 / 調べたいこと 1-3 / コメント 1-3-2。
 * 付けた番号は変えない・使い回さない。別のカテゴリーへ移したときだけ、移った先の新しい番号になる。
 *
 * JNL_QUESTION.STATUS は一番新しいコメント(日付、同じ日なら番号が大きいほう)の状態の写し。
 * コメントを書いた・直したあとに syncStatus で合わせる。
 */

const oracledb = require('oracledb');

const OBJ = { outFormat: oracledb.OUT_FORMAT_OBJECT };
const KINDS = ['NOTE', 'RESULT'];

class QuestionError extends Error {}

const clob = (v) => ({ val: v, type: oracledb.CLOB });
const outNum = { dir: oracledb.BIND_OUT, type: oracledb.NUMBER };

//------------------------------------------------------------------ 読む

/** 画面に出す全部。「条件と表」(DETAIL)は長いので、開いたときに fetchLogDetail で取る */
async function fetchAll(conn) {
  const cats = await conn.execute(
    `SELECT category_no, name, is_default FROM jnl_question_category ORDER BY category_no`, {}, OBJ);
  const qs = await conn.execute(
    `SELECT q.question_id, q.category_no, q.question_no, TO_CHAR(q.asked_date,'YYYY-MM-DD') AS asked_date, q.question, q.codes,
            q.decision_id, q.note_id, q.assignee, q.status, q.priority, q.parent_question_id,
            CASE WHEN p.question_id IS NOT NULL THEN p.category_no || '-' || p.question_no END AS parent_no
     FROM jnl_question q LEFT JOIN jnl_question p ON p.question_id = q.parent_question_id
     ORDER BY q.category_no, q.question_no`, {}, OBJ);
  const logs = await conn.execute(
    `SELECT log_id, question_id, log_no, TO_CHAR(log_date,'YYYY-MM-DD') AS log_date, kind, status, body, source_ref,
            CASE WHEN detail IS NULL THEN 0 ELSE 1 END AS has_detail
     FROM jnl_question_log ORDER BY question_id, log_date, log_no`,
    {}, { ...OBJ, fetchInfo: { BODY: { type: oracledb.STRING } } });
  const byQ = new Map();
  for (const x of logs.rows) {
    if (!byQ.has(x.QUESTION_ID)) byQ.set(x.QUESTION_ID, []);
    byQ.get(x.QUESTION_ID).push({
      logId: x.LOG_ID, logNo: x.LOG_NO, logDate: x.LOG_DATE, kind: x.KIND, status: x.STATUS,
      body: x.BODY, ref: x.SOURCE_REF, hasDetail: x.HAS_DETAIL === 1,
    });
  }
  return {
    categories: cats.rows.map((x) => ({ categoryNo: x.CATEGORY_NO, name: x.NAME, isDefault: x.IS_DEFAULT === 'Y' })),
    questions: qs.rows.map((x) => {
      const no = `${x.CATEGORY_NO}-${x.QUESTION_NO}`;
      return {
        questionId: x.QUESTION_ID, no, categoryNo: x.CATEGORY_NO, questionNo: x.QUESTION_NO,
        askedDate: x.ASKED_DATE, question: x.QUESTION, codes: x.CODES ? x.CODES.split(',') : [],
        decisionId: x.DECISION_ID, noteId: x.NOTE_ID, assignee: x.ASSIGNEE, status: x.STATUS, priority: x.PRIORITY,
        parentNo: x.PARENT_NO,
        logs: (byQ.get(x.QUESTION_ID) || []).map((l) => ({ ...l, no: `${no}-${l.logNo}` })),
      };
    }),
  };
}

async function fetchLogDetail(conn, logId) {
  const r = await conn.execute(`SELECT detail FROM jnl_question_log WHERE log_id = :id`, { id: logId },
    { ...OBJ, fetchInfo: { DETAIL: { type: oracledb.STRING } } });
  return r.rows.length ? { detail: r.rows[0].DETAIL } : null;
}

/** 判断・メモに付いた調べたいことの件数(カードに出す)と、終わっていない件数(タブに出す) */
async function fetchLinks(conn) {
  const r = await conn.execute(
    `SELECT decision_id, note_id, status FROM jnl_question WHERE decision_id IS NOT NULL OR note_id IS NOT NULL`, {}, OBJ);
  const c = await conn.execute(`SELECT COUNT(*) AS n FROM jnl_question WHERE status IN ('OPEN','DOING')`, {}, OBJ);
  return {
    openCount: c.rows[0].N,
    rows: r.rows.map((x) => ({ decisionId: x.DECISION_ID, noteId: x.NOTE_ID, open: x.STATUS === 'OPEN' || x.STATUS === 'DOING' })),
  };
}

/** 番号(1-3)から QUESTION_ID。無ければ null */
async function findByNo(conn, { categoryNo, questionNo }) {
  const r = await conn.execute(
    `SELECT question_id FROM jnl_question WHERE category_no = :c AND question_no = :n`, { c: categoryNo, n: questionNo }, OBJ);
  return r.rows.length ? r.rows[0].QUESTION_ID : null;
}

//------------------------------------------------------------------ カテゴリー

async function insertCategory(conn, name) {
  await conn.execute(`LOCK TABLE jnl_question_category IN EXCLUSIVE MODE`);
  const r = await conn.execute(`SELECT NVL(MAX(category_no), 0) + 1 AS n FROM jnl_question_category`, {}, OBJ);
  const no = r.rows[0].N;
  await conn.execute(`INSERT INTO jnl_question_category (category_no, name) VALUES (:no, :name)`, { no, name });
  return no;
}

async function renameCategory(conn, no, name) {
  const r = await conn.execute(
    `UPDATE jnl_question_category SET name = :name, updated_at = SYSTIMESTAMP WHERE category_no = :no`, { name, no });
  return r.rowsAffected > 0;
}

/** カテゴリーの中の次の番号を取る(行のロックを兼ねる)。categoryNo が null なら既定のカテゴリー */
async function nextQuestionNo(conn, categoryNo) {
  const r = await conn.execute(
    `UPDATE jnl_question_category SET last_question_no = last_question_no + 1
     WHERE ${categoryNo ? 'category_no = :c' : "is_default = 'Y'"}
     RETURNING category_no, last_question_no INTO :cat, :no`,
    { ...(categoryNo ? { c: categoryNo } : {}), cat: outNum, no: outNum });
  if (!r.rowsAffected) throw new QuestionError(categoryNo ? `カテゴリー ${categoryNo} がありません` : '既定のカテゴリーがありません');
  return { categoryNo: r.outBinds.cat[0], questionNo: r.outBinds.no[0] };
}

//------------------------------------------------------------------ 調べたいこと

/** 1件入れる。body があれば最初のコメントも入れる。commit は呼び出し側 */
async function insertQuestion(conn, q) {
  const n = await nextQuestionNo(conn, q.categoryNo || null);
  const status = q.status || 'OPEN';
  const r = await conn.execute(
    `INSERT INTO jnl_question (category_no, question_no, asked_date, question, codes, decision_id, note_id, assignee, priority, status, parent_question_id)
     VALUES (:categoryNo, :questionNo, TO_DATE(:askedDate,'YYYY-MM-DD'), :question, :codes, :decisionId, :noteId, :assignee, :priority, :status, :parentId)
     RETURNING question_id INTO :id`,
    {
      ...n, askedDate: q.askedDate, question: q.question, codes: q.codes || null,
      decisionId: q.decisionId || null, noteId: q.noteId || null, assignee: q.assignee || 'SELF', priority: q.priority || 2,
      status, parentId: q.parentId || null, id: outNum,
    });
  const questionId = r.outBinds.id[0];
  if (q.body) await insertLog(conn, questionId, { logDate: q.askedDate, kind: 'NOTE', status, body: q.body });
  return { questionId, no: `${n.categoryNo}-${n.questionNo}` };
}

/** 送られた項目だけ書き換える。カテゴリーが変わるときは、移った先の新しい番号を付ける */
async function updateQuestion(conn, id, u) {
  const cur = await conn.execute(
    `SELECT category_no, question_no FROM jnl_question WHERE question_id = :id FOR UPDATE`, { id }, OBJ);
  if (!cur.rows.length) return null;
  let no = { categoryNo: cur.rows[0].CATEGORY_NO, questionNo: cur.rows[0].QUESTION_NO };
  const sets = [];
  const binds = { id };
  const put = (col, key, v) => { sets.push(`${col} = :${key}`); binds[key] = v; };
  if ('question' in u) put('question', 'question', u.question);
  if ('codes' in u) put('codes', 'codes', u.codes);
  if ('assignee' in u) put('assignee', 'assignee', u.assignee);
  if ('priority' in u) put('priority', 'priority', u.priority);
  if ('parentId' in u) {
    if (u.parentId === id) throw new QuestionError('もとの調査に自分の番号は入れられません');
    put('parent_question_id', 'parentId', u.parentId);
  }
  if (u.categoryNo && u.categoryNo !== no.categoryNo) {
    no = await nextQuestionNo(conn, u.categoryNo);
    put('category_no', 'categoryNo', no.categoryNo);
    put('question_no', 'questionNo', no.questionNo);
  }
  if (sets.length) {
    await conn.execute(`UPDATE jnl_question SET ${sets.join(', ')}, updated_at = SYSTIMESTAMP WHERE question_id = :id`, binds);
  }
  return `${no.categoryNo}-${no.questionNo}`;
}

//------------------------------------------------------------------ コメント

async function syncStatus(conn, questionId) {
  await conn.execute(
    `UPDATE jnl_question q
     SET status = NVL((SELECT MAX(l.status) KEEP (DENSE_RANK LAST ORDER BY l.log_date, l.log_no)
                       FROM jnl_question_log l WHERE l.question_id = q.question_id), q.status),
         updated_at = SYSTIMESTAMP
     WHERE q.question_id = :id`, { id: questionId });
}

/** コメントを1件足す。番号は調べたいことの行をロックしてから取る。commit は呼び出し側 */
async function insertLog(conn, questionId, l) {
  const q = await conn.execute(
    `SELECT category_no, question_no, status FROM jnl_question WHERE question_id = :id FOR UPDATE`, { id: questionId }, OBJ);
  if (!q.rows.length) return null;
  const m = await conn.execute(
    `SELECT NVL(MAX(log_no), 0) + 1 AS n FROM jnl_question_log WHERE question_id = :id`, { id: questionId }, OBJ);
  const logNo = m.rows[0].N;
  const r = await conn.execute(
    `INSERT INTO jnl_question_log (question_id, log_no, log_date, kind, status, body, detail, source_ref)
     VALUES (:questionId, :logNo, TO_DATE(:logDate,'YYYY-MM-DD'), :kind, :status, :body, :detail, :sourceRef)
     RETURNING log_id INTO :logId`,
    {
      questionId, logNo, logDate: l.logDate, kind: l.kind || 'NOTE', status: l.status || q.rows[0].STATUS,
      body: clob(l.body), detail: clob(l.detail || null), sourceRef: l.ref || null, logId: outNum,
    });
  await syncStatus(conn, questionId);
  return { logId: r.outBinds.logId[0], no: `${q.rows[0].CATEGORY_NO}-${q.rows[0].QUESTION_NO}-${logNo}` };
}

async function updateLog(conn, logId, u) {
  const cur = await conn.execute(`SELECT question_id FROM jnl_question_log WHERE log_id = :id`, { id: logId }, OBJ);
  if (!cur.rows.length) return false;
  const sets = ['updated_at = SYSTIMESTAMP'];
  const binds = { id: logId };
  if ('logDate' in u) { sets.push(`log_date = TO_DATE(:logDate,'YYYY-MM-DD')`); binds.logDate = u.logDate; }
  if ('status' in u) { sets.push('status = :status'); binds.status = u.status; }
  if ('body' in u) { sets.push('body = :body'); binds.body = clob(u.body); }
  await conn.execute(`UPDATE jnl_question_log SET ${sets.join(', ')} WHERE log_id = :id`, binds);
  await syncStatus(conn, cur.rows[0].QUESTION_ID);
  return true;
}

/** カテゴリーの中に同じ文の調べたいことがあれば、その QUESTION_ID */
async function findByText(conn, categoryNo, question) {
  const r = await conn.execute(
    `SELECT MIN(question_id) AS id FROM jnl_question WHERE category_no = :c AND question = :q`, { c: categoryNo, q: question }, OBJ);
  return r.rows[0].ID;
}

/** 同じ本文のコメント・結果がもうあるか(answers.json を2回取り込んでも増えないように) */
async function hasLog(conn, questionId, body) {
  const r = await conn.execute(
    `SELECT body FROM jnl_question_log WHERE question_id = :id`, { id: questionId },
    { ...OBJ, fetchInfo: { BODY: { type: oracledb.STRING } } });
  return r.rows.some((x) => String(x.BODY).trim() === body.trim());
}

module.exports = {
  KINDS, QuestionError,
  fetchAll, fetchLogDetail, fetchLinks, findByNo,
  insertCategory, renameCategory, insertQuestion, updateQuestion, insertLog, updateLog, findByText, hasLog,
};
