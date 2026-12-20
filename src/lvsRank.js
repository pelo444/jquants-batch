'use strict';

/**
 * 大量保有報告書のランク(A〜E)の定義と、書類ごとに種類・グループを決めるSQL。
 *
 * シグナル画面の「大量保有」タブ(src/web/demandQuery.js の fetchLvsRankList)と、
 * 日次のふるい lvs_rank_ab(src/screens/index.js)の両方がここを使う(2026-12-20 に demandQuery.js から移した)。
 * ランクの対応表を2か所に書かないため。
 */

//------------------------------------------------------------------
// 大量保有タブのランク(唯一の定義場所。2026-12-06 決定)
//
// 「種類 × グループ」の10通りを、表X(TOPIX構成銘柄、2021-07〜2026-10 提出分)の
// 「翌営業日の始値 → 40営業日後の始値」の騰落率の中央値が高い順に並べ、2つずつ A〜E にした。
// 決まった表として持つ(毎回計算し直さない)。TOPIX構成銘柄でない銘柄にも同じランクを付ける。
// 新規・増加に当たらない書類(新規で5%超でない・減少・変わらずなど)はランクなし。訂正報告書は一覧に出さない。
//
// 表Xを集計した時点のキーワードは「語を含むか」だった。いまのグループ判定は
// LVS_TEXT_LABEL(ddl/45)の印が POS の文だけをキーワードありにしている。
//------------------------------------------------------------------
const LVS_RANK = {
  'NEW:IND_MKT':   { rank: 'A', medianPct: 6.40 },
  'INC:IND_MKT':   { rank: 'A', medianPct: 3.58 },
  'NEW:IND_NOACQ': { rank: 'B', medianPct: 2.16 },
  'INC:KW':        { rank: 'B', medianPct: 2.06 },
  'NEW:KW':        { rank: 'C', medianPct: 1.95 },
  'INC:OTHER':     { rank: 'C', medianPct: 1.31 },
  'NEW:OTHER':     { rank: 'D', medianPct: 0.89 },
  'INC:IND_NOACQ': { rank: 'D', medianPct: 0.20 },
  'NEW:IND_OFF':   { rank: 'E', medianPct: -0.27 },
  'INC:IND_OFF':   { rank: 'E', medianPct: -0.93 },
};

/** 種類・グループの日本語(ふるいの文に使う) */
const EV_LABEL = { NEW: '新規', INC: '増加' };
const GRP_LABEL = {
  KW: 'キーワードあり',
  IND_MKT: '個人・市場内取得',
  IND_OFF: '個人・市場外取得だけ',
  IND_NOACQ: '個人・取得の記録なし',
  OTHER: '個人以外・キーワードなし',
};

/** 種類(ev)とグループ(grp)の列から、ランクの文字(A〜E)を出す CASE 式 */
function rankCaseSql(evCol, grpCol) {
  const whens = Object.entries(LVS_RANK).map(([key, v]) => {
    const [ev, grp] = key.split(':');
    return `WHEN ${evCol} = '${ev}' AND ${grpCol} = '${grp}' THEN '${v.rank}'`;
  });
  return `CASE ${whens.join(' ')} END`;
}

/** 文字の対応(EV_LABEL など)を CASE 式にする */
function labelCaseSql(col, map) {
  return `CASE ${col} ${Object.entries(map).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(' ')} END`;
}

/**
 * 大量保有報告書を1通＝1行で出し、種類・グループを付けるSQLを組み立てる(ランクは LVS_RANK で付ける)。
 *
 * 期間: docsWhere で決める(提出日の条件。LARGE_VOLUME_SHAREHOLDER の別名は p)。
 * 訂正報告書(大量保有書類種別6)は出さない。
 * 種類(ev。上から順に当てはめる):
 *   NEW     新規(書類種別1・4)で保有割合5%超
 *   NEW_LOW 新規だが保有割合が5%超でない、または割合が取れない
 *   INC     変更(2・3・5)で保有割合が前回より増えた
 *   DEC5    減少で、前回5%超 → 今回5%以下
 *   DEC     それ以外の減少
 *   SAME    前回と同じ
 *   null    今回か前回の割合が取れない(保有者2名以上で合計欄が空)
 *   保有割合は書類の合計欄、空なら保有者1名の割合で補う(large_volume_ratio_nulls の補完条件)。
 * グループ(種類が NEW・INC のときだけ。上から順に当てはめる):
 *   KW        保有者のだれかの保有目的か重要提案行為等が、LVS_TEXT_LABEL で POS の文
 *             (表にまだ無い文は、語を含んでいれば POS とみなし、unlabeled を立てる)
 *   IND_MKT   保有者に個人がいて、その個人が直近60日に市場内で取得している
 *   IND_OFF   個人の取得がすべて市場外
 *   IND_NOACQ 個人に取得の記録がない
 *   OTHER     個人以外・キーワードなし
 * TOPIX: 銘柄マスタの今の規模区分が 'TOPIX%'(提出日時点ではない)。
 * 上場廃止の銘柄(銘柄マスタの delisted_flag = 'Y')は出さない(2026-12-14)。
 *
 * @param {object} opt
 * @param {string} opt.docsWhere 書類を絞る条件(例: "p.sub_date >= ...")。バインド変数は呼び出し側で渡す
 * @param {boolean} [opt.orderBy] 提出日の新しい順に並べるか
 * @returns {string} SQL(列: doc_id, sub_date, code, co_name, market_name, sector33_name, scale_category,
 *                   is_topix, large_hldg_type_code, ev, grp, unlabeled)
 */
function buildLvsDocSql({ docsWhere, orderBy = false }) {
  return `WITH docs AS (
        SELECT p.doc_id, p.code, p.sub_date, p.large_hldg_type_code t,
               p.total_shs_ratio, p.total_shs_ratio_last
        FROM large_volume_shareholder p
        WHERE ${docsWhere}
          AND p.large_hldg_type_code <> '6'   -- 訂正報告書は一覧に出さない(2026-12-06)
     ), hl AS (
        SELECT h.doc_id, h.hldr_seq, h.large_hldr_type_code ht, h.shs_ratio, h.shs_ratio_last,
               CASE WHEN h.hldg_purp LIKE '%重要提案%' OR h.hldg_purp LIKE '%経営%'
                    THEN STANDARD_HASH(DBMS_LOB.SUBSTR(h.hldg_purp, 32767, 1), 'SHA256') END purp_key,
               CASE WHEN h.imp_prop LIKE '%重要提案%' OR h.imp_prop LIKE '%経営%'
                    THEN STANDARD_HASH(DBMS_LOB.SUBSTR(h.imp_prop, 32767, 1), 'SHA256') END imp_key
        FROM large_volume_shareholder_holder h
        WHERE h.doc_id IN (SELECT doc_id FROM docs)
     ), hk AS (
        -- 表に無い文(取込のあと日次バッチの印付け src/lvsTextLabel.js がまだ動いていない文)は POS とみなす
        SELECT hl.doc_id, hl.hldr_seq, hl.ht, hl.shs_ratio, hl.shs_ratio_last,
               CASE WHEN (hl.purp_key IS NOT NULL AND NVL(lp.label, 'POS') = 'POS')
                      OR (hl.imp_key  IS NOT NULL AND NVL(li.label, 'POS') = 'POS') THEN 1 ELSE 0 END kw,
               CASE WHEN (hl.purp_key IS NOT NULL AND lp.text_key IS NULL)
                      OR (hl.imp_key  IS NOT NULL AND li.text_key IS NULL) THEN 1 ELSE 0 END unlabeled
        FROM hl
        LEFT JOIN lvs_text_label lp ON lp.col_name = 'HLDG_PURP' AND lp.text_key = hl.purp_key
        LEFT JOIN lvs_text_label li ON li.col_name = 'IMP_PROP'  AND li.text_key = hl.imp_key
     ), acq AS (
        SELECT doc_id, hldr_seq,
               MAX(CASE WHEN txn_type_code = '1' AND mkt_code = '1' THEN 1 ELSE 0 END) mb,
               MAX(CASE WHEN txn_type_code = '1' AND mkt_code = '2' THEN 1 ELSE 0 END) ob
        FROM large_volume_shareholder_acq_disp
        WHERE doc_id IN (SELECT doc_id FROM docs)
        GROUP BY doc_id, hldr_seq
     ), d AS (
        SELECT dc.doc_id, dc.code, dc.sub_date, dc.t,
               COALESCE(dc.total_shs_ratio, CASE WHEN COUNT(*) = 1 THEN SUM(hk.shs_ratio) END) cur,
               COALESCE(dc.total_shs_ratio_last, CASE WHEN COUNT(*) = 1 THEN SUM(hk.shs_ratio_last) END) lst,
               MAX(hk.kw) kw, MAX(hk.unlabeled) unlabeled,
               MAX(CASE WHEN hk.ht = '1' THEN 1 ELSE 0 END) ind,
               MAX(CASE WHEN hk.ht = '1' AND a.mb = 1 THEN 1 ELSE 0 END) ind_mb,
               MAX(CASE WHEN hk.ht = '1' AND a.ob = 1 THEN 1 ELSE 0 END) ind_ob
        FROM docs dc
        JOIN hk ON hk.doc_id = dc.doc_id
        LEFT JOIN acq a ON a.doc_id = hk.doc_id AND a.hldr_seq = hk.hldr_seq
        GROUP BY dc.doc_id, dc.code, dc.sub_date, dc.t, dc.total_shs_ratio, dc.total_shs_ratio_last
     ), e AS (
        SELECT d.*,
               CASE WHEN t IN ('1', '4') AND cur > 0.05 THEN 'NEW'
                    WHEN t IN ('1', '4') THEN 'NEW_LOW'
                    WHEN cur > lst THEN 'INC'
                    WHEN cur < lst AND lst > 0.05 AND cur <= 0.05 THEN 'DEC5'
                    WHEN cur < lst THEN 'DEC'
                    WHEN cur = lst THEN 'SAME' END ev
        FROM d
     )
     SELECT e.doc_id,
            TO_CHAR(e.sub_date, 'YYYY-MM-DD')                         AS sub_date,
            e.code, em.co_name, em.market_name, em.sector33_name, em.scale_category,
            CASE WHEN em.scale_category LIKE 'TOPIX%' THEN 'Y' ELSE 'N' END AS is_topix,
            e.t                                                       AS large_hldg_type_code,
            e.ev,
            CASE WHEN e.ev IS NULL OR e.ev NOT IN ('NEW', 'INC') THEN NULL
                 WHEN e.kw = 1 THEN 'KW'
                 WHEN e.ind = 1 AND e.ind_mb = 1 THEN 'IND_MKT'
                 WHEN e.ind = 1 AND e.ind_ob = 1 THEN 'IND_OFF'
                 WHEN e.ind = 1 THEN 'IND_NOACQ'
                 ELSE 'OTHER' END                                     AS grp,
            e.unlabeled
     FROM e
     JOIN equity_master em ON em.code = e.code
     WHERE em.delisted_flag = 'N'   -- 上場廃止の銘柄は出さない(2026-12-14)${orderBy ? `
     ORDER BY e.sub_date DESC, e.doc_id DESC` : ''}`;
}

/**
 * ふるい lvs_rank_ab の判定SQL(判定日 :d、'YYYY-MM-DD')。
 *
 * 対象   : いま上場している株式の全銘柄に1行
 * 書類   : 判定日の60日前の翌日〜判定日に提出された大量保有報告書(訂正報告書は除く)
 * passed : その期間の書類に A か B のランクが1通でもあれば 'Y'
 * val_num: 期間内で一番良いランクを数にしたもの(A=1, B=2, C=3, D=4, E=5)。ランク付きの書類が無ければ NULL
 * val_text: ランク付きの書類を良い順・新しい順に5通まで(ランク 提出日 種類・グループ)
 * since_date: 期間内の A・B の書類のうち一番古い提出日(それ以降ずっと当てはまっている)
 */
function buildScreenSql() {
  const docSql = buildLvsDocSql({
    docsWhere: "p.sub_date > TO_DATE(:d, 'YYYY-MM-DD') - 60 AND p.sub_date <= TO_DATE(:d, 'YYYY-MM-DD')",
  });
  return `SELECT eq.code,
       CASE WHEN b.best_n <= 2 THEN 'Y' ELSE 'N' END AS passed,
       b.best_n AS val_num,
       b.txt AS val_text,
       CASE WHEN b.best_n <= 2 THEN b.since_ab END AS since_date
FROM (SELECT code FROM equity_master WHERE sector33_code <> '9999' AND delisted_flag = 'N') eq
LEFT JOIN (
    SELECT code, MIN(rank_n) AS best_n,
           MIN(CASE WHEN rank_n <= 2 THEN TO_DATE(sub_date, 'YYYY-MM-DD') END) AS since_ab,
           LISTAGG(CASE WHEN rn <= 5 THEN rank_l || ' ' || sub_date || ' ' || ev_l || '・' || grp_l
                        || CASE WHEN unlabeled = 1 THEN '(未登録の文)' END END, ' / ')
             WITHIN GROUP (ORDER BY rank_n, sub_date DESC, doc_id DESC) AS txt
    FROM (
        SELECT r.*, ROW_NUMBER() OVER (PARTITION BY code ORDER BY rank_n, sub_date DESC, doc_id DESC) AS rn
        FROM (
            SELECT x.doc_id, x.code, x.sub_date, x.unlabeled,
                   ${rankCaseSql('x.ev', 'x.grp')} AS rank_l,
                   ASCII(${rankCaseSql('x.ev', 'x.grp')}) - 64 AS rank_n,
                   ${labelCaseSql('x.ev', EV_LABEL)} AS ev_l,
                   ${labelCaseSql('x.grp', GRP_LABEL)} AS grp_l
            FROM (
${docSql}
            ) x
        ) r
        WHERE r.rank_l IS NOT NULL
    )
    GROUP BY code
) b ON b.code = eq.code`;
}

module.exports = {
  LVS_RANK,
  EV_LABEL,
  GRP_LABEL,
  rankCaseSql,
  buildLvsDocSql,
  buildScreenSql,
};
