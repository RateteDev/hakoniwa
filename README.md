<p align="center">
  <br>
  <br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg">
    <img src="assets/logo-light.svg" alt="hakoniwa のロゴ" width="360">
  </picture>
  <br>
</p>
<p align="center">
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/runtime-Bun-f9f1e1?logo=bun&logoColor=black" alt="実行環境: Bun"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2EA44F" alt="ライセンス: MIT"></a>
</p>
<p align="center">
  日本語 ・ <a href="docs/readme/README.en.md">English</a>
</p>
<br/>

# hakoniwa

AIエージェントがDebian 13の箱庭（Incusシステムコンテナ）を立てて `<name>.<domain>` として即座に公開できる開発用サンドボックスです。

- 📦 `create` だけでIncusコンテナを起動し公開URLを自動発行
- 🔒 Cloudflare DNSやAccessを触らず全箱庭を合言葉ゲート（VPN不要・スマホ対応）で保護
- 🛠️ ローカルstdio MCPの8つの道具でシェル実行・ファイル転送・スナップショットを完結
- 🧹 お試しの箱庭は作成の7日後に中身ごと自動削除

ホスト側はDebian 13とIncusで動作します。
エージェント側のMCPサーバーはBunで動作します。

## 仕組み

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/architecture-light.svg">
  <img src="assets/architecture-light.svg" alt="hakoniwa の構成図。ChatGPT・Claude・Gemini などの AI エージェントは MCP から Cloudflare トンネル (*.example.com) 経由で Debian 13 と Bun 上の hakoniwa ホストへ接続し demo.example.com (7日で削除) や app.example.com (永続) の Linux コンテナを動かす。所有者のスマートフォンは VPN 不要で合言葉ゲートを通過してコンテナへ直接アクセスする。">
</picture>

エージェントはローカルstdio MCP（`apps/mcp`）経由で `hakoniwa.<domain>/api/*` を呼び出します。
所有者はVPNなしでスマートフォンのブラウザから `<name>.<domain>` を直接開けます。

## 導入

ホスト（Debian 13）とエージェントの両方にリポジトリを配置します。

```sh
# 依存関係とGitフックを入れる（clone後に1度実行）
just setup
# ホストへIncus・転送ルール・systemdユニットを入れる（ホスト上で実行）
sudo scripts/host-setup.sh
# APIキーと合言葉のハッシュを1組ずつ作る（1つ目をAPI用・2つ目をゲート用にする）
just server-key
just server-key
# ~/.config/hakoniwa/env を作成したうえでサーバーを起動する
sudo systemctl enable --now hakoniwa
```

エージェント側の環境に `just setup` を実行したうえでローカルstdio MCPを登録します。

```sh
# エージェント側で依存関係を入れる
just setup
# Claude Codeへローカルstdio MCPを登録する（agyの場合は agy mcp add を使用）
claude mcp add hakoniwa \
  -e HAKONIWA_URL=https://hakoniwa.example.com \
  -e HAKONIWA_API_KEY=<APIキー> \
  -- bun <リポジトリ>/apps/mcp/src/index.ts
```

`~/.config/hakoniwa/env` の書き方やワイルドカードトンネルの設定は[ホストへの導入](docs/host-setup.md)にまとめています。

## 使い方

| 道具 | 働き |
|---|---|
| `list` | 箱庭の一覧（URL・期限・状態・IPv4・スナップショット）を返す |
| `create` | Debian 13の箱庭を作成して起動完了後に返す（`permanent` / `gate` / `port` 指定可） |
| `destroy` | 箱庭を中身とスナップショットごと完全削除する |
| `shell` | 箱庭内でrootとして `bash -lc` を実行する（既定・上限120秒） |
| `push` | 手元のファイルやディレクトリを箱庭内の絶対パスへ送る（上限64 MiB） |
| `pull` | 箱庭内の絶対パスから手元へファイルやディレクトリを取り出す（上限64 MiB） |
| `snapshot` | 箱庭のディスク全体を名前付きスナップショットとして保存する |
| `restore` | 指定スナップショットへ箱庭を復元して再起動する |

既定では全ての箱庭の手前に合言葉ゲートが置かれます。
ブラウザで1度合言葉を入力すると14日間有効なCookieが発行されて全箱庭を通過できます。
お試しの箱庭は作成から7日後に自動削除されるため永続化したい場合のみ `permanent: true` を指定します。

API経路や転送仕様などの詳細は[仕様書](docs/spec/hakoniwa.md)で確認できます。

## 注意点

- ホスト側はDebian 13とIncusが必須でmacOSやDocker単体では動作しません。
- サーバーは `127.0.0.1` の平文HTTPで待ち受けるため手前にCloudflare TunnelなどのTLS終端を置いてください。
- 所有者1人とそのエージェント向けの試作構成であり不特定多数への公開マルチテナント用途は想定していません。
- お試しの箱庭の7日期限は延長できず削除後の復元もできません。

## ライセンス

[MIT License](LICENSE)
