# hakoniwaの仕様

## 構成

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../assets/architecture-light.svg">
  <img src="../../assets/architecture-light.svg" alt="hakoniwa の構成図。ChatGPT・Claude・Gemini などの AI エージェントは MCP から Cloudflare トンネル (*.example.com) 経由で Debian 13 と Bun 上の hakoniwa ホストへ接続し demo.example.com (7日で削除) や app.example.com (永続) の Linux コンテナを動かす。所有者のスマートフォンは VPN 不要で合言葉ゲートを通過してコンテナへ直接アクセスする。">
</picture>

サーバーは単一ポートで待ち受けます。
行き先は `Host` ヘッダーの値で決まります。

| ホスト名 | 行き先 |
|---|---|
| `hakoniwa.<ドメイン>` | HTTP API（`/api/*` のみ） |
| `<箱庭名>.<ドメイン>` | 該当する箱庭の `<IPv4アドレス>:<ポート>` |
| それ以外・箱庭が存在しない | `404` |

## 設定

### ホスト側サーバー（`apps/server`）

環境変数で設定します。
必須項目が欠けていると起動しません。

| 変数 | 必須 | 内容 |
|---|---|---|
| `HAKONIWA_DOMAIN` | 必須 | 箱庭を公開する親ドメイン |
| `HAKONIWA_PORT` | 必須 | `127.0.0.1` で待ち受けるポート番号 |
| `HAKONIWA_API_KEY_HASH` | 必須 | APIキーのSHA-256ハッシュ |
| `HAKONIWA_GATE_KEY_HASH` | 必須 | 合言葉のSHA-256ハッシュ |
| `HAKONIWA_IMAGE` | 任意 | 箱庭のベースイメージ（既定は `images:debian/13`） |

### ローカルstdio MCP（`apps/mcp`）

ハーネスから子プロセスとして起動され環境変数で接続先を受け取ります。

| 変数 | 必須 | 内容 |
|---|---|---|
| `HAKONIWA_URL` | 必須 | サーバーの公開URL（例：`https://hakoniwa.example.com`） |
| `HAKONIWA_API_KEY` | どちらか1つ | 静的なAPIキー |
| `HAKONIWA_API_KEY_CMD` | どちらか1つ | 標準出力へAPIキーを返すコマンド |

ローカルMCPは全リクエストへ `x-hakoniwa-protocol` ヘッダーを付与します。
サーバーとプロトコル版が一致しない場合は `426` エラーで失敗します。
起動時は `GET /api/info` からドメインや期限や上限値を取得するため手元へ定数を複製しません。

## 道具

| 道具 | 引数 | 働き |
|---|---|---|
| `list` | なし | 箱庭の一覧（名前・URL・種別・期限・ゲート・ポート・状態・IPv4・スナップショット名）を返す |
| `create` | `name` / `permanent`（既定 `false`） / `gate`（既定 `true`） / `port`（既定 `8080`） | 箱庭を作成して起動する（IPv4取得とsystemd起動完了後に返す） |
| `destroy` | `name` | 箱庭を中身とスナップショットごと削除する |
| `shell` | `name` / `command` / `timeout_seconds`（既定・上限とも `120`） | 箱庭内で `bash -lc` をroot実行して終了コードと標準出力・標準エラーの末尾3万字を返す |
| `push` | `name` / `local_path` / `remote_path` | 手元のファイルまたはディレクトリを箱庭内の絶対パスへ送る（自動判別・上限64 MiB） |
| `pull` | `name` / `remote_path` / `local_path` | 箱庭内の絶対パスから手元へファイルまたはディレクトリを取り出す（自動判別・上限64 MiB） |
| `snapshot` | `name` / `snapshot` | 箱庭のディスク全体を名前付きスナップショットとして保存する |
| `restore` | `name` / `snapshot` | 箱庭をスナップショットへ戻して再起動する |

操作対象は `user.hakoniwa.lifetime` を持つ箱庭に限られます。
ホスト上にある他のIncusインスタンスは見えません。
箱庭名は英小文字で始まる40字以内の英小文字・数字・ハイフン（2字以上なら末尾は英小文字か数字）とし `hakoniwa` は使えません。
2分を超える処理は箱庭内で `systemd-run` へ渡し後から `journalctl` で結果を確認します。

## ファイル・ディレクトリ転送（`push` / `pull`）

- `local_path` と `remote_path` は常に対象自身の最終パスを指します（末尾スラッシュでディレクトリ内へ入れる挙動にはなりません）。
- ファイルを既存ディレクトリへ送受信する場合やディレクトリを既存ファイルへ送受信する場合はエラーになります。
- ファイルは一時ファイルへ書き切ってから原子的に置き換えます（途中失敗時も既存ファイルは壊れません）。
- ディレクトリは `.tar.gz` ストリームで送受信して上書き展開するため送り先の既存ファイルは消えません。
- ディレクトリ転送が途中で失敗した場合は一部展開済みファイルが残り得る旨をエラーで伝えます。
- 通信上の上限は64 MiB（ディレクトリはgzip圧縮後）とし動画などの大容量ファイルはR2やS3などの外部ストレージを経由します。

## 寿命

お試しの箱庭はIncusが記録する作成時刻から7日後に期限切れになります。
サーバーは起動時と1時間ごとに見回り期限切れのお試し箱庭を自動削除します。
`restore` を実行しても削除期限は変わりません。

## ゲート

ゲートが有効な箱庭へ `hakoniwa_gate` Cookieなしで届いた要求は箱庭へ通りません。

| 要求 | 応答 |
|---|---|
| ブラウザの画面要求（`GET` かつ `Accept` に `text/html` を含む） | 合言葉の入力画面（`401`） |
| それ以外 | 平文の `401` |
| `POST /__hakoniwa/gate` で合言葉が一致 | Cookieを発行して元のパスへ `303` |

署名鍵はサーバー起動時に生成し有効期限へHMAC-SHA256署名したトークンをCookieへ入れます。
Cookie属性は `Domain=<ドメイン>` / `HttpOnly` / `Secure` / `SameSite=Lax` で14日間有効になり1度通せば全箱庭へ入れます。
サーバー再起動時は署名鍵が変わるため合言葉の再入力が必要です。
プロキシはゲートの有無によらず転送前に `hakoniwa_gate` Cookieを取り除きます。
ゲートが有効な箱庭では `/__hakoniwa/gate` への要求が箱庭内のアプリへ届きません。
