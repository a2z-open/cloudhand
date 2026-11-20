#!/bin/bash
set -euo pipefail
umask 077

stage=${1:?Upload directory required}
[[ $EUID = 0 && $stage =~ ^/var/tmp/cloudhand\.[a-zA-Z0-9]+$ ]]
[[ -O $stage && -f "$stage/workspace.tar.gz" ]]
app=/opt/cloudhand
install -d -m 0755 "$app" "$app/releases"
exec 9>"$app/.deploy.lock"
flock 9

if ! id cloudhand >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/cloudhand --shell /usr/sbin/nologin cloudhand
fi
# Reserve this account before either service starts, including on a fresh server.
if ! id cloudhand-terminal >/dev/null 2>&1; then
  useradd --system --user-group --create-home --home-dir /home/cloudhand-terminal --shell /bin/bash cloudhand-terminal
fi
chmod 0700 /home/cloudhand-terminal
install -d -m 0700 -o cloudhand -g cloudhand /var/lib/cloudhand
install -d -m 0700 /etc/cloudhand

node="$app/node/bin/node"
if ! "$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) === 24 ? 0 : 1)' >/dev/null 2>&1; then
  case "$(uname -m)" in
    x86_64) architecture=x64 ;;
    aarch64) architecture=arm64 ;;
    *) printf 'Unsupported CPU architecture.\n' >&2; exit 1 ;;
  esac
  node_dist=https://nodejs.org/dist/latest-v24.x
  curl --proto '=https' --fail --silent --show-error --retry 2 "$node_dist/SHASUMS256.txt" -o "$stage/node-checksums"
  archive_re="^node-v24[.][0-9]+[.][0-9]+-linux-$architecture[.]tar[.]xz$"
  read -r checksum archive < <(awk -v pattern="$archive_re" '$2 ~ pattern {print $1, $2; exit}' "$stage/node-checksums")
  curl --proto '=https' --fail --silent --show-error --retry 2 "$node_dist/$archive" -o "$stage/$archive"
  (cd "$stage" && printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --status)
  install -d -m 0755 "$app/node"
  tar -xJf "$stage/$archive" --strip-components=1 --no-same-owner -C "$app/node"
fi

release=$(mktemp -d "$app/releases/release.XXXXXXXX")
previous=$(readlink "$app/current" || true)
cleanup() {
  if [[ $(readlink "$app/current" || true) != "$release" ]]; then rm -rf "$release"; fi
}
trap cleanup EXIT
(umask 022; tar -xzf "$stage/workspace.tar.gz" --no-same-owner -C "$release")
install -d -o nobody -g nogroup -m 0700 "$release/.build-home"
chown -R nobody:nogroup "$release"
(
  cd "$release"
  umask 022
  runuser -u nobody -- env -i HOME="$release/.build-home" PATH="$app/node/bin:/usr/bin:/bin" npm ci --ignore-scripts --no-audit --no-fund
  runuser -u nobody -- env -i HOME="$release/.build-home" PATH="$app/node/bin:/usr/bin:/bin" npm run build
)
rm -rf "$release/.build-home"
chown -R root:root "$release"
chmod -R go-w "$release"
chmod 0755 "$release"
test -r "$release/dist/index.html"
"$node" --check "$release/server/index.mjs"

if [[ -f "$stage/inference.env" ]]; then
  install -m 0600 "$stage/inference.env" /etc/cloudhand/inference.env.next
  mv -f /etc/cloudhand/inference.env.next /etc/cloudhand/inference.env
fi
if [[ ! -f /etc/cloudhand/inference.env ]]; then
  install -m 0600 /dev/null /etc/cloudhand/inference.env
fi

install -m 0644 "$stage/cloudhand.service" /etc/systemd/system/cloudhand.service
install -m 0644 "$stage/cloudhand-terminal-guard.service" /etc/systemd/system/cloudhand-terminal-guard.service
install -m 0755 "$stage/cloudhand-terminal-guard" /usr/local/sbin/cloudhand-terminal-guard
install -d -m 0755 /etc/systemd/system/cloudhand.service.d
printf '[Unit]\nRequires=cloudhand-terminal-guard.service\nAfter=cloudhand-terminal-guard.service\n' > /etc/systemd/system/cloudhand.service.d/terminal-guard.conf
test -x /usr/sbin/iptables
systemctl daemon-reload
systemctl start cloudhand-terminal-guard

switch_release() {
  ln -s "$1" "$app/.next.$$"
  mv -Tf "$app/.next.$$" "$app/current"
}
if [[ -f "$stage/extensions.json" ]]; then
  install -m 0600 -o cloudhand -g cloudhand "$stage/extensions.json" /var/lib/cloudhand/extensions.json.next
  mv -f /var/lib/cloudhand/extensions.json.next /var/lib/cloudhand/extensions.json
fi
if systemctl is-active --quiet cloudhand-desktop && [[ -f "$stage/desktop-chat-install.sh" ]]; then
  bash "$stage/desktop-chat-install.sh"
fi
switch_release "$release"
systemctl enable cloudhand.service
if systemctl restart cloudhand.service; then
  for ((attempt=0; attempt<20; attempt++)); do
    if curl --noproxy '*' --fail --silent --max-time 1 http://127.0.0.1:4327/api/runtime; then
      printf '\n'
      exit 0
    fi
    sleep 1
  done
fi
printf 'CloudHand failed its health check. Inspect journalctl -u cloudhand.\n' >&2
if [[ -n $previous ]]; then
  switch_release "$previous"
  systemctl restart cloudhand.service
else
  rm -f "$app/current"
  systemctl stop cloudhand.service
fi
exit 1
