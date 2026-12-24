# 大福帳 Webアプリ

タグと期間を指定して、分割調整済みの騰落率一覧と終値チャートを見るためのExpressアプリです。
CLIの `chart.js` と同じモジュール（`db.js` / `chartQuery.js` / `chartHtml.js`）を再利用しています。

## 機能

1. **騰落率一覧** — タグと期間を指定して、分割調整済みの期間騰落率を降順の表で表示
   - 列クリックで並べ替え、CSVダウンロード
   - 行をチェックして任意の銘柄だけをグラフ化
2. **チャート** — 同じ条件で終値の折れ線グラフを縦に並べて表示
   - 騰落率の上位N件／下位N件、または表で選択した銘柄
   - `chart.js` が生成するのと同じ自己完結型HTMLを iframe で表示
3. **需給3階層**（`/demand`） — マクロ / ウォッチリスト / シグナルを1ページのタブで表示
   - 取込の鮮度バーをタブの外に常時表示（シグナルは最新値で判定するため）
   - 銘柄行をクリックすると需給の推移グラフと現在の大量保有者を表示
   - **画面としての約束（NULLと0の扱い・確認順を煽らない等）は `docs/DEMAND_WEB.md`**、
     何をどう読むかは `docs/DEMAND_SIGNAL_RUNBOOK.md`
4. **売買記録**（`/journal`） — 楽天証券の約定CSVの取込、保有と実現損益、判断・振り返り、メモと写真、口座の評価額
   - 判断を直せるのは書いた当日だけ（翌日からの訂正は新しい記録）。保有は約定から毎回計算する
   - 「銘柄購入」タブ: 購入検討リスト・参考情報・損失回避チェックへの入口（以前の `/purchase`。開くとこのタブへ転送する）
   - 「調べたいこと」: 判断・メモの途中で出た問いを書き留め、自分で調べるか Claude に頼む（`ddl/27_journal_questions.sql`）
   - **初回は `ddl/26_trading_journal.sql` を適用してから**。手順と約束は `docs/JOURNAL.md`
5. **個別チャート**（`/stockchart`） — 1銘柄のローソク足（日足・週足・月足）、出来高、高安値、信用残、決算発表日
   - 右の欄に、その銘柄への書き込み（売買記録の判断）を出す。その場で書ける（`public/stockchartNotes.js`）
   - 株価に重ねる指標は **移動平均線**（日足 5/25/75/200日、週足 13/26/52週、月足 9/24/60か月）と
     **ボリンジャーバンド**（どの足種も25本・±1σ・±2σ）の切り替え
   - `?code=6613&tf=d&range=6m&ind=ma` のように、開いている状態を URL に持つ
   - グラフの大きさは固定せず、ウィンドウの幅と高さに合わせて描き直す。左右に引くと期間を前後にずらせる
   - 株価は取込済みの全期間を分割調整して返し、週足・月足へのまとめと移動平均は画面側で計算する（足や期間を変えても取り直さない）
6. **銘柄グループ**（`/groups`） — 銘柄をグループにまとめ、グループの銘柄コード（4桁）をカンマ区切りでクリップボードにコピーする
   - 左の入力欄でコードか企業名の一部を入れ、候補から選ぶと横長カードが積み上がる。グループの「追加」でカードの銘柄を足す
   - 上の欄で33業種かタグを選んで銘柄一覧の表を出し、チェックした銘柄を「カードにする」でカードに足せる
     （銘柄購入の「銘柄を探す」を移したもの。API は `/api/purchase/meta`・`/api/purchase/stocks`・`/api/purchase/avoid` を共用）
   - **初回は `ddl/40_stock_group.sql` を適用してから**。扱いは `stockGroups.js` 冒頭

## 起動

```bash
cd /path/to/jquants-batch
npm install          # express が追加されています
npm run web
# → http://127.0.0.1:3000
```

`.env` はバッチと共通です。DB接続情報（`JQB_DB_*`）だけ使います。
J-Quantsのアクセスキー（`JQB_JQUANTS_API_KEY`）は不要です
（`config.js` をセクション単位の遅延評価にしてあるため、未設定でも起動します）。

## 環境変数

| 変数 | 既定 | 説明 |
|---|---|---|
| `JQB_WEB_PORT` | `3000` | 待ち受けポート |
| `JQB_WEB_HOST` | `127.0.0.1` | 待ち受けアドレス |
| `JQB_WEB_BASE_PATH` | （空） | 公開パス。`/stock` とすると `http://127.0.0.1:3000/stock/` で動く（Javaのコンテキストパスに相当）。空ならルート直下 |
| `JQB_WEB_CHART_MAX_CODES` | `60` | 1回のチャート表示で扱う銘柄数の上限 |
| `JQB_WEB_CHART_MAX_YEARS` | `3` | チャートの期間上限（年） |

**`JQB_WEB_HOST` は既定の `127.0.0.1` のままにしてください。**
このアプリには認証がありません。外部からのアクセスは必ずリバースプロキシ経由にします。

## OCI VMへの配備

### 1. 配置と依存関係

```bash
cd ~/jquants-batch
git pull
npm install --omit=dev
```

### 2. systemd サービスとして常駐させる

同梱の `jquants-web.service` を雛形として使います。
`User` / `WorkingDirectory` / `Environment` を環境に合わせて書き換えてください。

```bash
sudo cp src/web/jquants-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now jquants-web
sudo systemctl status jquants-web
journalctl -u jquants-web -f      # ログ
```

### 3. リバースプロキシから繋ぐ

既存の認証サービスの背後に置きます。nginx の場合の例:

公開パス（`JQB_WEB_BASE_PATH`）を、nginx の `location` と同じ値にしてください。
プレフィックスは**剥がさずに**そのまま渡します（`proxy_pass` の末尾に `/` を付けない）。

```nginx
# JQB_WEB_BASE_PATH=/stock の場合
location /stock/ {
    proxy_pass         http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $scheme;
}
```

画面(HTML)のリンク・CSS・JSのパスは、返すときにサーバー側で公開パスを付けています（`basePath.js`）。
画面のJSで URL を書くときは `BASE_PATH + '/api/...'` のように `BASE_PATH` を先頭に付けてください
（`window.BASE_PATH` は各画面の `<head>` にサーバーが埋め込みます）。

### 4. ファイアウォール

アプリは `127.0.0.1` でしか待ち受けないので、3000番ポートをセキュリティリストや
firewalld で開ける必要はありません。開けないでください。

## 認証を組み込むとき（次フェーズ）

現状は認証なしです。組み込む際の接続点は次の3つです。

1. **リバースプロキシで完結させる**（推奨・実装不要）
   nginx の `auth_request` などで既存の認証サービスに委譲し、通過したリクエストだけを
   このアプリに流す。アプリ側の変更は不要です。

2. **ユーザーを識別したい場合**
   プロキシが付けたヘッダ（例 `X-Forwarded-User`）を `server.js` のログ出力ミドルウェアで
   拾えます。「誰がどのタグを見たか」を記録したい場合はここに追加します。

3. **アプリ内で認証する場合**
   `app.use(express.static(...))` の**前**にミドルウェアを1つ挟むのが最小の変更です。
   `/healthz` だけは除外してください（監視から叩けなくなるため）。

## API

| メソッド | パス | 説明 |
|---|---|---|
| GET | `/` | `/market`（市場）へ転送する。サイトの入口 |
| GET | `/market` | 市場の画面。データは `/api/market`。DB分と Yahoo の日足は起動時と9分ごとに先読みしてキャッシュ（10分）に入れておく。日経先物の現在値だけは開いた時点で取る（1分キャッシュ）。かかった時間はログに `[market] DB 123ms` の形で出る |
| GET | `/performance` | 騰落率一覧の画面（以前は `/` で表示していた） |
| GET | `/healthz` | 死活監視。`{"ok":true}` を返す |
| GET | `/api/meta` | タグ一覧・最新営業日・上限値 |
| GET | `/api/performance` | 騰落率一覧（JSON） |
| GET | `/api/volume` | 出来高一覧（JSON）。`sectors`(33業種コード、省略で全銘柄)・`from`・`to`・`minDays`・`excludeFund`・`excludeDelisted`。出来高は起点の翌営業日〜期間末の合計、普段比は起点までの20営業日の1日平均との比。`cal.oneDay` が true のとき画面で普段比の絞り込みが使える |
| GET | `/api/stock-lookup?q=` | 企業名の一部・英語名・コードの先頭から銘柄を探す（上場中のみ、先頭20件。銘柄マスタは6時間メモリに保持） |
| GET | `/chart` | チャートHTML（iframe用） |
| GET | `/stockchart` | 個別チャートの画面 |
| GET | `/api/stockchart?code=` | 1銘柄の分割調整済みの日足（全期間）・信用残・決算発表日（JSON） |
| GET | `/groups` | 銘柄グループの画面 |
| GET | `/api/groups` | グループの一覧（中の銘柄つき）。表が無いときは `tableMissing: true` |
| POST | `/api/groups` | グループを作る（`{"name":"…"}`） |
| PATCH | `/api/groups/:id` | グループ名を変える（`{"name":"…"}`） |
| DELETE | `/api/groups/:id` | グループを消す（中の銘柄も消える） |
| POST | `/api/groups/:id/items` | 銘柄を足す（`{"codes":[…]}` か文字列） |
| DELETE | `/api/groups/:id/items/:code` | 銘柄をグループから外す |
| GET | `/demand` | 需給3階層の画面 |
| GET | `/api/demand/*` | 需給3階層のデータ（一覧は `docs/DEMAND_WEB.md` 2章） |

### `/api/performance` のパラメータ

| 名前 | 必須 | 既定 | 説明 |
|---|---|---|---|
| `tags` | ○ | — | タグ名のカンマ区切り（OR条件）。`tag_master` に無い名前はエラー |
| `from` | | 終了日の1年前 | `YYYY-MM-DD` |
| `to` | | 最新営業日 | `YYYY-MM-DD` |
| `minDays` | | `0` | 最低営業日数。流動性が極端に低い銘柄を除く |
| `excludeFund` | | `1` | ETF・REIT等（`sector17_code='99'`）を除外 |
| `excludeDelisted` | | `1` | 上場廃止銘柄を除外 |

### `/chart` のパラメータ

`/api/performance` と同じパラメータに加えて:

| 名前 | 既定 | 説明 |
|---|---|---|
| `limit` | `30` | 表示件数 |
| `order` | `desc` | `desc`=騰落率上位 / `asc`=下位 |
| `codes` | — | 銘柄コードを直接指定（指定時は `tags` より優先） |
| `ext` | — | 重ねる材料の系列コードをカンマ区切りで2件まで（`CL=F,DGS10` など。名前は `/events` の列と同じで、一覧は `/api/meta` の `extSeries`）。指定すると指数表示で開く |

材料（`ext`）は `EXT_SERIES_DAILY` の値をそのまま使い、**指数表示のときだけ**銘柄の線に重ねて描く
（破線）。実額（円）に原油（ドル）や金利（%）は重ねない。指数の起点は、銘柄の起点以降で
その材料に最初に値がある日。国内の営業日に無い日（米国だけ開いていた日など）の値は落とす。

## 実装メモ

### 元のSQLからの変更点

`queries/sql/rate_price_change.sql` はタグでの絞り込みを最終WHERE句のEXISTSで行っていますが、
その形だと `adj` CTE が**期間内の全上場銘柄**について累積調整係数を計算してから捨てることに
なります。Webのレスポンスとしては無駄が大きいため、`webQuery.js` では対象銘柄を先に
確定させ、`adj` の入力をその銘柄だけに絞っています。結果は同じで、走査量が銘柄数に
比例するようになります。

### キャッシュ

株価は日次でしか変わらないので、同じ条件のクエリ結果とチャートHTMLを5分だけメモリに
保持します（最大60エントリ）。需給3階層も同じ仕組みで、全銘柄版のシグナル検出
（`/api/demand/signals/all`）だけは走査量が大きいので30分保持します。日次バッチの直後に古い結果が見えることがありますが、
5分待つか、サービスを再起動すれば消えます。

### 銘柄数の上限

表は数百件でも問題ありませんが、チャートは1銘柄1枚のSVGを描くのでブラウザ側が重くなります。
そのため上限を分けています（表=無制限、チャート=既定60件）。
地方銀行タグのように70銘柄超あるものは、チャートでは上位/下位を切り出して見る前提です。

## トラブルシュート

| 症状 | 確認 |
|---|---|
| 起動時に「環境変数 JQB_DB_... が設定されていません」 | `.env` がプロジェクトルートにあるか。systemd から起動する場合は `WorkingDirectory` が正しいか |
| タグが1件も表示されない | `ddl/05_tag_master.sql` を実行済みか |
| 「該当する銘柄がありませんでした」 | そのタグに銘柄が登録されているか（`/api/meta` の件数で確認） |
| チャートが空 | 期間内にその銘柄の株価データがあるか。新規上場銘柄は起点が後ろにずれます |
| 応答が遅い | `DBMS_STATS.GATHER_TABLE_STATS(USER,'EQUITY_PRICE_DAILY',cascade=>TRUE)` で統計情報を更新 |
