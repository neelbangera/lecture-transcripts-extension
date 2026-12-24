---
name: Lecture Transcripts
description: The popup, settings page and sign-in page of the Lecture Transcripts extension.
colors:
  bg: "#f7f7f8"
  raised: "#ffffff"
  selected: "#e6e6e9"
  key: "#e9e9ec"
  line: "#dedee2"
  field-line: "#8b8b92"
  fg: "#1c1c1e"
  muted: "#5e5e64"
  primary-bg: "#29292c"
  primary-fg: "#ffffff"
  success: "#1c7232"
  warning: "#855200"
  danger: "#bd2229"
  tint: "#1e40af"
  tint-fg: "#ffffff"
  bg-dark: "#1b1b1d"
  raised-dark: "#242427"
  selected-dark: "#333338"
  key-dark: "#38383d"
  line-dark: "#333337"
  field-line-dark: "#74747c"
  fg-dark: "#f4f4f5"
  muted-dark: "#a7a7ae"
  primary-bg-dark: "#ececee"
  primary-fg-dark: "#1b1b1d"
  success-dark: "#5cc873"
  warning-dark: "#f0b23e"
  danger-dark: "#ff8083"
  tint-dark: "#8fabff"
  tint-fg-dark: "#101a38"
typography:
  text-xl:
    fontFamily: "Inter, -apple-system, Segoe UI, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "28px"
    letterSpacing: "-0.01em"
  text-l:
    fontFamily: "Inter, -apple-system, Segoe UI, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: "20px"
  text-m:
    fontFamily: "Inter, -apple-system, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
  text-s:
    fontFamily: "Inter, -apple-system, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
  keycap:
    fontFamily: "Inter, -apple-system, Segoe UI, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: "20px"
  code-inline:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "18px"
  code-big:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "28px"
    letterSpacing: "0.1em"
  code-big-large:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "32px"
    fontWeight: 600
    lineHeight: "40px"
    letterSpacing: "0.12em"
rounded:
  radius-s: "6px"
  radius-m: "8px"
  radius-l: "10px"
spacing:
  "6": "6px"
  "8": "8px"
  "10": "10px"
  "12": "12px"
  "16": "16px"
  "24": "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary-bg}"
    textColor: "{colors.primary-fg}"
    rounded: "{rounded.radius-s}"
    padding: "5px 12px"
    height: "32px"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg}"
    rounded: "{rounded.radius-s}"
    padding: "5px 12px"
    height: "32px"
  button-secondary-hover:
    backgroundColor: "{colors.selected}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    rounded: "{rounded.radius-s}"
    padding: "5px 12px"
    height: "32px"
  icon-button:
    textColor: "{colors.muted}"
    rounded: "{rounded.radius-s}"
    size: "32px"
  keycap:
    backgroundColor: "{colors.key}"
    textColor: "{colors.muted}"
    typography: "{typography.keycap}"
    rounded: "5px"
    padding: "0 5px"
    height: "20px"
  input:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg}"
    rounded: "{rounded.radius-s}"
    padding: "5px 10px"
    height: "32px"
  popup:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    width: "390px"
    height: "540px"
  row:
    textColor: "{colors.fg}"
    rounded: "{rounded.radius-m}"
    padding: "0 8px"
    height: "40px"
  row-selected:
    backgroundColor: "{colors.selected}"
  action:
    textColor: "{colors.fg}"
    rounded: "{rounded.radius-s}"
    padding: "0 6px 0 8px"
    height: "30px"
  action-destructive:
    textColor: "{colors.danger}"
  menu:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.fg}"
    rounded: "{rounded.radius-l}"
    padding: "6px"
    width: "250px"
  menu-item:
    rounded: "{rounded.radius-s}"
    padding: "5px 10px"
    height: "32px"
  group:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.radius-l}"
  setting:
    padding: "11px 16px"
    height: "44px"
  switch:
    backgroundColor: "{colors.field-line}"
    rounded: "10px"
    width: "34px"
    height: "20px"
  switch-on:
    backgroundColor: "{colors.tint}"
  big-code:
    backgroundColor: "{colors.key}"
    textColor: "{colors.fg}"
    typography: "{typography.code-big}"
    rounded: "{rounded.radius-m}"
    padding: "10px 12px"
---

# Design System: Lecture Transcripts

## Overview

The popup follows Raycast's layout: a short list, one selected row, and a fixed action bar at the bottom. The bar shows the selected row's details and what you can do to it. A popup is one list, not a stack of cards that each have their own buttons.

Most of the interface is grey. Color is used for status, focus, links, text selection and switches that are on. The one accent color comes from the extension's icon. All pages follow the system's light or dark setting.

Search was left out on purpose. The owner asked for a Raycast-style popup but was not sure search was needed. Do not add a search field just because Raycast has one.

The parts are plain CSS and two small scripts in `extension/ui/`. `popup.css` and `options.css` hold the few styles that only one page needs. The build copies `extension/ui/` into `dist/extension/` unchanged.

**Key Characteristics:**
- One selected row, and one action bar that changes with it.
- Every main action has a key, and the key is shown next to it.
- Grey surfaces, thin lines, and one accent color.
- Four text sizes in Inter.
- Every status is written as a word.

## Colors

The palette is neutral grey with three status colors and one accent. The CSS variable names are the token names with `--` in front. Entries ending in `-dark` in the frontmatter are the dark values of the same variable. There is no variable called `--bg-dark`; `extension/ui/tokens.css` changes `--bg` itself with `prefers-color-scheme`.

| Variable | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f7f7f8` | `#1b1b1d` | Page and popup background |
| `--raised` | `#ffffff` | `#242427` | Action bar, menu, settings groups, fields |
| `--selected` | `#e6e6e9` | `#333338` | Selected row, and hover on buttons and menu items |
| `--key` | `#e9e9ec` | `#38383d` | Keycaps and code |
| `--line` | `#dedee2` | `#333337` | Borders and dividers |
| `--field-line` | `#8b8b92` | `#74747c` | Field borders, and switches that are off |
| `--fg` | `#1c1c1e` | `#f4f4f5` | Main text |
| `--muted` | `#5e5e64` | `#a7a7ae` | Secondary text and icons |
| `--primary-bg` | `#29292c` | `#ececee` | Primary button background |
| `--primary-fg` | `#ffffff` | `#1b1b1d` | Primary button text |
| `--success` | `#1c7232` | `#5cc873` | Finished |
| `--warning` | `#855200` | `#f0b23e` | Waiting, or needs care |
| `--danger` | `#bd2229` | `#ff8083` | Failed, or an action that loses something |
| `--tint` | `#1e40af` | `#8fabff` | Accent, from the icon |
| `--tint-fg` | `#ffffff` | `#101a38` | Text or a knob on top of the accent |

### Primary
- **Accent** (`--tint`): links, focus outlines, selected text, the text cursor, and switches that are on. It is not the primary button color. Primary buttons are dark grey in light mode and near white in dark mode.

The dark accent is a lighter version of the icon's blue so links and outlines stay readable.

### Neutral
- **Page and panel** (`--bg`, `--raised`): the panel color marks the parts that sit on the page, such as the action bar and settings groups.
- **Lines** (`--line`, `--field-line`): use the light line between parts. Use the stronger line around anything you can type in, so the field is easy to see.

### Named Rules
**The Accent Rule.** The icon's blue is the only accent. Everything else is grey or a status color.

**The Status Color Rule.** Success, warning and danger colors only repeat what a word already says. Color is never the only sign of a state.

**The Contrast Rule.** Text colors, including a new `--tint`, need at least 4.5:1 contrast on `--bg`, `--raised` and `--selected`. `extension-tests/design-rules.test.ts` checks the main pairs in both modes.

## Typography

**Main font:** Inter, shipped in `extension/ui/fonts/` (then `-apple-system`, `Segoe UI`, `sans-serif`)
**Code font:** the system's monospace font (`ui-monospace`, then SF Mono, Menlo, Consolas)

There are four text sizes. Weight does the rest: 400 for normal text, 500 for labels and names, 600 for headings. Use `.numeric` (`tabular-nums`) only for counts and countdowns. Never set it on normal text, because it also widens hyphens.

### Hierarchy
- **Page title** (`--text-xl`, 600, 20px, line height 28px, letter spacing -0.01em): the title of a settings or sign-in page.
- **Popup title** (`--text-l`, 600, 15px, line height 20px): "Lecture Transcripts" in the popup header. Section headings on settings and sign-in pages use the same size.
- **Body** (`--text-m`, 400, 13px, line height 20px): normal text, buttons and fields. Row names and field labels use weight 500. Headings inside a popup or a group use weight 600.
- **Small** (`--text-s`, 400, 12px, line height 18px): secondary text, list headings, row states, notices, and the action bar. List headings and actions use weight 500.

Keycaps are 11px. Codes to copy are 20px, or 32px on a sign-in page. These belong to those two parts only. They are not extra text sizes.

Section descriptions are at most 64 characters wide (`64ch`). Descriptions inside a settings row are at most `56ch`.

### Named Rules
**The Four Sizes Rule.** Use `--text-s`, `--text-m`, `--text-l` or `--text-xl`. If something needs to stand out, change its weight or color first.

**The Code Font Rule.** Use the code font only for text marked up as code: codes to copy, file names, branch names and ids inside a sentence. Paths in a list row stay in Inter.

## Layout

**Popup.** The frame is 390px wide and 540px tall. It never changes size, so it does not jump while data loads. The header and action bar stay in place, and only the middle scrolls.

- Header: the icon at 24px, the name, a one-line connection status, and a settings button. Padding is 12px, with 16px on the left.
- Body: groups of rows. Each group has a small heading and a count. Put the group that needs the person first.
- Action bar: the selected row's details on top, buttons below. The button strip is at least 44px tall.

Text starts 16px from the edge. Rows have 8px of space outside and 8px inside, so their text lines up with the headings while the selected fill extends past it.

**Full pages.** Settings and sign-in pages are one centered column. Settings pages are at most 680px wide and sign-in pages 460px. Padding is 48px on top, 24px at the sides and 80px at the bottom. Sections are 36px apart.

**Spacing.** There are no spacing variables. The most common gaps are 6, 8, 10, 12 and 16px, plus 24px between a setting's text and its switch.

**Page order.** Link `tokens.css` and `base.css` first, then the parts the page uses, then `popup.css` or `options.css`. Component rules are inside `@layer ui`. Normal CSS outside a layer wins over them, so a page stylesheet can change a part without stronger selectors or `!important`. The few `!important` rules, for hidden elements and reduced motion, still win.

## Elevation & Depth

Surfaces are flat. The background color and a 1px line separate one part from another. Only the Actions menu has a shadow, because it opens on top of the list.

The one exception is the switch knob, which has a 1px shadow so it reads as a knob.

### Shadow Vocabulary
- **Menu, light** (`box-shadow: 0 8px 24px rgb(0 0 0 / 0.16), 0 1px 3px rgb(0 0 0 / 0.1)`): the Actions menu in light mode.
- **Menu, dark** (`box-shadow: 0 10px 30px rgb(0 0 0 / 0.5), 0 1px 3px rgb(0 0 0 / 0.4)`): the Actions menu in dark mode.

### Named Rules
**The One Shadow Rule.** Use `--shadow` for something that opens over other content. Rows, groups, fields, buttons and the action bar have none.

## Shapes

Corners come in three sizes. Small controls use the small one, and larger boxes use larger ones.

- **Small** (`--radius-s`, 6px): buttons, fields and menu items.
- **Medium** (`--radius-m`, 8px): list rows, code boxes and error lists.
- **Large** (`--radius-l`, 10px): settings groups and the menu.

Borders are 1px. Icons in the interface are simple line drawings on a 16px grid, with 1.4px lines, rounded ends and the current text color.

## Components

### Icon

The logo is a play button drawn as seven lines of text: a lecture, written out. White lines with rounded ends sit on a tile in the accent blue (`#1e40af`) with rounded corners. `extension/icons/icon.svg` is the source and is used in the page headers.

- The 16, 32 and 48px PNGs are drawn separately so every line lands on whole pixels. At 16px each line is 1px tall with a 1px gap. Do not make them by shrinking the 128px file.
- `icon128.png` keeps the Chrome Web Store's 16px clear margin, so the tile is 96px.
- Keep all seven lines at every size. With fewer lines it reads as a list, not a play button.
- The shape sits a little right of center, because a triangle looks off-center when its box is centered.

### Rows
A row is one line: status mark, name, secondary text, then the state in words on the right. It is at least 40px tall with an 8px radius. Long text is cut with an ellipsis. The full details go in the action bar.

- **Selected:** filled with `--selected`. Exactly one row is selected across all lists in the popup. The first row is selected when the popup opens.
- **Hover:** a 45% mix of the selected color.
- **Focus:** a 2px accent outline, drawn inside the row.
- **States:** a failed state uses the danger color, and a waiting state uses the warning color, both at weight 500. Other states are muted.

Each row keeps its own details and buttons in the HTML. Put details in an element marked `data-detail` and buttons in `.row-more`. `rows.js` hides them in the row and shows them in the action bar. Give each row a `data-row-id` so its selection survives when the list is redrawn. Without the script, details and buttons show under the row and still work.

### Action Bar
The bar is always at the bottom of the popup and uses the panel color. The top part shows the selected row's details: a bold first line, then muted text. The bottom part shows at most two buttons from the row, then the Actions button.

- The first button that is not destructive goes first, with the Enter key.
- The first destructive button goes second, in the danger color, with the Delete key.
- Any other buttons from the row go at the top of the Actions menu.

The bar's buttons are copies. Clicking one clicks the original button in the row, so the click code in `popup.ts` keeps working. Mark a button that loses something with `.danger`, or the script will treat it as a normal action.

### Actions Menu
The menu opens above the action bar at the right. It is 250px wide, at most 400px tall, and uses the panel color, a 1px line, a 10px radius and the menu shadow. Items are at least 32px tall and grouped with thin lines. Empty groups are hidden.

Put actions for the whole extension here, such as Refresh or Reset connection. Destructive items use the danger color. Small muted text, such as the version, can go at the end. Hover fills an item with the selected color. Keyboard focus adds a 2px accent outline inside it.

### Keyboard
| Key | What it does |
| --- | --- |
| Up, Down | Moves the selection. It stops at the first and last row |
| Home, End | Selects the first or last row |
| Enter | Runs the first action that is not destructive |
| Backspace or Delete | Runs the destructive action |
| Cmd+K, or Ctrl+K | Opens or closes the Actions menu |
| Up, Down in the menu | Moves between items and wraps around |
| Escape | Closes the menu |

Row keys do nothing while the person is typing in a field or using another button or link. Holding a key down does not repeat an action. If focus is on a button in the action bar, Enter presses that button, and the arrows still move the selection.

`rows.js` does not ask before it runs a destructive action. If an action cannot be undone, `popup.ts` must ask first, as it does before it discards a row.

### Keycaps
A keycap shows the key for the action beside it. It is 20px tall, at least 20px wide, with a 5px radius, `--key` fill and muted 11px text. On a Mac it shows the symbols for Return, Delete and Cmd+K. Elsewhere it shows Enter, Del and Ctrl K. Hide keycaps from screen readers when the button already has a text label.

### Status Marks
There are four marks. Each is 16px and has its own shape, so they can be told apart without color. Always put a word beside a mark, and hide the mark from screen readers.

| Mark | Shape | Color | Example words |
| --- | --- | --- | --- |
| Success | Filled circle with a check | `--success` | Saved, Uploaded |
| Waiting | Outlined circle, half filled | `--warning` | Waiting, Temporary error |
| Error | Filled circle with an exclamation mark | `--danger` | Failed, Conflict |
| Info | Empty circle | `--muted` | Sending, Uploading |

### Buttons
Buttons are at least 32px tall with a 6px radius and 5px by 12px padding. Small buttons are 28px tall. Text is 13px at weight 500.

- **Primary:** dark in light mode, light in dark mode. Use one per view.
- **Secondary:** panel color with a 1px line. Hover uses the selected color.
- **Danger:** danger-colored text and border with no fill. Hover adds a 10% danger fill.
- **Icon button:** a 32px square with a muted icon. It needs an `aria-label`.
- **Text button:** small muted text. It is underlined on hover. Use it for minor actions such as Clear all.
- **States:** focus is a 2px accent outline with a 2px gap. Pressing moves the button down 1px. Disabled is 50% opacity. The background changes over 0.12s.

### Settings Groups and Switches
A group is one bordered box on the panel color with a 10px radius. Its rows are split by thin lines. Each row is at least 44px tall, with the label and a short description on the left and the switch on the right. The whole row is the click target.

A switch is 34px by 20px. Off is grey and on uses the accent. The knob slides 14px in 0.18s. A locked row has a muted label, a disabled switch, and text that says why it cannot change.

### Fields
The label goes above the field at weight 500. Help or an error goes below in small text. Fields are at least 32px tall, with the panel color, a 1px `--field-line` border and a 6px radius.

- **Focus:** the border and outline use the accent.
- **Error:** the border and outline use the danger color, set with `aria-invalid="true"`. The message says how to fix it. Link it with `aria-describedby`.
- **Disabled:** 50% opacity.
- **Select:** the same box, with a small muted arrow on the right.

### Notices
A notice is one line of small text that says what happened and what to do next. It is muted by default. Success, warning and error notices use their status color at weight 500. An empty notice takes no space. Put it in an `aria-live` element so screen readers read it.

For several problems at once, use an error list: a danger-colored border, an 8px radius and one bullet per problem.

### Codes
A code to copy is large, centered, letter-spaced text in the code font on `--key`, with an 8px radius. It is 20px in a popup and 32px on a sign-in page. Put a Copy code button next to it or under it. Inline code is 12px with a 4px radius and the same fill.

### Motion
Only button backgrounds and switches animate, and they take 0.18s or less. Moving the selection and opening the menu are instant. All transitions and animations are off when the system asks for reduced motion.

## Do's and Don'ts

### Do:
- **Do** keep both accent values in step with the icon if the icon ever changes.
- **Do** write every state as a word next to its mark.
- **Do** keep the popup at 390px by 540px and let only the middle scroll.
- **Do** put row actions in the action bar and show the key beside each one.
- **Do** mark every action that loses something with `.danger`, so Enter never runs it.
- **Do** put page-specific CSS in `popup.css` or `options.css`, outside `@layer ui`.
- **Do** check empty, busy, failed, locked and very long text in light and dark.

### Don't:
- **Don't** add search to the popup by default. It was left out on purpose.
- **Don't** put visible buttons on every row, or wrap each row in its own card.
- **Don't** use the accent as decoration or as the primary button color.
- **Don't** use color or a mark alone to show a state.
- **Don't** add shadows to rows, groups, fields, buttons or the action bar.
- **Don't** add a fifth text size for normal text.
- **Don't** load fonts, styles or scripts from the web. The extension must ship its own files.
