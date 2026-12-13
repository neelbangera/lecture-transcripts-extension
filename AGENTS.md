# Notes for agents and contributors

## Browser: Brave only

The owner runs this extension in **Brave**, never Google Chrome. Chrome APIs
and "Chrome" wording in the code and docs are about the Chromium extension
platform; the browser actually in use is Brave.

- Extension pages: `brave://extensions`, not `chrome://extensions`.
- Profile data (extension storage, logs):
  `~/Library/Application Support/BraveSoftware/Brave-Browser/`, not
  `~/Library/Application Support/Google/Chrome/`.
- The extension is self-contained (pure Manifest V3 browser extension; no
  Native Messaging host or local binary is required).
- When debugging, reproducing, or writing setup steps, target Brave first.
