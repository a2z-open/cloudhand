#!/bin/bash
set -euo pipefail
umask 077
config="$HOME/.config/cloudhand"
target="${1:-}"
if [[ -z "$target" ]]; then
  choice="$(/usr/bin/osascript -e 'set picked to choose from list {"Akamai workspace", "Akamai terminal", "Akamai desktop", "Mac terminal", "Interactive Codex"} with prompt "Choose what to sign in to."' -e 'if picked is false then return ""' -e 'return item 1 of picked')"
  case "$choice" in
    'Akamai workspace') target=workspace ;;
    'Akamai terminal') target=terminal ;;
    'Akamai desktop') target=desktop ;;
    'Mac terminal') target=mac-terminal ;;
    'Interactive Codex') target=codex ;;
    '') exit 0 ;;
    *) exit 1 ;;
  esac
fi

case "$target" in
  workspace) label="Akamai workspace"; service=workspace; login="$config/cloud-login" ;;
  terminal) label="Akamai terminal"; service=terminal; login="$config/cloud-terminal-login" ;;
  desktop) label="Akamai desktop"; service=desktop; login="$config/cloud-terminal-login" ;;
  mac-terminal) label="Mac terminal"; service=mac-terminal; login="$config/terminal-login" ;;
  codex) label="Interactive Codex"; service=mac-terminal; login="$config/terminal-login" ;;
  *) exit 1 ;;
esac

private_file() {
  [[ -f "$1" && ! -L "$1" && -O "$1" && -r "$1" && "$(/usr/bin/stat -f '%Lp' "$1")" == 600 ]]
}
if ! private_file "$login" || ! private_file "$config/$service-url"; then
  if [[ $# -eq 0 ]]; then /usr/bin/osascript -e 'display alert "This sign-in is not configured on this Mac."'; fi
  exit 1
fi
IFS= read -r destination < "$config/$service-url"
if [[ "$service" == mac-terminal ]]; then
  [[ "$destination" == 'http://127.0.0.1:4318/' ]]
  if [[ "$target" == codex ]]; then destination+="codex/"; fi
elif [[ ! "$destination" =~ ^https://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]+)?(/[a-zA-Z0-9._~/-]*)?$ ]]; then
  exit 1
fi

consent="$(/usr/bin/osascript - "$label" "$destination" <<'APPLESCRIPT'
on run argv
  tell current application to activate
  set promptText to "Open " & item 1 of argv & " at " & item 2 of argv & " and copy its password? Enter operator as the username, then paste the password in the browser sign-in prompt."
  try
    set picked to display dialog promptText buttons {"Cancel", "Copy and Open"} default button "Copy and Open" cancel button "Cancel" with title "CloudHand Login" giving up after 50
    if gave up of picked then return "cancelled"
    return button returned of picked
  on error number -128
    return "cancelled"
  end try
end run
APPLESCRIPT
)"
[[ "$consent" == 'Copy and Open' ]] || exit 0
IFS=: read -r username password < "$login"
[[ "$username" == operator && -n "$password" ]]
printf '%s' "$password" | /usr/bin/pbcopy
unset password
/usr/bin/open "$destination"
printf '%s\n' opened
