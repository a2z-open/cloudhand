# CloudHand private terminal

The browser terminal is for direct operator input. Caddy authenticates requests on loopback, then forwards them over a private Unix socket to ttyd. A dedicated tmux session keeps shell history and running processes attached across browser reconnects. Closing the browser leaves the session running. Exiting its last shell ends the session.

## On the Mac

Install the dependencies with `brew install ttyd tmux caddy`. Run `./scripts/terminal-start.sh` in a terminal, then open [the Mac terminal](http://127.0.0.1:4318/) in the browser. Sign in as `operator`. Copy the local password to the clipboard by running this in the native Terminal app.

```sh
cut -d: -f2 "$HOME/.config/cloudhand/terminal-login" | pbcopy
```

[Interactive Codex](http://127.0.0.1:4318/codex/) uses the same operator login on the local Mac. It opens the installed Codex CLI in a separate persistent session. Type a prompt or use the CLI plugin menu there. Prompts use your existing Codex account and its usage limits. The session starts in `~/.local/share/cloudhand/codex-workspace` with workspace-write sandboxing and on-request approvals. Both terminal sessions survive gateway restarts. The Codex route requires the Mac CLI and a loopback-only gateway configuration.

This terminal runs as your Mac account. To launch it independently of a shell window for this login session, install the launcher outside macOS-protected document directories.

```sh
install -m 700 scripts/terminal-start.sh "$HOME/.config/cloudhand/terminal-start.sh"
launchctl submit -l com.cloudhand.terminal-local -- "$HOME/.config/cloudhand/terminal-start.sh"
```

Stop the independently launched terminal with `launchctl remove com.cloudhand.terminal-local`.

## On a private Linux VM

Install `caddy`, `ttyd`, `tmux`, `openssl` and `iptables`. Use a ttyd build that supports `--writable`, `--check-origin` and Unix domain sockets. The installer uses a dedicated Linux user with a locked password and no sudo access.

```sh
sudo ./deploy/terminal-install.sh
```

Keep the VM terminal's port 4318 private. Use SSH to forward a local loopback connection to it. Replace `administrator@vm` with the deployment's SSH target.

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:4328:127.0.0.1:4318 administrator@vm
```

With the tunnel running, visit [the VM terminal](http://127.0.0.1:4328/) and sign in as `operator`. The VM creates its own password. Copy that password to your Mac clipboard through the administrator's SSH connection.

```sh
ssh administrator@vm 'sudo -n cut -d: -f2 /home/cloudhand-terminal/.config/cloudhand/terminal-login' | pbcopy
```

Store CloudHand's service credentials under `/etc/cloudhand` with root-only file access. Keep the app's firewall rule that blocks the terminal user from reaching the private app listener on port 4327.

## Optional HTTPS access

For access without an SSH tunnel, install the terminal with `CLOUDHAND_TERMINAL_PUBLIC_HOST` set to its dedicated DNS hostname. Apply the same hostname in the CloudHand HTTPS publisher. The publisher terminates HTTPS and forwards terminal requests to port 4318, where the terminal gateway authenticates the operator. Use the VM terminal password from above, which is separate from the CloudHand app's password.

## Verification

Run `uv run --with websocket-client scripts/terminal-smoke.py` on the Mac after launching the Mac terminal. The smoke test verifies failed and successful logins, WebSocket origin checks, and a shell variable retained across two separate connections. For the VM, pass port `4328` and `--stdin` and pipe the full VM login file from the administrator's SSH command directly into the test.
