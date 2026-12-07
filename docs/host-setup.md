# ホストへの導入

Debian 13のホストで動かします。
開発用VMでの検証に加え、Docker・ufw・AppArmor 5ベータ版・カーネル7.0環境のDebian系実機でも動作確認済みです。

## 1. 土台を入れる

ホスト上で管理者権限を付けて実行します。

```sh
# ホストの依存環境とsystemdユニットを導入する
sudo scripts/host-setup.sh
```

スクリプトは次の設定をホストへ入れます。

| 内容 | 理由 |
|---|---|
| `incus` を入れ保存領域が無ければ `incusbr0` 込みの最小構成で初期化する（保存領域のみあり `incusbr0` が無い場合は作成手順を表示して停止） | 箱庭を動かす仮想化基盤を用意するため |
| 実行ユーザーを `incus-admin` グループへ追加する | サーバーが `incus` コマンドを呼ぶため |
| Docker導入済みなら起動ごとに `incusbr0` の転送を許可する常駐設定を置く | Dockerが転送ポリシーを既定で拒否にするのを回避するため |
| Incusの `default` プロファイルへ `@{profile_name}//&unconfined` の `signal` と `ptrace` を許可するAppArmor規則を足す | AppArmor 5ベータ版（カーネル7.0系）で `systemd-networkd` が拒否されIPv4が付かないのを防ぐため |
| ufwが有効なら `incusbr0` の受信と入出力転送を許可する | ufwがDHCPと転送を遮断して通信不能になるのを防ぐため |
| サーバー常駐用の `hakoniwa.service` を配置する | ホスト起動時に自動でサーバーを立ち上げるため |

グループ追加は再ログイン後に反映されます。
サービス側はユニットの `SupplementaryGroups` で `incus-admin` を持つため再ログインなしで動作します。
`bun` は `sudo -iu <ユーザー>` で開くログインシェルの `PATH` に必要です。
`mise` を使う場合は非対話シェルでも読まれる `~/.profile` へ `~/.local/share/mise/shims` を追加してください。

## 2. キーを作り設定を書く

```sh
# 依存関係とGitフックを入れる
just setup
# API用キーの組を作る（keyは再表示されないため控えておく）
just server-key
# 合言葉用キーの組を作る
just server-key
```

1つ目をAPIキーに使い2つ目を合言葉にします。
出力された `hash` を `~/.config/hakoniwa/env` へ書きます。

```dotenv
HAKONIWA_DOMAIN=example.com
HAKONIWA_PORT=8787
HAKONIWA_API_KEY_HASH=<1つ目のhash>
HAKONIWA_GATE_KEY_HASH=<2つ目のhash>
```

設定を書いたらサービスを有効化して起動します。

```sh
# hakoniwaサーバーを有効化して即座に起動する
sudo systemctl enable --now hakoniwa
```

## 3. トンネルを向ける

Cloudflareの設定はこの1回だけです。

1. DNSへ `*` のCNAMEレコードを追加し `<トンネルID>.cfargotunnel.com` へ向ける
2. `cloudflared` の `ingress` へワイルドカード設定を追加する

```yaml
ingress:
  - hostname: "*.example.com"
    service: http://127.0.0.1:8787
  - service: http_status:404
```

個別のDNSレコードを持つ既存のサブドメインはワイルドカードより優先して動作します。

## 4. エージェントから繋ぐ

エージェントを動かすVMや端末へリポジトリを配置し `just setup` 実行後にローカルstdio MCP（`apps/mcp/src/index.ts`）を登録します。

```sh
# 依存関係を入れる
just setup
# Claude Codeへ登録する
claude mcp add hakoniwa \
  -e HAKONIWA_URL=https://hakoniwa.example.com \
  -e HAKONIWA_API_KEY=<APIキー> \
  -- bun <リポジトリ>/apps/mcp/src/index.ts
# Antigravity (agy) へ登録する
agy mcp add \
  -e HAKONIWA_URL=https://hakoniwa.example.com \
  -e HAKONIWA_API_KEY=<APIキー> \
  hakoniwa -- bun <リポジトリ>/apps/mcp/src/index.ts
```

APIキーを外部コマンドから取得する場合は `HAKONIWA_API_KEY` の代わりに `HAKONIWA_API_KEY_CMD` を指定します。
