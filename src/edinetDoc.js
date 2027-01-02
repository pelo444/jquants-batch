'use strict';

/**
 * 金融庁 EDINET API(v2)から書類のCSV(type=5)を取り、行の配列にする。
 *
 * J-Quants の EDINET 系エンドポイント(src/jquantsClient.js)とは別のAPI。APIキーも別
 * (.env の JQB_EDINET_API_KEY)。
 *
 * 【CSVの形】 ZIP の中の XBRL_TO_CSV/*.csv。UTF-16LE・タブ区切り・値は二重引用符つき。
 *   jpcrp… が本文(貸借対照表を含む)、jpaud… は監査報告書。本文だけを使う。
 *   列: 要素ID / 項目名 / コンテキストID / 相対年度 / 連結・個別 / 期間・時点 / ユニットID / 単位 / 値
 * 【エラーの見分け方】 失敗でも HTTP 200 のことがあるので、Content-Type が JSON なら失敗とみなす(仕様書)。
 * APIキーはURLに付くので、エラーの文にURLを出さない。
 */

const zlib = require('zlib');
const { parse } = require('csv-parse/sync');

const BASE_URL = 'https://api.edinet-fsa.go.jp/api/v2/documents/';

/** retryable=待ってやり直す / fatal=続けても無駄 / code='NO_CSV'=CSVが無い書類 */
function fail(message, props) {
  return Object.assign(new Error(message), props);
}

function apiKey() {
  const key = process.env.JQB_EDINET_API_KEY;
  if (!key) throw fail('環境変数 JQB_EDINET_API_KEY が設定されていません。.env を確認してください。', { fatal: true });
  return key;
}

/** ZIP の中のファイルを { name, data } の配列で返す(無圧縮と deflate のみ) */
function unzip(buf) {
  let p = buf.length - 22;
  while (p >= 0 && buf.readUInt32LE(p) !== 0x06054b50) p -= 1;
  if (p < 0) throw new Error('ZIPとして読めません');
  const count = buf.readUInt16LE(p + 10);
  let c = buf.readUInt32LE(p + 16);
  const files = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(c) !== 0x02014b50) throw new Error('ZIPの目次が壊れています');
    const method = buf.readUInt16LE(c + 10);
    const size = buf.readUInt32LE(c + 20);
    const nameLen = buf.readUInt16LE(c + 28);
    const extraLen = buf.readUInt16LE(c + 30);
    const commentLen = buf.readUInt16LE(c + 32);
    const local = buf.readUInt32LE(c + 42);
    const name = buf.toString('utf8', c + 46, c + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (!name.endsWith('/')) {
      if (method !== 0 && method !== 8) throw new Error(`未対応の圧縮方式です: ${method}`);
      files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
    }
    c += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** CSVのバイト列を、列名をキーにした行の配列にする */
function parseCsv(data) {
  const text = data.toString('utf16le').replace(/^\uFEFF/, '');
  return parse(text, { delimiter: '\t', columns: true, relax_quotes: true, relax_column_count: true, skip_empty_lines: true })
    .map((r) => ({
      elementId: r['要素ID'],
      label: r['項目名'],
      contextId: r['コンテキストID'],
      relYear: r['相対年度'],
      scope: r['連結・個別'],
      periodType: r['期間・時点'],
      unit: r['単位'],
      value: r['値'],
    }));
}

/** 書類1件の本文CSVの行を返す */
async function fetchRows(docId) {
  const url = `${BASE_URL}${encodeURIComponent(docId)}?type=5&Subscription-Key=${encodeURIComponent(apiKey())}`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch (e) {
    throw fail(`${docId}: 接続できません(${e.cause?.code || e.name})`, { retryable: true });
  }
  const type = res.headers.get('content-type') || '';
  if (!res.ok || type.includes('json')) {
    const body = (await res.text()).slice(0, 300);
    // 失敗の番号は HTTP の番号か、本文の StatusCode / status に入る
    const inner = Number((body.match(/"status(?:Code)?"\s*:\s*"?(\d{3})/i) || [])[1]);
    const status = inner || res.status;
    throw fail(`${docId}: 取得できません HTTP ${res.status} ${body}`, {
      retryable: status === 429 || status >= 500,
      fatal: status === 401 || status === 403,
      code: status === 404 ? 'NO_CSV' : undefined,
    });
  }
  let data;
  try {
    data = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw fail(`${docId}: 途中で切れました(${e.cause?.code || e.name})`, { retryable: true });
  }
  const files = unzip(data);
  const body = files.filter((f) => /(^|\/)jpcrp[^/]*\.csv$/i.test(f.name));
  if (body.length === 0) throw fail(`${docId}: 本文のCSVがありません(${files.map((f) => f.name).join(', ')})`, { code: 'NO_CSV' });
  return body.flatMap((f) => parseCsv(f.data));
}

module.exports = { fetchRows, unzip, parseCsv };
