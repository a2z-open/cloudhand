#!/bin/bash
set -euo pipefail
umask 077

domain=${1:?Public HTTPS hostname required}
[[ $domain =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ ]]
terminal_domain=${CLOUDHAND_TERMINAL_PUBLIC_HOST:-}
if [[ -n $terminal_domain ]]; then
  [[ $terminal_domain != "$domain" && $terminal_domain =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ ]]
fi
preview_domain=${CLOUDHAND_PREVIEW_PUBLIC_HOST:-}
if [[ -n $preview_domain ]]; then
  [[ $preview_domain != "$domain" && $preview_domain != "$terminal_domain" && $preview_domain =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ ]]
fi
host=${2:-cloudhand-deploy}
[[ $host =~ ^[[:alnum:]][[:alnum:].@_-]+$ ]]
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/cloudhand"
ssh_config="${CLOUDHAND_SSH_CONFIG:-$config_dir/ssh.conf}"
ssh_run=(ssh -F "$ssh_config" -o BatchMode=yes -o StrictHostKeyChecking=yes "$host")
credentials="$config_dir/cloud-login"

caddy_auth=$("${ssh_run[@]}" 'printf ":80 {\n basic_auth {\n x somehash\n }\n}\n" | caddy adapt --config /dev/stdin --adapter caddyfile >/dev/null 2>&1 && printf basic_auth || printf basicauth')
[[ $caddy_auth = basic_auth || $caddy_auth = basicauth ]]
if [[ ! -e "$credentials" ]]; then
  (set -o noclobber; printf 'operator:%s\n' "$(openssl rand -hex 32)" > "$credentials")
fi
[[ -O "$credentials" && -f "$credentials" && ! -L "$credentials" ]]
chmod 600 "$credentials"
IFS= read -r login < "$credentials"
[[ $login =~ ^operator:[a-f0-9]{64}$ ]]
password_hash="$(printf '%s\n' "${login#*:}" | htpasswd -nBi operator)"
password_hash=${password_hash#*:}
unset login
[[ $password_hash = '$2'* ]]

{
cat <<EOF_CADDY
{
  admin off
  servers {
    strict_sni_host
  }
}

import /etc/caddy/cloudhand-public/*.caddy

$domain {
  $caddy_auth {
    operator $password_hash
  }
  header {
    Cache-Control "no-store"
    X-Frame-Options "DENY"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "no-referrer"
  }

  @wrongOrigin {
    header Origin *
    not header Origin https://$domain
  }
  respond @wrongOrigin 403

  reverse_proxy 127.0.0.1:4327 {
    header_up Host 127.0.0.1:4327
    header_up -Authorization
    header_up Origin "^https://$domain\$" "http://127.0.0.1:4327"
  }
}
EOF_CADDY
if [[ -n $terminal_domain ]]; then
  cat <<EOF_TERMINAL

$terminal_domain {
  header {
    Cache-Control "no-store"
    Referrer-Policy "no-referrer"
    X-Frame-Options "DENY"
  }
  @wrongOrigin {
    header Origin *
    not header Origin https://$terminal_domain
  }
  respond @wrongOrigin 403
  reverse_proxy 127.0.0.1:4318
}
EOF_TERMINAL
fi
if [[ -n $preview_domain ]]; then
  cat <<EOF_PREVIEW

$preview_domain {
  $caddy_auth bcrypt "CloudHand Project Preview" {
    operator $password_hash
  }
  header {
    Cache-Control "no-store"
    Cross-Origin-Opener-Policy "same-origin"
    Content-Security-Policy "frame-ancestors 'none'"
    Referrer-Policy "no-referrer"
    X-Content-Type-Options "nosniff"
  }
  handle_path /pages/* {
    header Content-Security-Policy "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
    root * /var/lib/cloudhand-pages
    file_server
  }
  handle {
    reverse_proxy unix//run/cloudhand-preview/http.sock {
      header_up -Authorization
      header_up -Cookie
      header_down -Set-Cookie
      header_down -Access-Control-Allow-Origin
      header_down -Access-Control-Allow-Credentials
    }
  }
}
EOF_PREVIEW
fi
} | python3 "$(dirname "$0")/device-gateway.py" | "${ssh_run[@]}" "set -e
  umask 027
  cat > /etc/caddy/CloudHand.new
  caddy validate --config /etc/caddy/CloudHand.new --adapter caddyfile
  if [ -n '$preview_domain' ]; then
    install -d -m 2750 -o cloudhand -g caddy /var/lib/cloudhand-pages
    install -d -m 0755 /etc/systemd/system/cloudhand.service.d
    cat > /etc/systemd/system/cloudhand.service.d/pages.conf <<'PAGES'
[Service]
Environment=CLOUDHAND_PAGES_DIR=/var/lib/cloudhand-pages
ReadWritePaths=/var/lib/cloudhand-pages
PAGES
  fi
  install -o root -g caddy -m 0640 /etc/caddy/CloudHand.new /etc/caddy/Caddyfile
  rm /etc/caddy/CloudHand.new
  systemctl daemon-reload
  systemctl unmask caddy
  systemctl enable caddy
  systemctl restart caddy"
printf 'CloudHand HTTPS configured at https://%s/\nOwner login file %s\n' "$domain" "$credentials"
