'use strict';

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
    sqlFile: 'earn_growth2.sql',
  },
];
