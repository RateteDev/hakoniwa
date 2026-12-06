# ホストへの導入

Debian 13のホストを前提にする。
この手順は開発用のVMで確かめたあと、実際のホスト（Dockerとufwが入り、AppArmor 5のベータ版とカーネル7.0を使うDebian系）でも通した。

## 1. 土台を入れる

管理者権限が要るので、所有者がホストで実行する。

```sh
sudo scripts/host-setup.sh
```

スクリプトが行うこと。

| 内容 | 理由 |
|---|---|
| `incus`を入れ、保存領域が無ければ最小構成（`incusbr0`込み）で初期化する（すでに保存領域があり`incusbr0`だけ無い場合は作成手順を出して止める） | 箱庭の実体 |
| 実行したユーザーを`incus-admin`グループへ入れる | サーバーが`incus`コマンドを呼ぶため |
| Dockerがあれば、`incusbr0`の転送を許すルールを起動のたびに入れる常駐の設定を置く | Dockerが転送の既定を拒否にするので、そのままでは箱庭から外へ通信できない |
| Incusの`default`プロファイルに、箱庭のAppArmorが拒否する`signal`と`ptrace`を、箱庭自身の重ね合わせ側（`<プロファイル名>//&unconfined`）に限って許す規則を足す | AppArmor 5のベータ版（Ubuntu系のカーネル7.0）では、箱庭のsystemdが`systemd-networkd`などの起動で拒否され、`initializing`のまま止まって箱庭にIPv4が付かない |
| ufwが有効なら、`incusbr0`への入りと、入る転送・出る転送を許す | ufwがDHCPと転送を落とし、箱庭がIPv4を得られず外へ出られない |
| サーバーを常駐させる設定（`hakoniwa.service`）を置く | 起動時に自動で起こすため |

グループの変更は、ログインし直すと効く。
サーバーはユニットの`SupplementaryGroups`で`incus-admin`を持つので、ログインし直さなくても動く。
`bun`は、`sudo -iu <ユーザー>`のログインシェルのPATHに入っていなければならない。miseなら、`~/.profile`に`~/.local/share/mise/shims`を足す（`~/.bashrc`だけでは非対話のシェルに効かない）。

## 2. キーを作り設定を書く

```sh
just setup
just server-key
just server-key
```

1つ目をAPIキー、2つ目を合言葉にする。
`key`は1度しか表示されないので控え、`hash`を`~/.config/hakoniwa/env`に書く。

```sh
HAKONIWA_DOMAIN=example.com
HAKONIWA_PORT=8787
HAKONIWA_API_KEY_HASH=<1つ目のhash>
HAKONIWA_GATE_KEY_HASH=<2つ目のhash>
```

```sh
sudo systemctl enable --now hakoniwa
```

## 3. トンネルを向ける

Cloudflareを触るのはこの1度だけである。

1. DNSに`*`のCNAMEを、トンネルの`<トンネルID>.cfargotunnel.com`へ向けて足す
2. `cloudflared`の設定の`ingress`に、ワイルドカードを足す

```yaml
ingress:
  - hostname: "*.example.com"
    service: http://127.0.0.1:8787
  - service: http_status:404
```

個別のDNSレコードを持つ既存のサブドメインは、ワイルドカードより優先されてそのまま動く。

## 4. エージェントから繋ぐ

エージェントを動かすVMや端末にこのリポジトリを置いて `just setup` を実行し、ローカルstdio MCP（`apps/mcp/src/index.ts`）を登録する。

```sh
claude mcp add hakoniwa -e HAKONIWA_URL=https://hakoniwa.example.com -e HAKONIWA_API_KEY=<APIキー> -- bun <リポジトリ>/apps/mcp/src/index.ts
agy mcp add -e HAKONIWA_URL=https://hakoniwa.example.com -e HAKONIWA_API_KEY=<APIキー> hakoniwa -- bun <リポジトリ>/apps/mcp/src/index.ts
```

APIキーを外部コマンドから取得したい場合は、`HAKONIWA_API_KEY`の代わりに`HAKONIWA_API_KEY_CMD`を渡す。
