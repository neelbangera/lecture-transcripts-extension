# Lecture Transcripts

A pure Chromium browser extension (Brave, Chrome, Edge, Arc, Vivaldi) that saves
transcripts from the University of Michigan's Leccap recordings directly to a
GitHub repository as Markdown, organized by course.

No native helper app, terminal installer, or developer tools are required — just
load the extension in your browser and connect GitHub.

It saves plain and timestamped transcripts, retries temporary upload failures
automatically, and skips recordings you've already saved. Existing files are
never overwritten.

## Requirements

- Any Chromium desktop browser (Brave, Chrome, Edge, Arc, Vivaldi) on macOS,
  Windows, or Linux.
- Access to your course recordings on Leccap.
- A GitHub account and a destination repository with at least one commit on
  `main`.

*(Nothing to install on your OS — no Go, Xcode, Python, or Node.js required for
users. Node.js 22+ is only needed if you are building from source.)*

## Install

### From a prebuilt release (no tools required)

1. Download and unzip `lecture-transcripts-extension-v<VERSION>.zip` from
   [GitHub Releases](https://github.com/neelbangera/lecture-transcripts-extension/releases).
2. Open `brave://extensions` (or `chrome://extensions`) and turn on
   **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Pin **Lecture Transcripts** to your toolbar.

### Connect GitHub (inside the extension)

1. Click the **Lecture Transcripts** toolbar icon.
2. Click **Install GitHub App** and grant access only to your destination
   repository.
3. Enter your repository (for example `your-username/lecture-transcripts` or its
   GitHub URL) and click **Save & Connect GitHub**.
4. Click **Open GitHub approval page** and approve the one-time code on GitHub.
   *(Private repositories ask you to approve once to look up the repository ID,
   and once more to grant repository-scoped publishing access.)*

## Usage

Open **Settings** (gear icon in the popup) to add your courses and terms, turn
off desktop notifications, toggle **Save timestamped transcripts**, or disable
**Automatic capture**.

Open any supported Leccap lecture or discussion recording while signed in:

- With **Automatic capture** on (default), transcripts capture and upload
  automatically as soon as the lecture loads.
- With **Automatic capture** off, click Leccap's **Show Transcript** button to
  save a recording.

Saved files are organized by course, for example `eecs484/001.md` and
`eecs484/timestamped/001.md`. Discussions go in a `discussions` folder; only the
first captured section of each discussion is saved.

If an upload fails while offline, it stays in the extension's durable queue and
retries automatically. If an existing remote file differs from a new capture,
the popup reports a conflict without overwriting your file.

## Building from source (contributors)

Requires Node.js 22+:

```sh
git clone https://github.com/neelbangera/lecture-transcripts-extension.git
cd lecture-transcripts-extension
npm ci
npm run build
```

Then load `dist/extension` via **Load unpacked** in `brave://extensions` (or
`chrome://extensions`).

Run typecheck and tests:

```sh
npm run typecheck
npm test
```

For more details, see [docs/SETUP.md](docs/SETUP.md) and
[docs/SECURITY.md](docs/SECURITY.md).
