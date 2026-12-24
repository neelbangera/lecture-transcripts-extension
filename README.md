<div align="center">

<img src="extension/icons/icon.svg" width="112" alt="Lecture Transcripts icon">

# Lecture Transcripts

**Open a lecture. Keep the transcript.**<br>
A browser extension that saves University of Michigan Leccap transcripts to your own GitHub repository, your computer, or both.

[![Download](https://img.shields.io/badge/Download-1E40AF?style=for-the-badge&logo=googlechrome&logoColor=white)](https://github.com/neelbangera/lecture-transcripts-extension/releases/latest)

[![Latest release](https://img.shields.io/github/v/release/neelbangera/lecture-transcripts-extension?label=release&color=1E40AF)](https://github.com/neelbangera/lecture-transcripts-extension/releases/latest)
![Chrome, Brave, Edge and Arc](https://img.shields.io/badge/Chrome_·_Brave_·_Edge_·_Arc-555)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)

[What you get](#what-you-get) · [Install](#install) · [Using the popup](#using-the-popup) · [Settings](#settings) · [Privacy](#privacy) · [Development](#development)

<img src="store-assets/screenshot-popup.png" alt="The extension's popup, showing lecture transcripts uploading to GitHub">

<sub>Shown with sample lectures.</sub>

</div>

Watch your lectures like you normally do. Each one you open is saved as a Markdown file, sorted by course, ready to search, annotate or hand to an AI study tool.

## What you get

```text
lecture-transcripts/
└── eecs484/
    ├── 001.md
    ├── 002.md
    ├── discussions/
    └── timestamped/
        ├── 001.md
        └── 002.md
```

Each file has the transcript, followed by its details:

```markdown
## Timestamped transcript

[00:00] Last time we drew the ER diagram.
[00:04] Today we turn it into tables.

---
course: 'EECS 484'
term: '2026-fall'
lecture: 2
date: '2026-09-02'
---
```

- **It saves by itself.** Transcripts upload as soon as a lecture loads. Prefer to choose? Turn off automatic capture.
- **It never overwrites your files.** If you've edited a transcript, your version stays and the popup tells you.
- **It survives bad Wi-Fi.** Uploads wait in a queue and retry until they go through.
- **It skips repeats.** Lectures you've already saved aren't saved twice.
- **GitHub is optional.** Save to `Downloads/Lecture Transcripts` instead, or to both.

## Install

**Add the extension**

1. Download the ZIP from the [latest release](https://github.com/neelbangera/lecture-transcripts-extension/releases/latest) and unzip it.
2. Open `chrome://extensions` (or `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder, then pin the extension.

**Choose where transcripts go**

Open the extension and pick one:

- **GitHub**: a repository you choose. Good for syncing and sharing.
- **This computer**: Markdown files in `Downloads/Lecture Transcripts`. No account needed.
- **Both**: a copy in each place.

For this computer only, click **Save to this computer** and skip to adding your courses.

**Connect GitHub**

You need a GitHub repository with at least one commit on `main`. Make it private if you don't want others reading your transcripts.

1. Open the extension and click **Install GitHub App**. Give it access to only your transcripts repository.
2. Enter the repository, such as `your-username/lecture-transcripts`, and click **Save & Connect GitHub**.
3. Click **Open GitHub approval page** and approve the code. A private repository asks twice.

**Add your courses**

Click the gear, add each course and term, then open a lecture on Leccap.

## Using the popup

Lectures that need you are listed first. The bar at the bottom shows the selected lecture and what you can do with it.

| Key | Does |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> | Move between lectures |
| <kbd>Enter</kbd> | Run the main action, such as **Retry** |
| <kbd>Delete</kbd> | Discard the local row (it asks first) |
| <kbd>⌘</kbd> <kbd>K</kbd> | Open **Actions**: refresh, clear uploaded rows, reconnect, change repository or reset |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Where transcripts go | GitHub | GitHub, this computer (`Downloads/Lecture Transcripts`), or both |
| Automatic capture | on | Saves each lecture when it loads. When off, click **Show Transcript** on Leccap to save one |
| Save timestamped transcripts | on | Adds a second copy with a time on every line |
| Desktop notifications | on | Tells you when a save finishes or fails |
| Courses | | The courses and terms to save, with an optional discussion section |

<details>
<summary><b>See the settings page</b></summary>
<br>

![The settings page, with the GitHub repository and capture options](store-assets/screenshot-settings.png)

</details>

<details>
<summary><b>How saving to this computer works</b></summary>
<br>

Files use the same layout as the repository, inside `Downloads/Lecture Transcripts` (or wherever your browser saves downloads). They show up in the browser's downloads list like any other download. If the browser asks where to save each download, it will ask for these too; turn that off in its download settings.

The extension can't read your files, so it remembers what it already saved instead. A recapture with the same text is skipped. If a lecture's text changes, the new copy is saved next to the old one, such as `001 (1).md`, so nothing you've edited is replaced.

</details>

<details>
<summary><b>How discussions are saved</b></summary>
<br>

Discussions go in their own folder. Only the first section captured for each discussion is saved. Set a preferred section, such as `012`, to skip all the others.

</details>

## Privacy

Transcripts go straight from your browser to your repository or your Downloads folder. There's no server in between, and no analytics. The extension runs only on Leccap and doesn't read your UMich password.

Read the [privacy policy](docs/PRIVACY.md), or how [permissions and tokens](docs/SECURITY.md) are handled.

## Development

Requires Node.js 22 or newer.

```sh
git clone https://github.com/neelbangera/lecture-transcripts-extension.git
cd lecture-transcripts-extension
npm ci
npm run build       # then load dist/extension as unpacked
npm run typecheck
npm test
```

See the [setup guide](docs/SETUP.md) for more, including how to use your own GitHub App.

<div align="center">
<br>
<sub>Lecture Transcripts is an independent project, not affiliated with the University of Michigan or GitHub.</sub>
</div>
