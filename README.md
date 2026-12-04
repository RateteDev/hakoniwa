# hakoniwa

エージェントがホストの上に小さなLinuxの箱（Incusのシステムコンテナ）を作り、中でアプリを動かして`<箱名>.<ドメイン>`で公開するための、MCPサーバーとリバースプロキシ。

背景と方針は[AGENTS.md](AGENTS.md)、道具と公開の仕様は[docs/spec/hakoniwa.md](docs/spec/hakoniwa.md)、ホストへの導入は[docs/host-setup.md](docs/host-setup.md)にある。

```sh
just setup
just --list
```
