# CloudHand Report Inbox

The inbox lets the CloudHand site you pair with create new UTF-8 text reports in one folder you choose. You can also allow it to open a newly saved report in TextEdit on macOS or Notepad on Windows. Approve each report in CloudHand before it enters the delivery queue.

## Set up on your computer

1. Install Python 3.10 or newer from [python.org](https://www.python.org/downloads/) if you need it. On macOS, run the Python installer’s **Install Certificates.command** if this is a new python.org installation.
2. Unzip the inbox to a folder you intend to keep. In CloudHand, generate a one-time pairing code.
3. Open **Set Up CloudHand.command** on macOS or **Set Up CloudHand.cmd** on Windows. Enter your CloudHand site’s HTTPS address and the code, then choose and approve the destination folder. The site sees your device label and the folder’s final name. The full local path stays on your computer.
4. Keep the inbox window running to receive reports while signed in. If you choose automatic startup during setup, it will also start in your account the next time you sign in. The computer must be awake, signed in, and connected for delivery. Sleep and lid behavior follow your existing operating system settings.

On a Mac with a working thermal sensor, setup can restrict laptop tasks to times when the computer is plugged in and at normal temperature. The terminal equivalent is `--thermal-gate` when pairing. The helper defers work if either signal is unknown. The owner’s sleep settings still determine whether the computer stays awake.

## Share a text file

Open **Share a text file.command** on macOS or **Share a text file.cmd** on Windows after pairing. Choose a single UTF-8 `.txt` file of 6,000 bytes or less and confirm the filename and CloudHand site. The site receives the filename and contents. In CloudHand, you can then choose whether to attach that file to an Akamai request.

Use `python3 connector.py share --file "/full/path/to/Notes.txt"` to select a file from the terminal and review the local confirmation dialog. On Windows, use `py -3` in place of `python3`.

## Desktop actions

Desktop actions are off until you approve them during setup. The terminal equivalent is adding `--desktop-actions` when pairing. When you submit an action in CloudHand, the helper can open Calculator, open TextEdit or Notepad, or move the pointer to the center of the main screen. The helper needs a supported, active local desktop session. Pause or revoke the helper to stop it from acting, or revoke and pair again without desktop permissions to keep using report delivery.

On macOS, setup separately asks whether to allow opening Apple Notes and creating new notes. The terminal equivalent is adding `--notes-actions` when pairing. If you already paired with an older connector, download the updated connector, revoke the old pairing locally and in CloudHand, and pair again to enable this option. Confirm each Apple Notes request in CloudHand. Note titles in these requests are included in the workspace’s laptop action history.

Creating a note uses the active, unlocked Mac desktop and requires Accessibility access for the app running the connector. From the extracted folder, run `python3 connector.py request-notes-access` using the same Python installation and launcher you use for the inbox. Approve the launcher or Python executable in **System Settings → Privacy & Security → Accessibility**, then restart the connector.

CloudHand uses the signed Open Computer Use 1.1.5 app when it is installed at `~/Library/Application Support/CloudHand/Open Computer Use/1.1.5/Open Computer Use.app`. Install it separately from its official release and use macOS System Settings to approve **Accessibility** for Open Computer Use. The Notes workflow uses Accessibility without screen capture. CloudHand still uses its launcher’s Accessibility access to verify the Notes window and confirm the title. On a Mac without that Open Computer Use installation, the connector uses its built-in cursor driver.

A receipt records the action before it starts. If delivery of the receipt is interrupted, the helper does not repeat that same action.

## Local controls

Open a terminal in the extracted folder. On Windows, substitute `py -3` for `python3`.

```sh
python3 connector.py status
python3 connector.py pause
python3 connector.py resume
python3 connector.py login on
python3 connector.py login off
python3 connector.py revoke
```

**Pause** stops the inbox from requesting or acting on new reports until you resume it. **Revoke** removes the saved credential and disables start at sign-in for this connector. Revoke the device in the CloudHand site to invalidate its server credential and cancel pending deliveries. Previously saved reports stay in your chosen folder.

If the folder picker is unavailable, use the following commands. Supplying the folder to `pair` approves that folder for new reports. Add `--open-editor` only if you want to approve the optional editor launch.

```sh
python3 connector.py pair --origin "https://your-cloudhand-host.example" --code "CODE" --folder "/full/path/to/Reports"
python3 connector.py run
```

Use a local folder with ordinary file semantics, such as one on your Mac’s APFS volume or Windows NTFS volume. If a filename is taken, CloudHand reports a delivery failure and leaves the existing file intact. Optional editor launch is attempted once per saved report. The connector uses an outbound HTTPS connection, validates the site's TLS certificate, and refuses redirects.
