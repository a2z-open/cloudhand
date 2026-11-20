#!/usr/bin/env bash
set -euo pipefail
domain=${1:?Provide the public judge hostname}
[[ $domain =~ ^[a-z0-9][a-z0-9.-]+[a-z0-9]$ ]]
cd "$(dirname "$0")/.."
ssh_cfg=${CLOUDHAND_SSH_CONFIG:-$HOME/.config/cloudhand/ssh.conf}
ssh_run=(ssh -F "$ssh_cfg" -o BatchMode=yes -o StrictHostKeyChecking=yes "${CLOUDHAND_SSH_HOST:-cloudhand-demo}")
release="/opt/cloudhand-judges/releases/$(date -u +%Y%m%dT%H%M%SZ)-$$"
npm run build
COPYFILE_DISABLE=1 tar --exclude='*.test.*' --exclude='._*' -czf - \
  package.json src/*.js server/*.mjs deploy/open_computer_use.py deploy/cloudhand-judges.service \
  dist/index.html dist/assets dist/fonts dist/sky.webp dist/favicon.svg | \
  "${ssh_run[@]}" "set -e; umask 022; mkdir -p '$release'; tar -xz --no-same-owner -C '$release'; chmod -R a+rX '$release'"
"${ssh_run[@]}" bash -s -- "$release" "$domain" <<'REMOTE'
set -euo pipefail
release=$1
domain=$2
base=/opt/cloudhand-judges
install -d -m 0755 /etc/caddy/cloudhand-public
install -m 0644 "$release/deploy/cloudhand-judges.service" /etc/systemd/system/cloudhand-judges.service
printf 'CLOUDHAND_JUDGE_ORIGIN=https://%s\n' "$domain" > /etc/cloudhand/judges.env
chmod 0600 /etc/cloudhand/judges.env
previous=$(readlink "$base/current" || true)
ln -s "$release" "$base/next-$$"
mv -Tf "$base/next-$$" "$base/current"
systemctl daemon-reload
systemctl enable cloudhand-judges >/dev/null
systemctl restart cloudhand-judges
if ! curl -fsS --max-time 4 --retry 6 --retry-connrefused --retry-delay 1 http://127.0.0.1:4330/ -o /dev/null; then
  if [[ -n "$previous" ]]; then ln -sfn "$previous" "$base/current"; systemctl restart cloudhand-judges; fi
  exit 1
fi
config=/etc/caddy/Caddyfile
site=/etc/caddy/cloudhand-public/judges.caddy
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -p "$config" "$tmp/original"
if [[ -f "$site" ]]; then cp -p "$site" "$tmp/site"; fi
cat > "$tmp/next-site" <<EOF
$domain {
  encode gzip
  header {
    X-Content-Type-Options nosniff
    Referrer-Policy no-referrer
    X-Frame-Options DENY
  }
  @static path /assets/* /fonts/* /sky.webp /favicon.svg
  handle @static {
    root * /opt/cloudhand-judges/current/dist
    file_server
  }
  handle {
    request_body {
      max_size 2MB
    }
    reverse_proxy 127.0.0.1:4330 {
      header_up Host 127.0.0.1:4330
      header_up -Authorization
      header_up -X-CloudHand-Device
    }
  }
}
EOF
restore() {
  install -o root -g caddy -m 0640 "$tmp/original" "$config"
  if [[ -f "$tmp/site" ]]; then install -m 0644 "$tmp/site" "$site"; else rm -f "$site"; fi
}
cp "$config" "$tmp/candidate"
if ! grep -Fxq 'import /etc/caddy/cloudhand-public/*.caddy' "$tmp/candidate"; then
  printf '\nimport /etc/caddy/cloudhand-public/*.caddy\n' >> "$tmp/candidate"
fi
install -m 0644 "$tmp/next-site" "$site"
if ! caddy validate --config "$tmp/candidate" --adapter caddyfile > "$tmp/validation" 2>&1; then
  tail -c 800 "$tmp/validation" >&2
  restore
  exit 1
fi
install -o root -g caddy -m 0640 "$tmp/candidate" "$config"
if ! systemctl restart caddy; then restore; systemctl restart caddy; exit 1; fi
systemctl is-active cloudhand-judges caddy
REMOTE
