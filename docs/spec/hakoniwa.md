# hakoniwaの仕様

## 構成

```mermaid
flowchart LR
  agent[エージェント] -->|stdio MCP| localmcp[ローカルMCP<br>apps/mcp]
  localmcp -->|HTTPS API・APIキー| tunnel
  browser[所有者のブラウザ] -->|合言葉のCookie| tunnel
  tunnel[ワイルドカードのトンネル] --> server
  subgraph host[ホスト]
    server[hakoniwa<br>127.0.0.1] -->|incusコマンド| incus[Incus]
    server -->|HTTP・WebSocket| hako1[箱庭 demo]
    server --> hako2[箱庭 itoguchi]
    incus --- hako1
    incus --- hako2
  end
```

サーバーは1つのポートで受け、`Host`ヘッダーで行き先を決める。

| ホスト名 | 行き先 |
|---|---|
| `hakoniwa.<ドメイン>` | HTTP API（`/api/*`だけ） |
| `<箱庭名>.<ドメイン>` | その箱庭の`<IPv4アドレス>:<ポート>` |
| それ以外・箱庭が無い | `404` |

## 設定

### ホスト側サーバー（`apps/server`）

環境変数で渡す。必須の値が欠けていると起動しない。

| 変数 | 必須 | 内容 |
|---|---|---|
| `HAKONIWA_DOMAIN` | 必須 | 箱庭を公開する親ドメイン |
| `HAKONIWA_PORT` | 必須 | `127.0.0.1`で待ち受けるポート |
| `HAKONIWA_API_KEY_HASH` | 必須 | APIキーのSHA-256 |
| `HAKONIWA_GATE_KEY_HASH` | 必須 | 合言葉のSHA-256 |
| `HAKONIWA_IMAGE` | 任意 | 箱庭のイメージ。既定は`images:debian/13` |

### ローカルstdio MCP（`apps/mcp`）

ハーネスから子プロセスとして起動され、環境変数で接続先を受ける。

| 変数 | 必須 | 内容 |
|---|---|---|
| `HAKONIWA_URL` | 必須 | サーバーの公開URL（例：`https://hakoniwa.example.com`） |
| `HAKONIWA_API_KEY` | どちらか1つ | 静的なAPIキー |
| `HAKONIWA_API_KEY_CMD` | どちらか1つ | 標準出力にAPIキーを返すコマンド |

ローカルMCPは毎回`x-hakoniwa-protocol`ヘッダーで自分のプロトコル版を送り、サーバーと版が合わないときは`426`で明示的に失敗する。起動時に`GET /api/info`からドメイン・期限・上限などの値を受け取り、手元へ定数を複製しない。

## 道具

| 道具 | 引数 | 働き |
|---|---|---|
| `list` | なし | 箱庭の一覧。名前・URL・種別・期限・ゲート・ポート・状態・アドレス・スナップショット名 |
| `create` | `name`、`permanent`（既定`false`）、`gate`（既定`true`）、`port`（既定`8080`） | 箱庭を作って起動し、起動が済んでから返す |
| `destroy` | `name` | 箱庭を中身とスナップショットごと消す |
| `shell` | `name`、`command`、`timeout_seconds`（既定・上限とも`120`） | 箱庭の中で`bash -lc`をrootで実行し、終了コードと出力の末尾3万字を返す |
| `push` | `name`、`local_path`、`remote_path` | 手元のファイルまたはディレクトリを箱庭内の絶対パスへ送る（自動判別・上限64 MiB） |
| `pull` | `name`、`remote_path`、`local_path` | 箱庭内の絶対パスから手元へファイルまたはディレクトリを取り出す（自動判別・上限64 MiB） |
| `snapshot` | `name`、`snapshot` | 箱庭のディスク全体を名前を付けて保存する |
| `restore` | `name`、`snapshot` | 箱庭をスナップショットへ戻して再起動する |

道具が扱うのは`user.hakoniwa.lifetime`の設定を持つ箱庭だけで、ホストにある他のIncusのインスタンスは見えない。
箱庭の名前は英小文字で始まる英小文字・数字・ハイフンの40字以内で、`hakoniwa`は使えない。
2分を超える処理は、箱庭の中で`systemd-run`に渡して後から`journalctl`で結果を読む。

## ファイル・ディレクトリ転送（`push` / `pull`）

- `local_path`・`remote_path`はいずれも対象自身の最終的なパスを指す（末尾スラッシュで「中に入れる」挙動にはならない）。
- ファイルを既存のディレクトリへ、またはディレクトリを既存のファイルへ送受信しようとしたときはエラーにする。
- ファイルは一時ファイルへ書き切ってから原子的に置き換える。途中で失敗しても既存ファイルは壊れない。
- ディレクトリは`.tar.gz`のストリームで送受信し、上書き展開する（送り先にすでにある余分なファイルは消さない）。途中で失敗したときは一部展開済みのファイルが残りうる旨をエラーで伝える。
- 転送上限は通信上で64 MiB（ディレクトリは圧縮後）とする。動画などの大容量ファイルはR2やS3などの外部ストレージを経由する。

## 寿命

お試しの箱庭の期限は、Incusが記録する箱庭の作成時刻の7日後である。
サーバーは起動時と1時間ごとに見回り、期限を過ぎたお試しの箱庭を消す。
`restore`は期限を変えない。

## ゲート

ゲートが有効な箱庭へ合言葉のCookie（`hakoniwa_gate`）を持たずに来た要求は、箱庭へ届かない。

| 要求 | 応答 |
|---|---|
| ブラウザのページ表示（`GET`で`Accept`に`text/html`） | 合言葉の入力画面（`401`） |
| それ以外 | 文字だけの`401` |
| `POST /__hakoniwa/gate`で合言葉が正しい | Cookieを出して元のパスへ`303` |

Cookieにはサーバー起動時に生成する署名鍵で期限に署名したトークンを入れ、`Domain=<ドメイン>`・`HttpOnly`・`Secure`・`SameSite=Lax`で14日もち、1度通せば全ての箱庭に通る。サーバーを再起動すると合言葉の入れ直しになる。
プロキシは箱庭へ転送するとき、ゲートの有無によらずこのCookieを取り除く。
`/__hakoniwa/gate`はゲートが有効な箱庭では箱庭のアプリへ届かない。
