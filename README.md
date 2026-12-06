# hakoniwa

エージェントがホストの上に小さなLinuxの箱庭（Incusのシステムコンテナ）を作り、中でアプリを動かして`<箱庭名>.<ドメイン>`で公開するための、HTTP API・リバースプロキシとローカルstdio MCP。

背景と方針は[AGENTS.md](AGENTS.md)、道具と公開の仕様は[docs/spec/hakoniwa.md](docs/spec/hakoniwa.md)、ホストへの導入とエージェントからの接続は[docs/host-setup.md](docs/host-setup.md)にある。

```sh
just setup
just --list
```

## ライセンス

[MIT](LICENSE)
