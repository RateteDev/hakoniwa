#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ] || [ -z "${SUDO_USER:-}" ]; then
  echo "run with sudo from the user that will run hakoniwa" >&2
  exit 1
fi

REPO="$(cd "$(dirname "$0")/.." && pwd)"
RUN_USER="$SUDO_USER"
RUN_HOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
BUN="$(sudo -iu "$RUN_USER" bash -lc 'command -v bun' || true)"
if [ -z "$BUN" ]; then
  echo "bun not found in $RUN_USER's login PATH; install bun or expose it in login PATH, then run this again" >&2
  exit 1
fi

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y incus

if [ -z "$(incus storage list --format csv)" ]; then
  incus admin init --minimal
fi
if ! incus network show incusbr0 >/dev/null 2>&1; then
  echo "incusbr0 does not exist: create it with 'incus network create incusbr0' and attach it to the default profile, then run this again" >&2
  exit 1
fi

usermod -aG incus-admin "$RUN_USER"

incus profile set default raw.apparmor 'signal (send,receive) peer=@{profile_name}//&unconfined,
ptrace (read,trace) peer=@{profile_name}//&unconfined,'

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
  ufw allow in on incusbr0
  ufw route allow in on incusbr0
  ufw route allow out on incusbr0
fi

if command -v docker >/dev/null 2>&1; then
  cat > /etc/systemd/system/hakoniwa-forward.service <<UNIT
[Unit]
Description=Allow forwarding for the Incus bridge next to Docker
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -i incusbr0 -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -i incusbr0 -j ACCEPT'
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -o incusbr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -o incusbr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT'

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now hakoniwa-forward.service
fi

cat > /etc/systemd/system/hakoniwa.service <<UNIT
[Unit]
Description=hakoniwa
After=network-online.target incus.service
Wants=network-online.target

[Service]
User=$RUN_USER
SupplementaryGroups=incus-admin
WorkingDirectory=$REPO
ExecStart=$BUN --env-file=$RUN_HOME/.config/hakoniwa/env apps/server/src/index.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload

echo "done: write $RUN_HOME/.config/hakoniwa/env, then run 'systemctl enable --now hakoniwa'"
