# Chrome Web Store publishing

The first version is uploaded by hand because the store API cannot create items.
After the one-time setup below, every version tag is submitted automatically by
`.github/workflows/release.yml`. Users on Brave, Chrome, and other Chromium
browsers install from the same listing and are updated by the browser.

## 1. First upload

1. Turn on 2-Step Verification for the Google account that owns the developer
   account.
2. Commit and push `docs/PRIVACY.md`; its public URL is needed below.
3. Build the zip:

   ```sh
   npm ci && npm run build
   mkdir -p dist/release
   (cd dist/extension && zip -qrX ../release/webstore.zip . -x '*.DS_Store')
   ```

4. In the [Developer Dashboard](https://chrome.google.com/webstore/devconsole),
   choose **Add new item** and upload `dist/release/webstore.zip`.
5. Fill in the tabs with the copy below, then choose **Submit for Review**.

Google says most reviews finish within a few days but can take a few weeks.

### Store listing

- **Category:** Education (or the closest option offered)
- **Language:** English
- **Homepage URL:** `https://github.com/neelbangera/lecture-transcripts-extension`
- **Support URL:** `https://github.com/neelbangera/lecture-transcripts-extension/issues`
- **Images:** `store-assets/` (the screenshots use sample data)

Description:

> Save transcripts from University of Michigan Leccap recordings as Markdown, to
> your own GitHub repository, your computer, or both.
>
> Open a lecture recording while signed in to Leccap. The extension captures its
> transcript and saves it where you chose, organized by course.
>
> - Saves plain and timestamped versions
> - Retries by itself after a connection problem
> - Skips recordings you already saved and never overwrites existing files
> - Only captures the courses you list in Settings
>
> You need access to your course's Leccap recordings. To save to GitHub, you
> also need a GitHub account and a repository with at least one commit on the
> main branch. Follow your course's
> rules on sharing recordings and transcripts; a private repository keeps them
> visible only to you and people you invite.
>
> This is an independent project, not affiliated with or endorsed by the
> University of Michigan or GitHub.

### Privacy

**Single purpose:** Save transcripts of Leccap lecture recordings the user opens
to a GitHub repository the user selects, to the user's Downloads folder, or to both.

| Field | Justification |
| --- | --- |
| `alarms` | Retries queued uploads and resumes an in-progress GitHub sign-in after the service worker is suspended. |
| `downloads` | Saves transcripts as Markdown files in the user's Downloads folder when they choose to save to their computer. Files are only written, never read, and only under `Lecture Transcripts/`. |
| `notifications` | Tells the user when an upload finishes or fails. Can be turned off in Settings. |
| `storage` | Stores settings, the selected repository, GitHub tokens, and the pending upload queue locally. |
| `unlimitedStorage` | Keeps transcripts queued while offline; the queue can hold up to 100 MiB, above the default quota. |
| Host permissions | `leccap.engin.umich.edu`: read the transcript and lecture details of the open recording. `github.com`: sign in with GitHub's device flow and refresh tokens. `api.github.com`: check the selected repository and create the transcript files. |

- **Remote code:** No.
- **Data usage:** declare **Authentication information** (GitHub tokens) and
  **Website content** (transcripts and lecture details). Read each remaining
  category in the form before leaving it unchecked.
- **Privacy policy URL:**
  `https://github.com/neelbangera/lecture-transcripts-extension/blob/main/docs/PRIVACY.md`

### Distribution

**Unlisted** lets anyone with the link install it but keeps it out of search;
**Public** also lists it. Both get the same review. Changing visibility later
requires one manual publish before automatic publishing works again.

### Test instructions

> Transcript capture runs only on https://leccap.engin.umich.edu, which requires
> a University of Michigan login, so capture cannot be exercised without one.
> Without a login you can review the popup, Settings, and GitHub connection.
> Choosing "This computer" in the popup needs no account at all.
> 1. Create a GitHub repository with a README on the main branch.
> 2. Open the popup, choose Install GitHub App, and select that repository.
> 3. Enter OWNER/REPO, choose Save & Connect GitHub, and approve the code.
> The popup then shows the repository as connected.

## 2. Automatic updates (once)

1. In [Google Cloud](https://console.cloud.google.com/), create a project and
   enable the **Chrome Web Store API**.
2. Under **IAM & Admin > Service Accounts**, create an account. It needs no roles.
   Under **Keys**, add a JSON key and download it.
3. In the Developer Dashboard's **Account** section, add the service account's
   email address. Only one can be linked per publisher.
4. Store the settings in GitHub, then delete the downloaded key file:

   ```sh
   gh secret set CWS_SERVICE_ACCOUNT_JSON < ~/Downloads/KEY_FILE.json
   gh variable set CWS_PUBLISHER_ID --body "PUBLISHER_ID"
   gh variable set CWS_EXTENSION_ID --body "EXTENSION_ID"
   ```

   The publisher ID is under **Publisher > Settings**. The extension ID is the
   32-letter ID on the item's **Package** tab.

The key can publish updates to the extension. Keep it only in the GitHub secret,
and delete it in Google Cloud if it is ever exposed.

## 3. Ship an update

With a clean working tree on `main`:

```sh
npm version patch
git push --follow-tags
```

`npm version` bumps `package.json`, commits, and tags. The tag runs the tests,
creates the GitHub Release, uploads the same zip to the store, and submits it for
review. It goes live when Google approves it. Until `CWS_EXTENSION_ID` is set, the
store job is skipped.

If the store job fails, its log shows Google's error. The usual causes are a
version number already uploaded, a previous version still in review, or a new
permission whose justification has not been filled in on the Privacy tab.
