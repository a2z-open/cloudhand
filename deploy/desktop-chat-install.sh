#!/bin/bash
set -euo pipefail
base="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
test "$(id -u)" = 0
systemctl is-active --quiet cloudhand-desktop
if [[ ! -x /usr/bin/xcalc || ! -x /usr/bin/xedit || ! -x /usr/bin/import || ! -x /usr/bin/netsurf-gtk ]] ||
  ! /usr/bin/python3 -c 'from Xlib import display; from Xlib.ext import shape'; then
  if ! DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends x11-apps python3-xlib imagemagick netsurf-gtk; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends x11-apps python3-xlib imagemagick netsurf-gtk
  fi
fi
test -x /usr/bin/xmessage
test -x /usr/bin/xterm
bash "$base/open-computer-use-install.sh"
bridge_changed=false
if ! cmp -s "$base/desktop-chat.py" /opt/cloudhand-desktop/desktop-chat.py ||
   ! cmp -s "$base/ocu_scratchpad.py" /opt/cloudhand-desktop/ocu_scratchpad.py ||
   ! cmp -s "$base/open_computer_use.py" /opt/cloudhand-desktop/open_computer_use.py ||
   ! cmp -s "$base/desktop-chat.service" /etc/systemd/system/cloudhand-desktop-chat.service ||
   ! cmp -s "$base/desktop-chat.socket" /etc/systemd/system/cloudhand-desktop-chat.socket; then
  bridge_changed=true
fi
install -m 755 "$base/desktop-chat.py" /opt/cloudhand-desktop/desktop-chat.py
install -m 644 "$base/ocu_scratchpad.py" /opt/cloudhand-desktop/ocu_scratchpad.py
install -m 644 "$base/open_computer_use.py" /opt/cloudhand-desktop/open_computer_use.py
install -m 644 "$base/desktop-chat.service" /etc/systemd/system/cloudhand-desktop-chat.service
install -m 644 "$base/desktop-chat.socket" /etc/systemd/system/cloudhand-desktop-chat.socket
systemctl daemon-reload
systemctl enable --now cloudhand-desktop-chat.socket
if [[ $bridge_changed == true ]]; then
  systemctl restart cloudhand-desktop-chat
else
  systemctl start cloudhand-desktop-chat
fi
for ((i=0;i<30;i++)); do
  if [[ -S /run/cloudhand-desktop-chat.sock ]]; then exit 0; fi
  sleep 0.1
done
exit 1
