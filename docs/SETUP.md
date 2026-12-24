# Setup

Lecture Transcripts is a pure Chromium Manifest V3 browser extension. End users
do not need to install a native binary, Node.js, Go, Xcode, or Python.

## Prerequisites

- **Users:** Brave, Chrome, Edge, Arc, or Vivaldi on macOS, Windows, or Linux,
  plus a GitHub repository with at least one commit on `main`.
- **Contributors building from source:** Node.js 22+ and npm.

## Build from source

```sh
npm ci
npm run typecheck
npm test
npm run build
```

`npm run build` writes the loadable unpacked extension to `dist/extension/`.

## Load the extension

1. Open `brave://extensions` (or `chrome://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist/extension/` (or the unzipped release
   folder).
4. Pin **Lecture Transcripts** to the toolbar.

## Connect GitHub

1. Create or choose a GitHub repository with at least one commit on `main` (for
   example, initialize it with a README).
2. Open the **Lecture Transcripts** popup.
3. Click **Install GitHub App** and install the **Lecture Transcripts** GitHub
   App on **only** that repository.
4. Enter `OWNER/REPO` (or the repository URL) and click **Save & Connect
   GitHub**.
5. Click **Open GitHub approval page** on the authorization tab and approve the
   code on GitHub.
   - For public repositories, this is a single approval step.
   - For private repositories, a first approval looks up the numeric repository
     ID (discarding that temporary token immediately), followed by a second
     approval that grants a repository-scoped publishing token.

### Optional: using your own GitHub App

By default, the extension uses the built-in public GitHub App client ID. If you
prefer to run your own GitHub App:

1. Create a GitHub App with **Device Flow** enabled and **Repository
   permissions → Contents: Read and write** (no client secret or private key
   needed).
2. Install it on your destination repository.
3. In the extension **Settings**, expand **Advanced: custom GitHub App Client
   ID**, paste your App's Client ID, and click **Save repository**.

## Extension settings

Click the gear icon in the popup to open **Settings**:

- **GitHub destination**: repository (`OWNER/REPO`), **Save timestamped
  transcripts** toggle, and optional custom GitHub App Client ID.
- **Automatic capture** (default on): opens and captures recognized lecture
  pages on load and on in-page URL change. When off, click **Show Transcript**
  to capture manually.
- **Desktop notifications** (default on): shows notifications when uploads
  finish or fail.
- **Course allowlist**: add any UMich course and term (`YYYY-winter`,
  `YYYY-spring`, `YYYY-summer`, `YYYY-fall`) plus an optional 3-digit preferred
  discussion section (for example `012`).

## Changing repositories or resetting

- **Reset connection** (popup → **Actions**, or <kbd>⌘K</kbd>): clears the stored GitHub token while
  keeping queued transcripts.
- **Change repository** (popup → **Actions**): requires **Automatic capture** to be
  turned off first, then clears the local upload queue, pending captures, saved
  GitHub token, and repository configuration so captures from one repository
  can never be uploaded to another. Remote files on GitHub are never deleted.
