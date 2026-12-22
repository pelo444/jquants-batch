'use strict';

const lvsRank = require('../lvsRank');

/**
 * ふるい(スクリーニング条件)の一覧。SCREEN_MASTER の正本。
 *
 * ふるいを足すときは、ここに1件足し、同じフォルダに判定SQLを置く。
 * 判定SQLの約束(src/screenDaily.js が使う):
 *   ・バインド変数は :d(判定日、'YYYY-MM-DD' の文字列)だけ
 *   ・対象の全銘柄に1行ずつ、次の列を返す
 *       code        5桁コード
 *       passed      'Y' / 'N'
 *       val_num     判断に使う数(何の数かは valLabel に書く。無ければ NULL)
 *       val_text    判断に使う中身を文で(400字まで)
 *       since_date  いつから当てはまっているか(出せなければ NULL。screenDaily.js が引き継ぐ)
 *   ・ファイルの先頭の「--」で始まる行は説明として読み飛ばす
 *   ・SQLファイルの代わりに buildSql()(SQLを返す関数)を持たせてもよい。
 *     ほかの処理と定義を共有するふるい(lvs_rank_ab など)はこちら
 *
 * col: シグナルのページの「ふるい」タブでの列の見せ方(src/web/screenQuery.js)。DB には入れない
 *   group 列の上の見出し / label 列の見出し / digits 小数の桁 / unit 数の後ろに付ける文字
 *   signed true なら正の数に + を付ける / map 数を文字に置き換える表 / asc true なら見出しを最初に押したとき小さい順
 *
 * kind: KEEP=当てはまる銘柄を残すふるい / DROP=当てはまる銘柄を外すふるい
 */
module.exports = [
  {
    id: 'earn_growth2',
    name: '直近2回連続増収増益',
    kind: 'KEEP',
    valLabel: '新しい決算から続けて増収増益だった回数',
    description:
      '新しい順に2回の決算短信が、どちらも3か月単体の売上高・営業利益とも前年同期より多い(赤字縮小も増益)。' +
      '2回前の決算の開示日から判定日までに、通期営業利益予想の下方修正が無い。',
    col: { group: '増収増益', label: '続いた回数', digits: 0, unit: '回' },
    sqlFile: 'earn_growth2.sql',
  },
  {
    id: 'lvs_rank_ab',
    name: '大量保有ランクA・B',
    kind: 'KEEP',
    valLabel: '直近60日の一番良いランク(A=1, B=2, C=3, D=4, E=5)',
    description:
      '判定日の60日前の翌日〜判定日に提出された大量保有報告書(訂正を除く)に、ランクAかBが1通でもある。' +
      'ランクはシグナル画面の大量保有タブと同じ(src/lvsRank.js の LVS_RANK)。1銘柄に何通もあれば一番良いランク。',
    col: { group: '大量保有', label: 'ランク(60日)', map: { 1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E' }, asc: true },
    buildSql: lvsRank.buildScreenSql,
  },
  {
    id: 'ath20',
    name: '上場来高値(直近20営業日以内)',
    kind: 'KEEP',
    valLabel: '判定日の終値の、最高値からの位置(%)',
    description:
      '判定日を含む直近20営業日の終値(分割調整後)の最大が、手元の株価(2016-08-01から)の最高値に届いている。' +
      '2016-08より前から上場している銘柄は、手で記録した上場来高値(株探の値、取引時間中の高値。EQUITY_ATH_MANUAL、scripts/record-ath.js)が、' +
      '手元の高値の最大以下(手元の期間の中でついた)なら当てはまる。' +
      '記録が無いうちは「2016-08より前は未確認」として当てはまる側に入れる。',
    col: { group: '上場来高値', label: '最高値からの位置', digits: 1, unit: '%', signed: true },
    sqlFile: 'ath20.sql',
  },
  {
    id: 'overhead15',
    name: '+15%までの上に出来高が少ない',
    kind: 'KEEP',
    valLabel: '終値より上〜+15%の価格帯の出来高(6か月)が、直近20営業日の平均出来高の何日分か',
    description:
      '判定日の6か月前の翌日〜判定日の日足で、各日の出来高を安値〜高値に均等に配り、' +
      '判定日の終値より上〜+15%に入った分を足す(戻り売りの量)。それが直近20営業日の平均出来高の8日分以下。' +
      '株価・出来高は分割調整する。',
    col: { group: '上の出来高', label: '+15%までに何日分', digits: 1, unit: '日分', asc: true },
    sqlFile: 'overhead15.sql',
  },
];
