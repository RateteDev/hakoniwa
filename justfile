set shell := ["bash", "-euo", "pipefail", "-c"]

[doc('依存を入れる（cloneのあとに1度）')]
[group('Setup')]
setup:
    bun install --frozen-lockfile
    git config core.hooksPath .githooks

[doc('サーバーを起こす。設定はHAKONIWA_ENV_FILE（既定は~/.config/hakoniwa/env）のファイルから読む')]
[group('Server')]
server-serve:
    bun --env-file="${HAKONIWA_ENV_FILE:-$HOME/.config/hakoniwa/env}" apps/server/src/index.ts

[doc('キーとそのハッシュを1組作る。APIキーと合言葉の両方に使う')]
[group('Server')]
server-key:
    bun apps/server/tools/key.ts

[doc('lint・format・型を検査する（ファイルは変えない）')]
[group('CI')]
repo-checks:
    bunx biome check .
    bunx tsc -p tsconfig.json

[doc('lintとformatの自動修正をかける')]
[group('CI')]
repo-fix:
    bunx biome check --write .

[doc('サーバーのユニットテストを走らせる')]
[group('Server')]
server-test:
    bun test apps/server/tests/unit

[doc('ローカルMCPのユニットテストを走らせる')]
[group('MCP')]
mcp-test:
    bun test apps/mcp/tests/unit

[doc('共通プロトコルのユニットテストを走らせる')]
[group('Protocol')]
protocol-test:
    bun test packages/protocol/tests/unit

[doc('手元で全ての自動検査を走らせる')]
[group('CI')]
ci-local: repo-checks server-test mcp-test protocol-test
