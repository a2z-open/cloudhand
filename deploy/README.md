# CloudHand on Linode

CloudHand runs on the Linode's loopback interface as the `cloudhand` system user. It stores its SQLite data under `/var/lib/cloudhand`. A deployment stages and builds a new version before switching the service to that version. It retains the previous release and checks the runtime endpoint after every switch.

## Configure SSH and the server

Create `~/.config/cloudhand/ssh.conf` with a `cloudhand-deploy` entry for administrative deployment and a `cloudhand` entry for browser access. Include the server's independently verified host key in a private known-hosts file and set `UserKnownHostsFile` and `StrictHostKeyChecking yes` in both entries. Use public-key authentication. The browser entry can use a separate forwarding-only SSH account limited to `127.0.0.1:4327` and `127.0.0.1:4318`.

The installer assumes a fresh Ubuntu or Debian server with systemd, Python 3, curl, CA certificates, iptables, xz and OpenSSH. Run `deploy/push-linode.sh` from this project. It installs the current Node.js 24 release when the managed runtime is absent. The server downloads the Node archive and verifies the distribution checksum before extraction. It builds the frontend on Linux.

To enable inference, place the standalone systemd-compatible environment file at `~/.config/cloudhand/inference.env` with mode `0600` before deploying. The deployment stages that file privately and installs it at `/etc/cloudhand/inference.env` with root-only access. Future deployments can omit the local file to preserve the installed configuration. Keep credentials out of the project tree.

## Open the browser

Run `deploy/Open-CloudHand.command` on your Mac. Keep its window open to use the copy running on Linode at [http://127.0.0.1:4327/](http://127.0.0.1:4327/). The launcher also forwards the separately configured terminal. The direct server ports stay on loopback.

For browser access without SSH on the client, install Caddy and select a DNS hostname that resolves to the Linode. Run `deploy/publish-https.sh your-hostname` before opening the server firewall to TCP 80 and 443 for Caddy. It creates an owner login at `~/.config/cloudhand/cloud-login` with mode `0600`. The username precedes the first colon and the password follows it. Enter them in the browser prompt at the HTTPS URL. Keep the SSH forward available while Caddy obtains its certificate. Browser routes require the owner login. The exact POST to `/device/v1` uses a one-time pairing code or a scoped device credential. To add this route to an existing installation, run `deploy/enable-pairing-gateway.sh` with its SSH host alias. The updater validates the changed configuration and preserves the other sites.

The terminal can use its SSH forward, or its own HTTPS hostname and distinct login. For HTTPS, configure the terminal gateway's public hostname before running `CLOUDHAND_TERMINAL_PUBLIC_HOST=terminal-hostname deploy/publish-https.sh your-hostname`. After verifying terminal authentication through the public hostname, add `Environment=CLOUDHAND_TERMINAL_URL=https://terminal-hostname/` under `[Service]` in a CloudHand systemd drop-in and restart the service.

For private browser previews, configure a third DNS hostname with `CLOUDHAND_PREVIEW_PUBLIC_HOST=preview-hostname` when running `publish-https.sh`. The preview has its own authentication realm and uses the workspace login. It serves terminal-published projects through the preview gateway socket. Saved single-file pages use the separately sandboxed `/pages/` route. The publisher creates the page directory and configures CloudHand to write there. After verifying the preview, add `Environment=CLOUDHAND_PREVIEW_URL=https://preview-hostname/` to the CloudHand systemd drop-in and restart the app.

Use `systemctl status cloudhand` and `journalctl -u cloudhand` on the Linode for service diagnostics. The control endpoint is available at `/api/runtime`. Terminal setup is covered in [terminal.md](terminal.md).
