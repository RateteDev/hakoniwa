<p align="center">
  <br>
  <br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="../../assets/logo-light.svg">
    <img src="../../assets/logo-light.svg" alt="hakoniwa logo" width="360">
  </picture>
  <br>
</p>
<p align="center">
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/runtime-Bun-f9f1e1?logo=bun&logoColor=black" alt="Runtime: Bun"></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-2EA44F" alt="License: MIT"></a>
</p>
<p align="center">
  <a href="../../README.md">日本語</a> ・ English
</p>
<br/>

# hakoniwa

A development sandbox for AI agents to spin up Debian 13 hakoniwa instances (Incus system containers) on your host and publish them straight to `<name>.<domain>`.

- 📦 Launch an Incus container and expose its preview URL with a single `create` call
- 🔒 Protect every hakoniwa instance behind a passphrase gate without touching Cloudflare DNS or Access (no VPN required)
- 🛠️ Run root commands, transfer files, and manage disk snapshots through 8 local stdio MCP tools
- 🧹 Automatically delete temporary trial instances after 7 days to keep the host clean

The host server requires Debian 13 and Incus.
The local stdio MCP bridge runs on Bun.

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../assets/architecture-light.svg">
  <img src="../../assets/architecture-light.svg" alt="hakoniwa architecture diagram: ChatGPT, Claude, and Gemini AI agents connect via MCP and a Cloudflare wildcard tunnel (*.example.com) to a Debian 13 and Bun host running hakoniwa with demo.example.com (7d) and app.example.com (permanent) Linux containers. The owner's smartphone reaches containers directly without a VPN through the passphrase gate.">
</picture>

Your agent calls `hakoniwa.<domain>/api/*` through the local stdio MCP server (`apps/mcp`).
You open `<name>.<domain>` straight from a smartphone or desktop browser without a VPN.

## Setup

Clone this repository on both the Debian 13 host and the machine running your AI agent.

```sh
# Install dependencies and Git hooks (run once after cloning)
just setup
# Install Incus, forwarding rules, and systemd units on the Debian 13 host
sudo scripts/host-setup.sh
# Generate two key/hash pairs (use the first for the API key and the second for the gate passphrase)
just server-key
just server-key
# Start the server after writing ~/.config/hakoniwa/env
sudo systemctl enable --now hakoniwa
```

On the agent machine, install dependencies and register the local stdio MCP server.

```sh
# Install dependencies on the agent machine
just setup
# Register the local stdio MCP server in Claude Code (or use `agy mcp add` for Antigravity)
claude mcp add hakoniwa \
  -e HAKONIWA_URL=https://hakoniwa.example.com \
  -e HAKONIWA_API_KEY=<API_KEY> \
  -- bun <REPO>/apps/mcp/src/index.ts
```

See the [Host setup guide](../host-setup.md) for `~/.config/hakoniwa/env`, wildcard tunnel setup, `agy mcp add`, and `HAKONIWA_API_KEY_CMD`.

## Usage

| Tool | Behavior |
|---|---|
| `list` | List all hakoniwa instances with URL, expiry, gate, port, status, IPv4, and snapshots |
| `create` | Create and boot a Debian 13 instance (`permanent`, `gate`, and `port` optional) |
| `destroy` | Permanently delete a hakoniwa instance together with its data and snapshots |
| `shell` | Run `bash -lc` as root inside an instance (default and max 120 seconds) |
| `push` | Copy a local file or directory to an absolute path in an instance (64 MiB wire limit) |
| `pull` | Copy a file or directory from an absolute path in an instance to local (64 MiB wire limit) |
| `snapshot` | Save the entire disk of an instance under a snapshot name |
| `restore` | Roll back an instance disk to a snapshot and restart it |

By default, every instance sits behind a passphrase gate (`hakoniwa_gate` cookie, valid across all instances for 14 days).
Trial instances expire and are automatically deleted 7 days after creation unless `permanent: true` is specified.

See the [Specification](../spec/hakoniwa.md) for API routes, environment variables, and transfer semantics.

## Notes

- The host requires Debian 13 and Incus; macOS or standalone Docker hosts are not supported.
- The server listens over plaintext HTTP on `127.0.0.1` and expects a TLS-terminating tunnel in front of it.
- This project is an experimental setup built for a single owner and their AI agents, not multi-tenant public hosting.
- The 7-day trial expiration cannot be extended, and destroyed instances cannot be recovered.

## License

[MIT License](../../LICENSE)
