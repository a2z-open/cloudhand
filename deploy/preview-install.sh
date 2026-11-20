#!/bin/bash
set -euo pipefail

if [[ "$EUID" != 0 ]]; then
  echo 'Run the preview installer as root.' >&2
  exit 1
fi
deploy="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
getent group caddy cloudhand-terminal >/dev/null
if ! id cloudhand-preview >/dev/null 2>&1; then
  useradd --system --no-create-home --gid caddy --shell /usr/sbin/nologin cloudhand-preview
fi

install -d -m 755 /opt/cloudhand-preview /etc/systemd/system/cloudhand-terminal.service.d
install -d -o cloudhand-terminal -g cloudhand-terminal -m 2750 /var/lib/cloudhand-preview
install -m 755 "$deploy/preview.py" /opt/cloudhand-preview/preview.py
ln -sfn /opt/cloudhand-preview/preview.py /usr/local/bin/cloudhand-publish
install -m 644 "$deploy/preview.service" /etc/systemd/system/cloudhand-preview.service
printf '[Service]\nReadWritePaths=/var/lib/cloudhand-preview\n' > /etc/systemd/system/cloudhand-terminal.service.d/preview.conf
systemctl daemon-reload
systemctl enable cloudhand-preview
systemctl restart cloudhand-preview
for ((attempt = 0; attempt < 20; attempt++)); do
  if [[ -S /run/cloudhand-preview/http.sock ]]; then break; fi
  sleep 0.25
done
test -S /run/cloudhand-preview/http.sock
systemctl restart cloudhand-terminal
