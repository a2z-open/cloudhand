# Publish a project from the cloud terminal

Build your project in the [cloud terminal](https://terminal.66-175-217-106.sslip.io/), then publish the directory that contains its built `index.html`.

```sh
cloudhand-publish ./dist
```

For a plain HTML project, use its site directory in place of `./dist`. Open the [project preview](https://preview.66-175-217-106.sslip.io/) with the same owner login as the CloudHand app. The preview's separate address isolates project pages from the app and terminal. The command explicitly copies static files to the owner-only preview. Each successful publish replaces the preview with a complete new copy.

Publish the build output you intend to preview. Dot files and dot directories are skipped. Symbolic links and special files in the build are rejected. The maximum is 2,000 entries, 100 MiB per build, and 25 MiB per file. Compiled frontend assets and plain static websites work. Server processes, persistent databases, and framework API routes require their own hosting.

To switch to the previous successful publish, run:

```sh
cloudhand-publish --rollback
```

The terminal home contains a sample project directory named `cloudhand-preview-demo.VhU4drB6`. Its published copy is available at the preview URL.

## Install on the existing VM

As the VM administrator, install the publishing command and private preview service:

```sh
bash deploy/preview-install.sh
```

Enable the preview's own DNS hostname and HTTPS route with `CLOUDHAND_PREVIEW_PUBLIC_HOST` when running `deploy/publish-https.sh`. The authenticated gateway reaches the preview service over `/run/cloudhand-preview/http.sock`. The preview service uses a separate unprivileged user and can only serve regular files selected from the active release.
