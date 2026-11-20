# CloudHand Linux desktop

Open [the Linux desktop](https://terminal.66-175-217-106.sslip.io/desktop/) and use the same operator login as the [cloud terminal](https://terminal.66-175-217-106.sslip.io/). An xterm window opens in the desktop. Right-click the desktop background and select Terminal Emulator to open another one. Closing or reloading the browser leaves the cloud display and its applications running.

## Open a website in the Linux desktop

Right-click the empty desktop background and select **Web browser**. You can also type `netsurf-gtk` into the xterm window inside the desktop. Enter a URL in NetSurf’s address bar. NetSurf is suitable for many documentation and static sites. Its JavaScript support is limited, so modern web apps may need your regular browser.

In CloudHand chat, ask “Open web browser on the cloud desktop” and approve the action to open a blank NetSurf window.

## Install on Ubuntu 24.04

Set up the cloud terminal and its public HTTPS site first. The desktop reuses the terminal's user, login, and loopback gateway.

```sh
apt-get install --no-install-recommends tigervnc-standalone-server openbox novnc websockify xterm xfonts-base xauth x11-utils netsurf-gtk
update-alternatives --install /usr/bin/x-www-browser x-www-browser /usr/bin/netsurf-gtk 20
bash deploy/desktop-install.sh
```

Installation starts a dedicated display service and reloads the terminal gateway. TigerVNC listens on a mode-0600 Unix socket inside a mode-0700 runtime directory. The websockify port listens on loopback and the terminal firewall rule restricts access to the terminal service user. The gateway checks the operator login and the WebSocket Origin before forwarding desktop traffic.

From the owner’s Mac, check both public routes using the credentials stored on the VM.

```sh
ssh -F "$HOME/.config/cloudhand/ssh.conf" cloudhand-demo 'cat /home/cloudhand-terminal/.config/cloudhand/terminal-login' |
  uv run --with websocket-client scripts/terminal-smoke.py --public --stdin
```
