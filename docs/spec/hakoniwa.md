# hakoniwaの仕様

## 構成

```mermaid
flowchart LR
  agent[開発VMのエージェント] -->|MCP・APIキー| tunnel
  browser[所有者のブラウザ] -->|合言葉のCookie| tunnel
  tunnel[ワイルドカードのトンネル] --> server
  subgraph host[ホスト]
    server[hakoniwa<br>127.0.0.1] -->|incusコマンド| incus[Incus]
    server -->|HTTP・WebSocket| box1[箱 demo]
    server --> box2[箱 itoguchi]
    incus --- box1
    incus --- box2
  end
```

サーバーは1つのポートで受け、`Host`ヘッダーで行き先を決める。

| ホスト名 | 行き先 |
|---|---|
| `hakoniwa.<ドメイン>` | MCPの口（`/mcp`だけ） |
| `<箱名>.<ドメイン>` | その箱の`<IPv4アドレス>:<ポート>` |
| それ以外・箱が無い | `404` |

## 設定

環境変数で渡す。必須の値が欠けていると起動しない。

| 変数 | 必須 | 内容 |
|---|---|---|
| `HAKONIWA_DOMAIN` | 必須 | 箱を公開する親ドメイン |
| `HAKONIWA_PORT` | 必須 | `127.0.0.1`で待ち受けるポート |
| `HAKONIWA_API_KEY_HASH` | 必須 | MCPのAPIキーのSHA-256 |
| `HAKONIWA_GATE_KEY_HASH` | 必須 | 合言葉のSHA-256 |
| `HAKONIWA_IMAGE` | 任意 | 箱のイメージ。既定は`images:debian/13` |

## 道具

| 道具 | 引数 | 働き |
|---|---|---|
| `list` | なし | 箱の一覧。名前・URL・種別・期限・ゲート・ポート・状態・アドレス・スナップショット名 |
| `create` | `name`、`permanent`（既定`false`）、`gate`（既定`true`）、`port`（既定`8080`） | 箱を作って起動し、起動が済んでから返す |
| `destroy` | `name` | 箱を中身とスナップショットごと消す |
| `shell` | `name`、`command`、`timeout_seconds`（既定・上限とも`120`） | 箱の中で`bash -lc`をrootで実行し、終了コードと出力の末尾3万字を返す |
| `push_file` | `name`、`path`、`content`、`encoding`（`"utf8"` 既定 / `"base64"`） | 箱の中の絶対パスへファイルを書き込む（親ディレクトリも自動作成） |
| `pull_file` | `name`、`path`、`encoding`（`"utf8"` 既定 / `"base64"`） | 箱の中の絶対パスからファイルを読み出す |
| `push_dir` | `name`、`path`、`archive_base64` | `.tar.gz`（base64）を箱の中の絶対ディレクトリへ展開する |
| `pull_dir` | `name`、`path` | 箱の中の絶対ディレクトリを `.tar.gz`（base64）で読み出す |
| `snapshot` | `name`、`snapshot` | 箱のディスク全体を名前を付けて保存する |
| `restore` | `name`、`snapshot` | 箱をスナップショットへ戻して再起動する |

道具が扱うのは`user.hakoniwa.lifetime`の設定を持つ箱だけで、ホストにある他のIncusのインスタンスは見えない。
箱の名前は英小文字で始まる英小文字・数字・ハイフンの40字以内で、`hakoniwa`は使えない。
2分を超える処理は、箱の中で`systemd-run`に渡して後から`journalctl`で結果を読む。

## 寿命

お試しの箱の期限は、Incusが記録する箱の作成時刻の7日後である。
サーバーは起動時と1時間ごとに見回り、期限を過ぎたお試しの箱を消す。
`restore`は期限を変えない。

## ゲート

ゲートが有効な箱へ合言葉のCookie（`hakoniwa_gate`）を持たずに来た要求は、箱へ届かない。

| 要求 | 応答 |
|---|---|
| ブラウザのページ表示（`GET`で`Accept`に`text/html`） | 合言葉の入力画面（`401`） |
| それ以外 | 文字だけの`401` |
| `POST /__hakoniwa/gate`で合言葉が正しい | Cookieを出して元のパスへ`303` |

Cookieにはサーバー起動時に生成する署名鍵で期限に署名したトークンを入れ、`Domain=<ドメイン>`・`HttpOnly`・`Secure`・`SameSite=Lax`で14日もち、1度通せば全ての箱に通る。サーバーを再起動すると合言葉の入れ直しになる。
プロキシは箱へ転送するとき、ゲートの有無によらずこのCookieを取り除く。
`/__hakoniwa/gate`はゲートが有効な箱では箱のアプリへ届かない。
