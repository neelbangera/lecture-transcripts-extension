# Privacy policy

Lecture Transcripts is a browser extension that saves transcripts of Leccap
lecture recordings to a GitHub repository you choose, to your computer, or both. It is an independent
project, not affiliated with or endorsed by the University of Michigan or GitHub.

Last updated: December 24, 2026

## What the extension handles

- **Lecture page content.** On `leccap.engin.umich.edu`, it reads the transcript,
  course, term, lecture number, title, date, and page address of recordings you
  open.
- **GitHub authorization** (only if you save to GitHub). It stores the access and refresh tokens GitHub issues
  when you connect, plus the name and ID of the repository you selected.
- **Settings.** It stores where transcripts go, your course list, and capture and
  notification preferences.
- **Saved files** (only if you save to your computer). It remembers the path and
  a fingerprint of each file it saved, so it doesn't save the same text twice.
  It never reads your files.

It does not read your University of Michigan password, record activity on other
websites, or include analytics, advertising, or tracking.

## Where it goes

- If you save to GitHub, transcripts and their lecture details are sent to GitHub
  and saved in your chosen repository. **If that repository is public, anyone can
  read them.**
- If you save to your computer, they are written as Markdown files to
  `Lecture Transcripts` in your browser's download folder and appear in its
  downloads list. Nothing is sent anywhere.
- GitHub tokens are sent only to GitHub, to authorize those requests.
- Uploads waiting to be sent, tokens, and settings are kept in the browser's local
  extension storage on your device.

The developer operates no server and does not receive any of this data. It is not
sold, used for advertising or credit decisions, or shared with anyone other than
GitHub. GitHub handles data under its own
[privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

The use of information received from browser APIs adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

## Deleting your data

- **Reset connection**, in the popup's **Actions** menu, removes the stored GitHub tokens.
- Uninstalling the extension removes everything it stored in the browser.
- Files already saved to GitHub or your computer stay there until you delete them.
- You can revoke access at GitHub under **Settings > Applications**.

## Contact

Questions: [open an issue](https://github.com/neelbangera/lecture-transcripts-extension/issues).
Issues are public, so do not include private information.
