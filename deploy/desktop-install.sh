#!/bin/bash
set -euo pipefail

if [[ "$EUID" != 0 ]]; then
  echo 'Run the Linux desktop installer as root.' >&2
  exit 1
fi
workspace="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

for dependency in Xtigervnc openbox websockify xterm xauth xdpyinfo; do
  command -v "$dependency" >/dev/null
done
test -r /usr/share/novnc/vnc.html
systemctl is-active --quiet cloudhand-terminal

install -d -m 755 /opt/cloudhand-desktop /etc/systemd/system/cloudhand-terminal.service.d
install -m 755 "$workspace/deploy/desktop-start.sh" /opt/cloudhand-desktop/desktop-start.sh
install -m 644 "$workspace/deploy/desktop.service" /etc/systemd/system/cloudhand-desktop.service
systemctl daemon-reload
systemctl enable --now cloudhand-desktop
for ((attempt = 0; attempt < 20; attempt++)); do
  if [[ -S /run/cloudhand-desktop/rfb.sock ]] &&
    ss -ltnH 'sport = :6080' | awk '$4 == "127.0.0.1:6080" { found = 1 } END { exit !found }'; then break; fi
  sleep 0.5
done
test -S /run/cloudhand-desktop/rfb.sock
ss -ltnH 'sport = :6080' | awk '$4 == "127.0.0.1:6080" { found = 1 } END { exit !found }'
install -m 755 "$workspace/scripts/terminal-start.sh" /opt/cloudhand-terminal/terminal-start.sh
printf '[Service]\nEnvironment=CLOUDHAND_DESKTOP_ENABLED=1\n' > /etc/systemd/system/cloudhand-terminal.service.d/desktop.conf
systemctl daemon-reload
systemctl restart cloudhand-terminal
