#!/bin/bash
set -euo pipefail
test "$(id -u)" = 0
case "$(dpkg --print-architecture)" in
  amd64) digest=21e592698115f0c837adcfc7cb7fe13e0374fbaca4c2d94f05619ebf3a2a7fbc ;;
  arm64) digest=d051495d38241aa7ee4958696de2abac4e20050c7e90004c67ed3648fa7c0b60 ;;
  *) echo 'Open Computer Use does not ship a Linux CLI for this architecture.' >&2; exit 1 ;;
esac
release=1.1.5
filename="open-computer-use-cli-${release}-linux-$(dpkg --print-architecture).tar.gz"
destination="/opt/cloudhand-desktop/open-computer-use-${release}"
packages=(galculator at-spi2-core gir1.2-atspi-2.0 gir1.2-gtk-3.0 python3-gi dbus-daemon)
for package in "${packages[@]}"; do
  if [[ "$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || true)" != installed ]]; then
    if ! DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends "${packages[@]}"; then
      apt-get update
      DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --no-install-recommends "${packages[@]}"
    fi
    break
  fi
done
if [[ -x "$destination" && -f "$destination.sha256" ]] && sha256sum --status --check "$destination.sha256"; then
  exit 0
fi
download="$(mktemp -d)"
trap 'rm -rf -- "$download"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 60 \
  "https://github.com/iFurySt/open-computer-use/releases/download/v${release}/${filename}" \
  -o "$download/$filename"
printf '%s  %s\n' "$digest" "$download/$filename" | sha256sum --check --status
tar -xOzf "$download/$filename" open-computer-use > "$download/open-computer-use"
install -o root -g root -m 755 "$download/open-computer-use" "$destination"
sha256sum "$destination" > "$destination.sha256"
