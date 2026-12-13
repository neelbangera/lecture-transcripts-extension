# Security

This document describes the extension's permissions, credential storage, and
write-once publishing guarantees.

## Extension permissions and host allowlist

`extension/manifest.json` requests only:

| Permission | Why it exists |
| --- | --- |
| `alarms` | One-minute `lecture-transcripts-drain` alarm to retry queued/offline uploads and resume in-flight GitHub authorizations after service-worker suspension. |
| `notifications` | Best-effort desktop notifications for terminal upload outcomes (`uploaded`, `unchanged`, conflicts, rejections). Notifications carry only the `lectureKey` and status label, never transcript text or tokens. |
| `storage` | Persists repository configuration, GitHub user access/refresh tokens, the durable upload queue, course allowlist, and settings in `chrome.storage.local`. |
| `unlimitedStorage` | Allows the durable upload queue (capped at 500 jobs / 100 MiB) to retain captures offline without hitting the 10 MiB default quota. |

Host permissions are limited to:

- `https://leccap.engin.umich.edu/*` (the only content-script match and capture source)
- `https://github.com/*` (GitHub App Device Flow authorization and token refresh)
- `https://api.github.com/*` (GitHub repository verification and Contents API publishing)

The extension has no `tabs`, `cookies`, `webRequest`, `nativeMessaging`, or
`<all_urls>` permission, and no third-party backend server.

## GitHub authorization and credential scope

- Authorization uses the **GitHub App Device Flow** (public client, no client
  secret or App private key).
- The GitHub App requests only **Contents: Read and write** and is installed on
  only the user's chosen transcripts repository.
- Publishing tokens are requested with `repository_id` so GitHub scopes the
  token to that single repository. For private repositories, a temporary
  in-memory discovery token looks up the numeric repository ID and is never
  written to storage.
- Credentials live in `chrome.storage.local`, isolated from web pages and other
  extensions. Content scripts on Leccap never access GitHub credentials.
- Note on local disk storage: `chrome.storage.local` is stored in the browser's
  profile directory rather than the OS Keychain. Limiting the GitHub App
  installation to a single transcripts repository minimizes blast radius.
- Access tokens are refreshed automatically when 5 minutes or less remain; a
  401 forces at most one refresh before surfacing `reauthorization_required`.

## Source-URL sanitization

Source URLs are canonicalized before queuing and re-checked before publishing:

- Only `https://leccap.engin.umich.edu` URLs with default port and no userinfo
  are accepted; queries and fragments are stripped.
- Path segments containing `token`, `session`, `auth`, or `sid` cause
  `source_url` to be omitted from the published Markdown metadata block.

## Write-once conflict handling

Publishing is preflight `GET` followed by create-only `PUT` (never sending a
file `sha` and never updating or deleting remote files):

1. `GET /repos/{owner}/{repo}/contents/{path}?ref=main`.
2. If missing (`404`), issue a create-only `PUT` without `sha`.
3. If an existing file has an identical `transcript_sha256` metadata value, mark
   the job `unchanged`.
4. If an existing file has a different hash, is malformed, or is a
   directory/symlink/submodule, mark `permanent_conflict` and leave the remote
   file untouched.

## Revoking or rotating access

Click **Reset connection** in the popup to remove stored tokens from
`chrome.storage.local`, and revoke the Lecture Transcripts app authorization at
GitHub **Settings → Applications → Authorized GitHub Apps** if needed.
