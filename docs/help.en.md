# Launcher User Guide

This is the **usage** guide: what a button does, why a change didn't take effect, why a status looks the way it does.
Install / upgrade / uninstall live in [docs/install.md](https://github.com/BeCrafter/Launcher/blob/main/docs/install.md); project overview in [README](https://github.com/BeCrafter/Launcher/blob/main/README.md).

> Also available in-app: the **Help** button at the bottom-left opens this page.

## Contents

- [1. What each page manages](#1-what-each-page-manages)
- [2. Three most common tasks (step by step)](#2-three-most-common-tasks-step-by-step)
- [3. Agents (launchd)](#3-agents-launchd)
- [4. Scheduled tasks (crontab)](#4-scheduled-tasks-crontab)
- [5. Port services](#5-port-services)
- [6. Notebook](#6-notebook)
- [7. Editor guide](#7-editor-guide)
- [8. AI assistant](#8-ai-assistant)
- [9. Settings reference](#9-settings-reference)
- [10. Permissions and security](#10-permissions-and-security)
- [11. FAQ](#11-faq)
- [12. Where your data lives](#12-where-your-data-lives)
- [13. Glossary](#13-glossary)
- [14. Still stuck?](#14-still-stuck)

---

## 1. What each page manages

| Page | What it manages | What that is in the system |
|---|---|---|
| **Agents** | Long-running / background tasks: services and daemons that start at login | `launchd` (plist files + `launchctl`) |
| **Scheduled tasks** | Jobs that run on a timetable (the 3am backup kind) | `crontab` (per-user) / `/etc/crontab` (system-wide) |
| **Port services** | Who is listening on which port right now: what's holding 3000, can it be stopped | `lsof -iTCP -sTCP:LISTEN` |
| **Notebook** | Markdown notes about the three above, **linked to specific services** | plain `.md` files (your own folder) |
| **AI assistant** | Ask about the three above in plain language, or have it make changes (with authorization) | The app's own tool layer (no mock data) |

**Settings** at the bottom-left holds the app's own preferences (theme, language, timeouts, permissions); the last tab, "About", shows the version and the update check.

---

## 2. Three most common tasks (step by step)

### 2.1 Make a script start at login

1. Open **Agents** → toolbar **New Task** → pick a scope
   - **User** (`~/Library/LaunchAgents`): applies to you only, **no admin authorization needed** ← use this day to day
   - **Global** (`/Library/LaunchAgents`) / **Daemon** (`/Library/LaunchDaemons`): applies to all users; saving requires authorization
2. In the drawer's **Edit** tab, fill in:
   - **Label**: the unique identifier, conventionally reverse-DNS (e.g. `com.me.backup`); **don't change it later** (it *is* the identity)
   - **Program**: the **absolute path** of the executable to run (`/usr/local/bin/myscript.sh`); remember `chmod +x` on scripts
   - **Arguments**: one per line (**never** as a single string)
   - **Environment variables**: if your script also invokes external commands like `node` / `go` / `python3`, you **must** set `PATH` explicitly in the environment variables — launchd **does not read** `~/.zshrc` and other shell configs; the default PATH is only `/usr/bin:/bin:/usr/sbin:/sbin`, so the task fails silently with "command not found" (works in the terminal but not after loading — this is usually why)
3. Expand the **Lifetime** card → turn on **Load at login** (= writes a `RunAtLoad` or `KeepAlive` policy)
4. Save → back in the list, hit **Start** on the card

> Want it "always alive, restarted if it dies"? Pick a KeepAlive policy. Only want "run once at login"? Leave it at RunAtLoad.

### 2.2 Run a command on a schedule

1. Open **Scheduled tasks** → toolbar **New Task**
2. Pick a preset (daily / hourly / weekly…) or type the five-field expression; the field below translates it into plain language and shows the **next run time**
3. Use **absolute paths** in the command (`cron`'s `PATH` is minimal — `node foo.js` often can't find node)
4. For logs, turn on **Record log** — the app funnels output into a fixed directory (see [§12](#12-where-your-data-lives))
5. **System-wide** tasks (writing `/etc/crontab`) require authorization when saving; if that file doesn't exist the system scope is unavailable (macOS protects it — the app won't create it for you)

### 2.3 Find and kill whatever is holding a port

1. Open **Port services** (auto-refreshes every 3 seconds while you're on the page)
2. Type the port number into the toolbar search, or find the grouped card
3. On the right of a card: **↗** opens `http://host:port` in your browser; **Copy** copies the full URL; **Restart** kills then relaunches with the recorded command line; **Stop** ends the process
4. Killing someone **else's** process (root, another user) pops the system authorization dialog first — see [§10](#10-permissions-and-security)

---

## 3. Agents (launchd)

### What the statuses mean

| Card status | Meaning |
|---|---|
| **Running** | Loaded + a process is alive (PID, uptime, CPU / memory shown alongside) |
| **Waiting** | Loaded but no process right now: waiting for a trigger (login, interval, watchdog) |
| **Stopped** | Not loaded (or loaded but disabled) |
| **Unsaved draft** | Created but not yet written to disk — every action button is disabled while this is true |

There's also a read-only orange badge, **Disabled**: that's `launchctl`'s "don't load by default" flag (persists across reboots) — a different thing from "is it loaded right now".

### What the four actions actually do

The UI only exposes **intent**; the `enable → bootstrap → kickstart` ordering is handled internally, so you never see a button greyed out "because of the order":

| Button | What actually happens |
|---|---|
| **Start** | Ensure enabled → load (bootstrap) → run once immediately if needed |
| **Stop** | Remove from launchd (bootout) — **this run only**, doesn't change "start at login" |
| **Restart** | If running, `kickstart -k`; if not loaded, the start sequence |
| **Load at login** | Changes the **flag** (enable / disable); does **not** touch the current running state |

Two things that are easy to misread:

- **Stop ≠ unload/delete**: the card is still there, the plist is still there, it's just not running under launchd. To delete the file, use **Delete** at the bottom of the drawer.
- **"Load at login" is across reboots**: turning it off won't stop a process that's running now; turning it on won't start one either — that's what **Start** is for.
- Starting a task that's **disabled** makes the app ask "enable auto-load too?" — because launchd's `disable` **blocks** loading. That's a system rule, not an app limitation.

### Why some files can only be edited as XML

The form covers the most common keys (19 of them). For the two cases below, the save button is disabled with a per-key explanation — switch to the **XML** tab instead:

- **The form owns this key but can't express the current form**: e.g. both `Program` and `ProgramArguments` present, a `KeepAlive` sub-key the form doesn't know, an environment variable that isn't a string
- **The structure can't be patched incrementally**: the file as a whole isn't in a form that can be patched node by node (the app will tell you explicitly)

Other keys the form **doesn't know** (e.g. `MachServices`, `Umask`) do **not** lock the form: they're **preserved verbatim** on save, and a "preserved as-is on save" notice appears at the top of the page.

> Saving a plist is a **node-level patch**: only what you touched is rewritten, comments and layout are left alone where possible.

### Other notes

- **PATH must be set explicitly**: launchd **does not load** `~/.zshrc` / `~/.zprofile` and other shell configs; the default PATH is only `/usr/bin:/bin:/usr/sbin:/sbin`. Use absolute paths for the program; if the script internally invokes external commands like `node` / `go`, you **must** write your login shell's PATH into the plist's environment variables (`EnvironmentVariables.PATH` — see it with `echo $PATH`). This is mandatory, not an optional optimization — without it the task fails silently with `command not found`
- **Homebrew services**: entries managed by `brew services` carry a Homebrew badge, and start/stop go through brew's own routing (otherwise the two sides fight)
- **"Loaded but the plist is gone"**: still registered in launchd but the file is missing (usually deleted by hand). An orange banner appears on the card — hit **Remove** to clear it out of launchd
- **XML tab**: edit the raw source directly; a syntax check runs before saving (equivalent to `plutil -lint`)
- **Log tab**: two switchable sources — **Log files** (tails the files pointed at by `StandardOutPath` / `StandardErrorPath`) and **System log** (`log show`, filterable by level)
- **Log rotation**: for user-scope Agent stdout/stderr under `~/Library/Logs/<Label>/`, the app rotates by size while running (copytruncate, keeping `.1…N`); adjust the threshold and history count in Settings › Launchd engine. system/daemon logs are not rotated automatically (they may be owned by root), and other apps' log directories are left alone.
- **External changes sync automatically**: add or remove a plist in Finder or another tool and the list refreshes (FSEvents watching can be turned off in Settings)

---

## 4. Scheduled tasks (crontab)

- **Expression**: five fields (minute hour day month weekday). The field below gives a plain-language description and the **next run time** in real time; when both `dom` (day) and `dow` (weekday) are restricted, cron's OR rule applies
- **Built-in presets**: daily / hourly / weekly / monthly / at boot and other common combinations, one click to fill in
- **Disabling a task**: not deleting the line, but adding a marker at its start (the app recognises it) — re-enable any time
- **Logs**: after turning on "Record log", the app rewrites that line to redirect output into a fixed directory, **split by hour** (so expired files actually get cleaned up). The log drawer has the segment list on the left and the body on the right; delete segments individually or clean up expired ones in one go

### I configured a log path, so why are there never any logs?

The most common cause is an **unescaped `%`** in the command: `crontab` treats `%` as a newline and **truncates the command there** (everything after it becomes the command's stdin), so the task fails silently and the log file is never created.
Typical victims: `date +%Y-%m-%d`, `strftime('%H')`.

How the app detects and fixes it: a yellow **Needs escaping** warning appears on the card → click it and the `%` on that line becomes `\%` (only those characters change, everything else is left alone), after which the task runs and produces logs normally.

### Other common "it didn't run"

| Symptom | Common cause |
|---|---|
| Didn't run at all | The command isn't an absolute path; cron's `PATH` is short, so `node`/`python3` often aren't found |
| Works by hand, not under cron | Different environment (`HOME`, `PATH`); add an explicit `cd` and absolute paths to the command |
| Log file is empty | Output went to stderr but "Record log" wasn't on; or the `%` truncation above |
| Can't edit a system task | `/etc/crontab` doesn't exist (macOS prevents creating it); user-level is unaffected |

---

## 5. Port services

- **How the grouping works**: the listening process's name/command line is cross-checked against the `brew services` list, common runtimes (node) and Docker containers, landing in **Homebrew / Node.js / Process / Docker**; hover the type badge to see the evidence
- **That pile of system processes is normal**: on macOS almost every GUI app opens a few local IPC ports (`ControlCenter`, `FinderSync`…). They're bound to `127.0.0.1` or `*` only — **don't just kill them**, the owning app will misbehave
- **Stop vs Restart**: stop is `SIGTERM`, escalating to `SIGKILL` after 5 seconds; restart relaunches **with the recorded command line** — if the original process belonged to another user, the restarted one runs as you (the app says so up front)
- **Renaming / Host / Path**: double-click a card's name to rename in place; **⚙** sets an alias, Host and path, after which **↗ Open** and **Copy** both use the full `http://host:port/path` address. These overrides are keyed by "port + program name" and **survive process restarts**
- **"Scan failed" banner**: this round couldn't read system state (`lsof` / `ps` misbehaved); the list shows the **last successful result**, not the current truth. It refreshes automatically once recovered
- **Docker group**: when Docker isn't installed or isn't running, the group states the reason (CLI missing / daemon down / timed out) instead of silently disappearing

---

## 6. Notebook

One Markdown file per note, stored by default in `~/.config/launcher/notes/` (**Settings → Notebook** lets you point it at an existing Obsidian vault).
The files are plain `.md` with a frontmatter block — edit them with Obsidian, iCloud or git and the app will notice and reload.

### The three panes

The left pane is the list (its search box looks at the **body**, not just titles). Write in the middle, preview on the right.
The title is shown as a whole path: the `folder/` prefix and the `.md` suffix are greyed out (they follow the file's
location and are not editable) — the middle part is the name you can change, and the file follows it when you leave the field.

There are only two rows up top: the title, and one row of "view switcher | links and tags". The switcher is one
fixed-size icon; the tooltip names where it goes: "Source" while you are in live, "Live" while you are in source or split. Clicking only swaps the icon — the button does not change size. In live the mark is a terminal prompt; in source or split it is three left-aligned lines, the last one shorter. Live is the default when a note opens: headings, paragraphs and lists are typeset, and you edit by clicking into the text. The file still stores Markdown source.
The source pane itself is never read-only. To put a typeset pane beside it, use "Split" at the right of the bottom bar, just left of the character count: editable source on the left, a read-only typeset pane on the right. It appears only in source, and clicking it again returns to source alone. In split, a scroll-link button sits next to it.
To the right of the bar sit one link button and the tags. With nothing linked the button reads "Add link"; once something is linked it reads "N linked". Opening it uses the same list: check to link, uncheck to remove, instead of one chip per service. Tags, the button and the updated time flow left to right and wrap only when the line is full.
Typing Markdown notation also renders **as you type**: `**bold**`, `*italic*`, `` `inline code` ``, `# heading`,
`- list`, `> quote`, `> [!note] callout`, a three-backtick code fence, `---`, `~~strikethrough~~`, `==highlight==`, `~sub~`, `^sup^`,
`$math$`, `[text](url)`, `<https://…>` and `[[wikilinks]]`; the file is still written back with the original notation.

**⌘F** finds in the current note from live, source and split, and **⌘⌥F** opens replace. Find always matches the Markdown source:
in live, visible hits are painted on the typeset text; in source and split they are painted on the source. Replace writes the source, so the count and the write are the same text.
Hits that live only in notation, link destinations or HTML tags still count and can be jumped to, but there is no glyph to paint.
**⌘Z** inside the find field undoes only what you typed there; press Esc to close the panel, then **⌘Z** undoes the replacement in the note.

A daily note keeps its own switcher (live / edit-only / preview-only, live by default); see "Today's note" below.

At the right end of the title row sit this note's actions:
**reference in AI** (✨, see "Referencing notes in the AI"), **export**, delete. Pinning stays on the rail row
(the thumbtack that appears on hover); the title row does not repeat it. Export can write this note as
**Markdown** (a full `.md`, frontmatter included), **HTML**, or **PDF**. Export uses **what is currently in the
editor** (unsaved edits included) and always opens the system save dialog. For other text files (`.txt`, code, CSV)
the same button offers "original / HTML / PDF"; HTML files have no export — the in-app preview is already the final
result, so just view it. The list shows names only. Until you drag a level, notes stay sorted by **creation time** — not by
"last updated", which autosave keeps refreshing (the list would reorder every few seconds). After a drag, that level keeps the order you set. Tags are no longer listed as a row of their own (they get
numerous and unreadable). Instead they work **through the search box**: if what you type matches a tag, notes carrying
that tag are **ranked first** and marked `#tag` at the end of the row so you can see why they matched. When nothing
matches a tag, you get the ordinary content results in exactly the same order as before.

While searching, results are shown **flat** rather than nested under folders — matches tend to be scattered across
folders and a flat list is easier to scan. The row's tooltip still shows the full path.

### Folders

**A folder is a real directory on disk** and the notes sit directly inside it, so the hierarchy you see in Finder or
Obsidian is exactly this one. Hovering a folder reveals three small buttons: **New here**, rename, and delete (notes
inside go to the Trash with it and can be recovered).
The Notebook page has no top bar: everything you need is in the left column, so the whole strip goes to the text.

There are exactly two creation entry points, both opening the same **New** menu (note, canvas, diagram, quick note,
today's note, folder):
- **the + on a folder row** → note / canvas / diagram / subfolder are created **inside that folder** (quick notes and
  today's note still go to the folders configured in Settings)
- **New at the bottom of the list** → the same types are created at the **top level**

So: use the row when you want it inside a folder, the bottom button when you want it at the outermost level.

**Drag** to move or to reorder. Drop on the upper or lower edge of a row to insert before or after it; folders, notes and other files on the same level can be interleaved.
Drop on the middle of a folder row to move the item inside, as before. Drop on the empty area or the "move to top level" strip to move it back to the top level.
A folder cannot be dropped into itself (that would detach the whole subtree) — the app refuses.
After the first drag on a level, the order is stored in `.launcher-notes-order.json` inside the notes folder, so it travels with the vault.
Items created later, or moved in from elsewhere, appear at the top of that level. Search and tag filters flatten the list, and dragging is off while they are active.

Hover a **note or file** row and the buttons on the right are **rename / pin / delete** (sticky rows also offer
"Pin to desktop"); a folder row shows **New here / rename / delete**. Deleting goes to the system Trash as well.
Pinning is written to that note's frontmatter but **does not touch its "updated" time**, and pinning or unpinning never reshuffles its place in the tree.

**Pinned notes / files always sit at the very top** of the list regardless of the sort order, and keep their original
place in the folder tree as well — one copy in "Pinned" and one in the tree; both open, rename, drag and pin. Text,
image, canvas and diagram files can be pinned too. The pinned area is **one mixed order**: drag any entry above or
below another to interleave them; the order is stored locally, and dropping onto a folder row still moves it. Click
the Pinned row to collapse it (the state is remembered); the copy in the tree stays.

Drop an existing folder (an entire Obsidian vault, say) into the notes folder, or create directories and `.md` files
there directly: the app notices and refreshes on its own, no restart needed.

### Linking to a service

This is what makes it different from a plain notebook. "Add link" (or "N linked", once something is attached) attaches a note to:

- a **Launch Agent** (by Label)
- a **cron job**
- a **port service**

Linked services are not laid out as chips. Open the button and it is the same list: linked rows are already checked, checking another adds it, and unchecking removes it. There is no separate "linked" group and no extra Add step.
The other direction works too: the "More" menu on an Agents card, a port service's "Configure" panel and a cron job's action row all offer "Related notes", which opens the list filtered to that service.

**A port-service link survives process restarts** — it records "port + program name", not the PID.
If the object changed but the link is still resolvable (scope moved, command edited) that row turns amber with a button to update it; a genuinely missing object stays in the list, marked stale, and unchecking removes it.

### Service cards inside a note

You don't have to switch to the Services page to keep an eye on something. The block menu's
**Insert below → Service card** lists the real port services / launch agents / cron jobs; picking one inserts a
read-only fence that renders as a live card in the preview:

````markdown
```service
port: 3000
name: vite
```
````

You can also write `agent: com.foo.bar`, or `cron: 0 9 * * *` plus `cmd: …` by hand. The card shows status, command,
PID and port; port cards refresh on the same 3-second scan as the Services page and turn into "Not found" when the
listener exits. A running card offers **Open** (its URL in the browser) and **Open in Services**; the card itself is
read-only — starting and stopping stay in the Services page. A malformed fence falls back to a plain code block.

### Graph and backlinks

At the end of the preview, `[[links]]` add two navigation blocks:

- **Linked here**: every note that points at this one, with the line containing the link; click to open it.
- **Graph**: notes within 1–2 hops of this one. Incoming and outgoing links both count, solid edges connect the centre,
  dashed edges connect neighbours; click a node (or focus it and press Enter) to open it. The header toggles 1 / 2 hops.

Both only count links that resolve to a real note: self-links, broken links and links inside fences are ignored, and
broken ones just add an "unresolved" count at the bottom of the graph. When there is nowhere to go, neither block
takes up any height.

After opening another note from a graph node, a backlink row or a resolved `[[wikilink]]`, a **Back to \<previous note\>**
chip appears next to the title. Click it or press Esc to return to the previous note at the reading position you left;
repeated jumps unwind one at a time, and if you originally came from Calendar / Views / Today, the chain ends back on
that page.

### Autosave and conflicts

While editing, a toolbar sits along the bottom: on the left the usual formatting buttons (bold / italic / inline code /
link | heading / list / task / quote | code block / image / **table** / **page embed** / **diagram**), on the right a
character count — or a short hint while the note is empty. `⌘B` / `⌘I` map to bold and italic; links live on the
toolbar. `⌘K` is the global command palette (below), not link insertion.
Live, source and split can all edit, so the formatting bar stays. The plain footer only appears when no note is open, when a non-note file is open, or in a daily note's preview-only mode.

Source mode is monospace, every line exactly the same height. Headings do not grow, code
blocks get no background panel, quotes get no bar — it does two things only: **colour** (markers dimmed,
keywords / strings / comments / links coloured, table delimiters dimmed, header row bold, task `[ ]` coloured,
callout markers coloured by type) and **glyph shape** (bold really looks bold, italic really slants).
Code colours are **the same set** in source and in the typeset pane — a `const` is one colour either way.
Opening a note does not start here. The default is live, described above: you edit the typeset text, the source
pane stays mounted but hidden, and edits and undo share that one source. To compare, switch to source and turn on
Split in the bottom bar.
A daily note defaults to that same live editor, not "source on the caret line". It also has edit-only and
preview-only, remembered separately from a normal note's live / source / split.

In split view the two panes **scroll together** — scroll either one and the other follows. That works off "which
source line is this block", not off height ratios (the two panes are almost never the same height, and ratios drift
further apart the longer the note). The 🔗 button on the metadata row turns it off.

A column of small ticks sits in the top-right corner of the preview, one per heading, with the current section
highlighted. Hover it (or tab to it) and the outline opens 1px to the left of the ticks, with child headings indented by level; the current
entry carries a marker in the same color as the highlighted tick, so the two are easy to match. The outline both locates
and accepts drops: click a heading to scroll straight to it, or drag a block from the body onto an entry to move it
before that section — dropping on the top / bottom edge puts it at the start / end of the note. When the outline is
long it scrolls inside the card, and the current section is kept in view. Nothing sits in front of a heading until you hover it: then an italic `H` and its level number appear. Move onto that mark and only the caret remains, which collapses / expands that section's body. A section that is already folded keeps its caret.
Folding only affects reading — **the source is untouched** — and resets when you open another note.

Saving happens about a second after you stop typing — there is no save button. **Renaming the title renames the
file too**: when you leave the title field the file follows the title (if the name is taken the app asks whether to
cancel or keep both).

Three things worth knowing:

- **The file is edited outside the app**: the app reloads it and tells you. If you had unsaved changes at that moment, a banner asks whether to use the disk version or keep yours — **neither side is lost by default**.
- **Frontmatter keys the app does not recognise** (Obsidian's `aliases`, `cssclasses`, …) are **preserved verbatim** and never rewritten. If the whole frontmatter block is in a shape it cannot parse (e.g. an unclosed fence), the app treats the file as plain body and only warns.

**External links** (`[text](https://…)`) open in your system browser instead of navigating the app: click one in
preview, or in Live hover it and hit ↗ in the tooltip (⌘ / Ctrl-click works too).

### Selecting text

Body text in Live drag-selects like any editor: inside highlights, superscripts, subscripts, links and inline code
alike. Even a few-pixel drag inside a narrow glyph keeps its selection after you release, and typing replaces the
selected text. With highlighted, superscript or subscript text selected, the matching quick-toolbar button is lit;
clicking it again removes that mark.

Text drawn by read-only widgets — table cells, alignment blocks, diagram error source, formula source, embed URLs —
can be drag-selected and copied as well; typing, Delete, formatting shortcuts or Cut over such a selection only
affects that rendering and never rewrites the Markdown body. Images, canvases, iframes and resize handles are not
text: clicking them selects the module instead of placing a caret.

### Selecting and deleting blocks

In Live, images / video / audio / PDFs, tables, diagrams, formulas, page embeds, alignment wrappers, block quotes
(including callouts), detail blocks, plain code blocks and inline images can all be selected as a whole. Hover the
block itself (blank space on the line beside an image / PDF doesn't count) and
its frame lights up with the same outline as the resize frame, with a **rounded-square delete badge at the top right**:
20px, hairline accent border, surface background — the same size and icon language as the resize handle at the bottom
right, filling in only on hover. Images, diagrams, formulas and embeds select on a single click (single-click
no longer opens the image viewer — double-click still does); block quotes, detail blocks and plain code blocks keep
their body editable and can be deleted straight from the badge. Tables are the exception: in Live a single click on
a cell edits that cell, and you select the whole table by clicking its frame or the blank margin around it.

- click the badge, or press **Delete / Backspace** while selected, to remove the block;
- with the caret right next to a block, the key removes it too — Delete at the end of the previous paragraph,
  or Backspace at the start of the next one;
- when focus is in an input or the source editor, Delete goes to typing instead;
- `Esc` or a click on empty space clears the selection.

While a table row or column handle is hovered, a row or column is selected, or rows / columns are being reordered,
the module frame and delete badge step aside together with the native table outline and resize handle — including
the resize handles of images / videos / diagrams inside cells — and come back when the row / column action ends.
You never see a handle without its frame, and two frames never stack.

Editing a cell is the other way round: while the pointer rests on the cell's input / checkbox, the table's frame,
delete badge and bottom-right resize handle all stay together (same as Preview) — never a lone handle. That also
holds right after **⌘ / Ctrl + Enter** commits, as long as the pointer has not moved away.

After selecting one block, moving the pointer onto another block moves the frame and delete badge to that block.
When the pointer leaves a block box, the frame, badge and the resize handle all disappear together — a selected
block never keeps a frame hanging next to the caret. The selection itself stays, so Delete / Backspace and the
delete badge still work; only one block is lit at a time.

**Inside nested containers the innermost module wins.** Tables, diagrams, code blocks and images nested inside a
table cell, and tables / diagrams inside an alignment wrapper, each get their own hover, click selection and delete.
Click the outer table's header, frame edge or empty space to select the outer one — there is no separate
"select parent" button. Deleting an inner module leaves the outer table, the `<div align>` wrapper and the other
cells untouched.

v1 boundary: lists / quotes / detail blocks nested inside a table cell still select the outer table, and modules
inside a nested table's own cells are not separately selectable (the nested table itself is).

Deleting only changes the Markdown body — **files under `assets/` are never removed** — and `⌘Z` undoes it.

### Diagrams (Mermaid)

The rightmost toolbar button inserts a diagram. Pick a type (flowchart / mindmap / sequence / class / state / ER /
pie / gantt), choose a direction and theme, watch the live preview, then hit Insert. Hovering a rendered diagram
reveals **copy source / zoom / edit** — the pencil reopens that diagram's settings, and Update replaces just that
block, leaving the rest of the note untouched.

Diagrams are plain Mermaid fenced blocks (```` ```mermaid ````) and the **settings live in the source** (direction on
the `flowchart LR` line, theme in a `%%{init: …}%%` directive), so the file looks the same in Obsidian or on GitHub.
"Follow app" is the one exception: it writes **nothing** into the file and instead colours the diagram from the
current theme, so diagrams follow light/dark switches.

A syntax error does not vanish silently — that block shows Mermaid's error message next to your source.

### Callouts

Start a quote with `> [!NOTE]` and the whole block renders as a card with an icon and its own colour:

```markdown
> [!WARNING] Back up before changing ports
> Edit the plist without a backup and you are retyping it from memory.
```

Five types: `NOTE` (blue) · `TIP` (green) · `IMPORTANT` (purple) · `WARNING` (amber) · `CAUTION` (red).
The marker may be followed by a custom title; without one the type name is used. A custom title takes inline
Markdown too — `==highlight==`, `~sub~`, `^sup^`, bold and links render in both live and preview modes.
The body takes lists, code blocks, images — anything.

**Typing `> [` in the editor pops up the five types**, Enter inserts the whole skeleton, and what you type next
is the body. Callout markers are colour-coded in the editor too, so a warning reads as a warning at a glance.

This syntax is **native to Obsidian and understood by GitHub** — the file does not turn into plain text elsewhere.

### Tables

The toolbar's table button opens an **8×8 grid**; drag to the size you want and click. You get an empty table with
a header row — the header cells are filled with placeholder names, because a fully blank header is a field of
borders with no visible top row.

### Page embeds

The globe button: paste an address, pick a height, insert. Two kinds of address:

- **Relative path** (`assets/report.html`) → a local page inside the notes folder, **no network request at all**;
- **URL** (`https://…`) → the preview **fetches that page over the network**.

⚠ The second one goes online — remote images (next section) take the same path. Those are the only two places
in the app that touch the network. The dialog changes colour to say so. The embedded page runs in a
**sandboxed iframe** and cannot reach the app itself.

The source looks like this, and can be written by hand:

````markdown
```embed
https://example.com
height: 420
```
````

Height is optional (380px default). If a site refuses to be framed the box stays blank — the address bar above it
has an "open in browser" button.

### Documents, video and audio

Same syntax as images; the extension picks the control:

```markdown
![](assets/screencast.mp4)
![](assets/recording.m4a)
![](assets/manual.pdf)
```

- **Video / audio**: played inline, and the scrubber works (the attachment protocol supports range requests, so
  it does not wait for the whole file);
- **PDF**: read inline using Chromium's built-in viewer;
- Supported extensions: `mp4` `webm` `mov` `m4v` `ogv` / `mp3` `m4a` `wav` `ogg` `flac` `aac` / `pdf`.

Everything lives in `assets/` inside the notes folder, next to your images.

### Images

Paste or drop a screenshot into the editor: it is stored under `assets/` in the notes folder and a `![](assets/…)` reference is inserted.

**Remote images (`https://…`) are displayed directly.** That means opening the note fires one request at that
address — the same online behaviour as page embeds (previous section). The rendered `<img>` carries
`no-referrer`, so at least "which note you came from" is not sent along. If the host blocks hotlinking or the
address is dead, that spot degrades to a clickable chip instead of a broken-image icon.

The attachment protocol only serves whitelisted types under `assets/` in the notes folder, and path traversal is
blocked in the protocol handler.

### Task lists

`- [ ]` / `- [x]` are checkable in the preview, and toggling one edits the source file — **⌘Z undoes it**, including in preview-only mode where the editor pane is hidden: both go through the same undo history.

### Quick notes (floating window)

**New → Quick note**, the menu bar icon's menu, or **⌘⌥N**
anywhere while the app is running (the default shortcut) opens a separate little window. The first line is the title and the rest is the
body; about 0.6 seconds after you stop typing it saves itself — there is no save button — and empty content is
not written. After saving the window stays on the desktop so you can keep writing.

- **Opening it again**: if the previous note is still empty the same window is reused; once it has content, a new empty one opens.
- **The thumbtack means unpin**: clicking it hides the window but **keeps the file**. Closing a sticky never deletes it.
- **The pill**: hover the top edge or the top-right corner and a pill fades in — six-dot grip plus **Appearance / Collapse / Pin**.
  Drag by the grip or the top sensor strip; drag the edges or corners to resize the content (a collapsed strip cannot be resized).
- **Collapse** squeezes it to a 300×26 strip; click the title to expand. The strip still drags the window, and when idle it
  dims to 40% of the configured opacity, returning on hover.
- **The body** shows source on the cursor line, hides the markup and lays out the rest (headings, lists, quotes…);
  code fences, tables and formulas stay as source. Task items get a **real checkbox**: clicking one toggles the source
  `[ ]` / `[x]` in place, leaving the text and spacing untouched. The file stays Markdown. Tab / Shift+Tab indent as in the main editor.
- **Appearance** has two levels: the shared default for **all notes** (palette Violet / Paper / Sea / Ink, shade, opacity 0.45–1
  in steps of 0.01) and **this note** (palette and shade only, written to its frontmatter; it stops following the shared default).

Click **Sticky** at the bottom of the left rail and the main pane becomes a **read-only card wall**: one card per note, title plus
rendered body, packed into columns (the next card goes into the shorter column) and drawn as you scroll. **New** at the top
opens another sticky. On a card you can:

- **Pin to desktop**: the same pin icon as the floating window. Bring that note back into its floating window (same note, no copy); click it again to take the note off the desktop;
- **Delete** (with confirmation), and drag cards to reorder. The order is stored locally, not in the file.

The wall never edits bodies — use "Pin to desktop" to open the window. Notes currently on the desktop float to the front
with their pin shown as pressed.

### Today's note

**New → Today's note** opens (creating it if needed) today's `<daily folder>/YYYY-MM-DD.md`. The daily folder is set in
**Settings → Notes → Today's daily note**; it defaults to `日记`, and leaving it empty puts daily notes in the notes root.
The title is the date; clicking it again opens the same note and never overwrites what you wrote.

Daily notes are **not listed one by one** in the left rail: `日记` is not a folder in the file tree.
Use **Calendar** at the bottom of the left rail to reach them. Daily notes still turn up in search,
tags and wiki links; a dated note opened from the search results goes to the editor as usual.

Once a daily note is open, a date bar sits above the editor: `‹` / date / `›` move to the previous or next day, and the
calendar button on the right goes back to the calendar with that day selected. When the adjacent day has no note yet,
nothing is created automatically — you get an empty "undecided day" view with **Create journal for this day**, and the
file is written with the folder and template from Settings only when you click it.

A daily note's view switcher is **live / edit-only / preview-only**, and live is the default.
Live is the same editor as a normal note: you edit the typeset text, the source pane is hidden, and the file stays
Markdown. Edit-only shows source alone. Preview-only is a read-only typeset pane and swaps the formatting bar for the
plain footer. Task items there are checkboxes — clicking one flips `[ ]` / `[x]` in the source, and `⌘Z` undoes it.
A normal note is live / source, with Split opened from the bottom bar while in source, live by default. The two
preferences are remembered separately.

To give every day a skeleton, pick any existing note as the template in Settings (default: **No template**). When today's
note is created, the template's `{{title}}`, `{{date}}` and `{{time}}` become the date (`YYYY-MM-DD`) and local time
(`HH:mm`), everything else stays as written, and its tags and links come along. The template can live inside the daily
folder itself — no extra folder needed. If the template is deleted or renamed, the new daily note starts empty and you get
one prompt.

### Calendar

The **Calendar** entry at the bottom of the left rail collects every dated note into a month view, so you don't have to
hunt for them one by one.
The footer keeps Calendar / Views / Sticky / Location together as one centred group with fixed gaps, so widening the rail never stretches them apart. Sticky opens the card wall; creating a quick note still goes through **New** or the shortcut. The last one is a folder icon that opens the notes folder in Finder (hover shows **Location · full path**). At the default width all four keep their labels; narrowing the rail hides the folder first so the other labels stay, and only when those labels no longer fit do they collapse to icons; hovering still shows each name.

- **Which notes have a date**: notes whose filename is `YYYY-MM-DD` (in any folder), or notes with a valid top-level
  `date: YYYY-MM-DD` in their frontmatter. The filename wins when both exist; invalid dates (such as February 30, or
  `tomorrow`) are ignored. `date:` can be changed from the property bar above the note, and changes made in an external
  editor show up in the calendar automatically.
- **What each day cell shows**: every date shows that day's content directly — the daily note's body excerpt (with a
  small dot next to the date), or the most recently updated note when there is no daily note. The top-right corner
  shows the day's task count, and `+N` in the bottom-right means there are N more notes on that day. Days from the
  neighbouring months are grey filler: they can't be clicked and don't take part in the aggregation.
- **Today and selection**: today's date number is a filled circle, the selected day has an outline and a light fill, and
  days with notes look like a quiet card while empty days keep just their number.
- **Pick a day**: click a date in the grid; the right side (below it in a narrow window) lists all notes for that day —
  the daily note comes first, and each row shows its title, folder, excerpt and task count.
- **Keyboard**: after clicking a date, the arrow keys move by day or week and turn the page when crossing a month
  boundary; Home / End jump to the first / last day of the month, and PageUp / PageDown change months while keeping the
  day of the month. Focus follows the selection.
- **Open and create**: click a row to open the normal editor. If the day has no daily note yet, the detail pane offers
  **Create journal for this day**, which uses the daily folder and template from Settings. Once the note exists, the
  button becomes **Open journal for this day**.
- **Live while typing**: coming back to the calendar doesn't wait for autosave — the title, excerpt and task counts on
  the next frame are what you just typed.
- **Switch months**: `‹` / `›` move to the previous / next month and keep the selection on the same day (clamped to the
  end of shorter months); **Today** jumps back to the current month with today selected. The collapse button at the
  left of the calendar header hides or shows the left rail.

The daily folder and template are shared with **Today's note**; changing the folder only affects notes created or opened
afterwards, existing daily notes are never moved.

### Today

Press `⌘K` and choose **Open Today** (the left rail footer no longer keeps a permanent entry) to open this read-only
dashboard; it does not change the default landing page:

- **Today**: notes whose filename or `date:` is today, including today's daily note. The header button opens or creates
  today's daily note.
- **Overdue**: notes dated before today that still have unfinished tasks. Notes without tasks don't count, and finished
  tasks don't count as debt.
- **Next 7 days**: dated notes from tomorrow through the seventh day.
- **Recently edited**: up to six recently updated notes not already in the groups above.
- **Running services**: services currently listening on a port; click one to jump to the Services page with that card
  focused.

Opening a note from Today puts a **Back to Today** button next to the title; Esc does the same. Today, Calendar and Views
are mutually exclusive, and switching to another entry saves the open note in the background first.

### Document properties (frontmatter)

The YAML header between `---` at the top of the file holds this note's properties. It is now shown in a dedicated
**property bar** between the title/toolbar and the body (not mixed in with refs and tags), visible in Edit, Split,
Preview-only and Live modes. A note without properties does not get this row — it only keeps a small “+ Properties”
entry in the toolbar row.

- Click any chip or **+ Properties** to open the property panel. There you can change a value, delete it, add one, or
  edit `date:` directly.
- When adding, pick from "keys / values used in your notes", or follow the hints at the bottom of the panel. Keys must
  be ASCII identifiers (letters / digits / `_` / `-`, not starting with a digit), up to 12 keys, values up to 120
  characters.
- Only **top-level single-line scalars** are supported. Nested maps, lists, block scalars, anchors and flow collections
  (`status: [a, b]`) are neither recognised nor rewritten by the panel — they stay in the file exactly as written.
- `title`, `created`, `updated`, `tags`, `pinned`, `refs`, `stickyTheme`, `stickyShade` and `date` are managed by the
  app and cannot be added or renamed from the panel.
- **Filter** on each property saves the current change first, then opens the table filtered by that property value, so
  you can see every note sharing a status or an owner.
- `date:` versus the file-name date: Calendar and Today **prefer the date in the file name** (for example
  `Journal/2026-12-06.md`); `date:` is only used when the name is not a date. The panel says so explicitly.

A header you can copy:

```yaml
---
title: Release checklist
status: in progress
priority: high
owner: Alex
date: 2026-12-06
---
```

Property changes are written with autosave, and **only the matching line** changes: comments, unknown keys, BOM and
line endings are preserved byte for byte. If an existing value cannot be parsed safely (nested, flow collection,
oversized frontmatter), the write is refused with a message instead of guessing.

### Table and board

The **Views** entry at the bottom of the left rail lays the whole note library out as a table or a board, which is handy
for browsing and organising by property. Like the calendar it is a global view: it does not follow the folder selected in
the rail, and it has its own filter bar; the Table and Board tabs share the same filters.

- **Where properties come from**: only single-line top-level frontmatter scalars (such as `status: todo` or
  `priority: high`). Nested maps, lists, block scalars, anchors and flow collections (`status: [a, b]`) are not treated
  as editable properties. Keys must be ASCII identifiers (letters / digits / `_` / `-`, not starting with a digit),
  with at most 12 keys and values up to 120 characters. Keys the app owns (`title`, `tags`, `created`, …) are not
  properties.
- **Table**: one row per note, showing the note (title + folder), every property, tags, the update time and task
  progress; when any note has `date:` there is a date column too. Click a header to sort (click again to reverse);
  missing values always sort last. Click a row or press Enter to open the editor. Pinned notes get no special place —
  the table is a data view sorted by the chosen column.
- **Board**: columns are one property's values (default `status`, switchable), with the value and card count in each
  header. Drag a card into another column to write the new value back to the same frontmatter line; the **Not set**
  column is always there, and dragging into it removes the key. Dragging only changes the property — it does not move
  `updated:` or bump the note in "recently updated". Holding the pointer near the board's left / right edge or a
  column's top / bottom edge auto-scrolls. Dragging inside the same column does not reorder (there is no order field to
  write) and shows no drop line. Cards also show their task progress.
- **Back from a note**: after opening a note from the table, board, calendar or Today, a "Back to Table / Board /
  Calendar / Today" button appears next to the title; Esc does the same. The tab, filters, sort, group-by and scroll
  position you left are restored.
- **When the write is refused**: an existing value that can't be parsed safely (nested, flow collection, oversized
  frontmatter) or a file changed outside the app makes the write fail with a toast, and the card returns to its
  original column. Hand-written content is never overwritten.
- **Filters**: search matches titles, folders, tags and property values; folder (including subfolders), tag and
  property key / value filters combine. When any filter is active, **Clear filters** resets them all at once.
- **The whole view state is remembered**: for this run, the tab, filters, sort, group-by and scroll positions are kept —
  returning from a note, or opening Views from the rail again, lands where you left. A restart starts from the default
  view.


### Canvases and diagrams

**New** offers two kinds of canvas:

- **Canvas** (`未命名.excal`) is Excalidraw: draw, add shapes, text and images; changes are written back to the file.
  Zoom, the minimap (collapsed by default, the toggle is remembered) and our help button sit in the bottom-right corner.
- **Diagram** (`.drawio` / `.dio`) opens an embedded draw.io editor; edits autosave to the file.

"More tools → Embed" at the end of the canvas toolbar places notes, images, PDFs, web pages, other canvases or whole files
on the board. Embedded note / file cards have an **Edit** button in their top-right corner that opens the matching editor;
selecting a card also shows whether it comes from a note, inside the vault, or outside it. A canvas embedded in another
canvas is a read-only preview, so nesting cannot run away.

### Other files, and bulk import

The notes folder holds more than `.md`. Drop files — or a whole folder — from Finder onto the rail to import them with
their directory structure; duplicate names get `-2` instead of being overwritten. Click a file to open it:

| Type | What you can do |
|---|---|
| Code / text / CSV | Edit directly with autosave; CSV/TSV shows as a table |
| HTML | Source / preview / split; the preview runs scripts in a sandbox |
| Images | Zoom, double-click toggles 1× ↔ 2.5× |
| PDF / audio / video | Read or play in-app |
| Office (docx / xlsx / pptx) | Read-only preview; legacy formats, archives, 3D and anything unsupported show a placeholder with "Open in default app" |

File rows rename, pin and delete like note rows. **Renaming includes the extension**: changing `.md` to another suffix
turns the note into a file (body untouched), and changing it back to `.md` turns it into a note again. Text, code and CSV
files can be exported as "original / HTML / PDF" from the top-right of the page.

### Syncing the notes folder (optional)

Settings › Notebook › Sync can mirror the notes folder to GitHub / GitLab / WebDAV (Nutstore, Nextcloud…) / SMB / S3
(including MinIO); only one provider is active at a time. Fill in the repo or address and credentials, hit **Test
connection**, then turn on **Enable sync**. Changes sync as needed, and **Sync now** runs it immediately. Secrets live in
the system keychain, not in the settings file; SMB only takes a path already mounted in Finder, so its password never
passes through the app. **Skip these** is one pattern per line in gitignore syntax. Files changed on both sides are listed
for you to choose **Keep local / Keep remote** per file. Empty directories cannot survive in Git, so no placeholder files
are added.

### Main-pane footer

Preview-only, the empty state, file pages and canvases all end in the same 38px footer with the project link on the right
(GitHub icon + `BeCrafter/Launcher`). Edit and split still use the formatting toolbar plus character count; the two never
appear together.

### Command palette (⌘K)

Press `⌘K` (or `Ctrl+K` on Windows / Linux) anywhere to open the command palette and start typing:

- **Notes**: title, folder, tags and property values; body matches are fetched from disk after a 180ms debounce and
  merged with the local results.
- **Files and services**: file name / path, and service name / command / port / address.
- **Actions**: open Today, open the calendar, Table / Board views, create today's daily note, new note, Settings, Help.

With an empty query it lists actions, running services and recent notes first. `↑` / `↓` select, `Home` / `End` jump to
the ends, `Enter` opens, and `Esc` closes and returns focus to the element that had it. Arrow keys are left alone while
an IME is composing, and `Tab` stays inside the panel. The editor's old `⌘K` link shortcut now belongs to the palette;
links are still available on the toolbar.

### Letting the AI write notes

The assistant has six note tools (list / read / view image / write / link / delete). Try "write up the troubleshooting we just did for port 8080 as a note" —
it attaches the service link itself. Writes still go through the approval card, which turns red when existing body text would be overwritten.

### Referencing notes in the AI

Three ways in, and all of them read the **body as it is on disk right now**:

- **Type `@` in the AI input** → pick from the "Notes" group. The checkbox at the start of a row lets you
  collect several and attach them all with one click at the bottom; clicking the row itself references just
  that one and closes the popover. Typing two or more characters also searches note bodies.
- **Click the ✨ button in the note header** → jumps to the AI page with that note attached.
- **Select a passage in the editor first, then click that button** → only the **selected passage** is
  referenced, not the whole note. Handy for "just this log excerpt, take a look".

Each reference becomes a compact chip just above the text (green for notes), numbered together with file references and images in the order you added them; click ✕ to drop it. Up to 10 per message.

Worth knowing:

- **A reference is not a paste**: the body is read once, at send time, and folded into that turn. It is
  **not written into the conversation record** and does not appear in the bubble — so if you edit the note
  afterwards, the next turn sees the new version.
- **The body stays in context**: a referenced note is re-sent to the model on every following turn (that is
  how it avoids "forgetting" the note). That costs tokens — think twice before referencing a huge note.
  64 KiB per note, 128 KiB of references per message; anything over that is reported by name.
- **Images are fetched on demand**: screenshots inside a note are not pushed to the model automatically
  (that would bloat the request). When the body mentions one, the assistant knows and calls
  `read_note_image` itself. An image it looked at is **visible for that turn only** and is not written into
  the conversation record — ask again and it re-reads the local file, which is nearly free.
- **Deleted or renamed notes**: the model is told "no longer exists" instead of being handed stale text.
- Referencing is not the same as having read: when asked to **rewrite** a note the assistant still calls
  `read_note` first, so it never overwrites your text based on a possibly truncated reference.

---

## 7. Editor guide

This chapter is a **reference** for the things you would not find by poking around. To see them live,
open the **Notes feature tour** note in your notes folder (generated on first run when the folder is
empty) and edit it.

### Live is the default; source mode is line-by-line source

A note opens in **Live**: you edit the typeset text and the source pane stays hidden. The one button at the top switches between Live and Source.

**Source** does exactly two things: **colour** (markers dimmed, syntax coloured) and **glyph shape** (bold looks bold, italic slants). Headings do not grow, code blocks get no background panel — so every line is exactly the same height and it reads like source you can edit.

That is deliberate: the moment headings grow or code blocks get a background, line heights stop matching. To put the typeset result beside the source, switch to Source and use **Split** on the bottom bar: editable source on the left, a read-only typeset pane on the right.

### Line breaks

- **A line break inside one paragraph (soft break)**: just press Enter. In Markdown this is still
  one paragraph; this app's preview and live editor show the newline, but some Markdown readers
  fold soft breaks into a space. Use a hard break when the break must survive elsewhere.
- **A hard break**: leave **two spaces** at the end of the line before the newline, or put a `\`
  there. Source, preview and the live editor all show a break, and other Markdown tools agree.
- **A new paragraph**: leave a blank line (press Enter twice in the source editor; once in the
  live editor). Paragraph spacing only appears between paragraphs.

In the live editor, **Enter** starts a new paragraph and **Shift+Enter** adds a line break inside
the current one (written back to source as a trailing `\`).

### Size: written in the brackets, or dragged out

Images, video, audio and PDF carry their size in the alt text — Obsidian's syntax, which Obsidian
understands natively:

| Syntax | Meaning |
|---|---|
| `![cover\|300](assets/a.png)` | width 300px |
| `![cover\|300x200](assets/a.png)` | 300 × 200 (stretches) |
| `![\|x400](assets/a.pdf)` | height only (a PDF is always full width) |

**Click a media block in the preview** and a handle appears in its bottom-right corner; drag it to
resize, and the syntax above is rewritten on release. Images / video / audio drag width (height
follows the aspect ratio); **a PDF or a page embed** drags height. Clamped to 40–2400px.
**All four media types plus page embeds resize this way**, not just images.

If the same image appears more than once in the note the app may not be able to pin down which one —
it says so and **changes nothing**, rather than picking one at random.

### Tables are editable in place

**Click a cell** in Live to edit it (double-click works too; Preview / Split still require a double-click).
**The caret lands next to the text you clicked** — only a click on empty cell space puts it at the end.
Enter inserts a line break, **⌘ / Ctrl + Enter** commits, Escape cancels, clicking elsewhere also saves, and the
table re-aligns itself; a line break is written back into the source as `<br>`. Opening the editor does not change
the column width: the cell keeps the width it had, and typing wraps inside it — widths change only through auto-fit
or by dragging a column edge. The cell, row and table grow or
shrink with the content as you type, and with the pointer resting on the table the module frame and delete badge
follow the table's height in real time. The same single- / double-click
editing works for tables inside quotes, nested quotes, callouts, details blocks, aligned blocks, lists, or nested
inside another table's cell. In Live, clicking the table frame or the blank margin around it selects the whole
table. Row handles sit in the blank margin on the left (the header row shows a lock: it cannot be moved or deleted), and column handles sit above the header. Click a handle to select that row or column; the menu then offers "Insert above / Insert below" or "Insert left / Insert right", plus "Delete this row / Delete this column".
**Click a column handle** to select that column, then use the same menu to set its alignment (default / left / centre / right) — the
separator row's `:---` / `:---:` / `---:` is rewritten.
The plus under the table is "Add row" and the plus on the right is "Add column"; both append at the end.

What changes is the **source**: re-aligning only touches whitespace, never cell content. Deleting the
last remaining column is refused — a table with no columns is not a table.

**A cell can hold block content too**: use `<br>` as the line separator inside that one line of source
— lists, code blocks, diagrams, nested tables, images / video / PDF all fit (write a literal pipe as
`\|`, otherwise it splits the column). Task lists, tables and diagrams inside a cell are **read-only**:
they all come from that same line of source, and writing back by line number would corrupt the row.
Images / video / diagrams inside a cell scale with the cell.

**Column widths and row heights** live in the style comment directly above the table
(`cols=200,100,auto`, `rows=80,40`), or you can **drag a column / row boundary** in live or the preview and the
number is written back on release. For "image left, text right" layouts, add `layout` to the comment —
the table becomes a grid: no borders, and the first row stops being a header.

For live examples, open the **Notes feature tour** note in your notes folder.

### Table borders: a global default plus per-table overrides

GFM's table syntax has nowhere to put attributes, so borders work in two levels:

- **Global**: Settings › Notebook › Table style — border weight (none / thin / medium / thick) and colour.
- **Per table**: write one HTML comment **above** the table (a blank line between the comment and the
  header is fine — live mode writes one back) and override only what you name:

````markdown
<!-- table: border=none -->
| Borderless | Still readable via alignment |
|---|---|
| A | B |
````

The recognised keys are `border=none|thin|medium|thick`, `color=#8b5cf6` (or a colour name), plus
`width=`, `cols=` and `rows=`.
`head=` (also `header=`) tints the header, and `fill=` (also `bg=` or `background=`) tints the cells;
the value uses the same rules as `color=`: `#rgb`, `#rrggbb`, or a colour name of 3–20 letters.
The tint mixes into the theme colour instead of painting a solid block.
The bare word `layout` removes the border on its own; if `border=` is also set, `border=` wins. Do not write `layout=true`.
Unknown keys are ignored —
one misspelled word should not turn a table into an error message.

Many options can go one per line with `-->` closing on its own line — it is still a standard HTML
comment, hidden by other editors just the same:

````markdown
<!-- table:
  border=thin
  width=420
-->
| A | B |
|---|---|
````

HTML comments are hidden by the app's own preview / live mode as well as by Obsidian / GitHub /
VS Code previews, and the table itself stays plain
GFM, so the file neither turns into a code block elsewhere nor loses its layout. The default lives in
Settings, and a note with no comments at all still gets consistent, good-looking tables.

### Code blocks

Name the language inside the fence and you get syntax highlighting. **Hover a code block** and a
language badge plus a copy button appear in its top-right corner. It copies the **raw code**, with no
highlight markup — paste it straight into a terminal.

40+ languages are covered: `js` `ts` `jsx` `tsx` `json` `html` `css` `scss` `xml` **`plist`**
`markdown` `sh` `bash` `zsh` `py` `yaml` `toml` `ini` `sql` `go` `rust` `c` `c++` `java` `kotlin`
`swift` `ruby` `lua` `perl` `diff` `dockerfile` `nginx` `powershell` … Anything unrecognised is
shown as plain text rather than mis-coloured.

### Formulas (KaTeX)

Preview renders formulas with KaTeX. Four forms:

| Write | Result |
|---|---|
| `$E=mc^2$` | inline, flowing with the text |
| `$$ E=mc^2 $$` on its own line | a centred display block |
| a `$$` line, the formula, then a closing `$$` line | same; without the closing line it falls back to a normal paragraph instead of swallowing the rest |
| ` ```math ` fence | same, a display block |

Inline `$` has two small rules: no space right after the opening `$`, no space before the closing `$`, and the closing
`$` must not be followed by a digit — so `$5` stays a price. Write `\$` for a literal dollar sign; `$` inside code
blocks and inline code is never touched.

To insert one, the **σ** button on the bottom toolbar appends an empty `$$` block and puts the cursor inside; the **+**
on the left of an empty line → "Insert block → Formula", or **Formula** in the block menu, inserts after that block.

A syntax error does not vanish: the preview keeps the source and marks it in red. HTML / PDF export turns formulas into
MathML so they display without the app's fonts; Markdown export keeps the TeX source.

### Find and replace

**⌘F** opens the find bar, **⌘⌥F** opens it with the replace row. The count updates as you type ("current / total");
Enter / Shift+Enter (or the buttons) jump to the next / previous hit, which is highlighted in the editor.

- **Aa** matches case, **Whole word** matches only whole words, **.* ** uses a regular expression; an invalid pattern turns the field red.
- **Replace** replaces the current hit, **All** replaces every hit; both only change the body, and **one ⌘Z undoes the whole operation**.
- **Esc** closes the bar and returns focus to the body. In preview-only, ⌘F first switches back to split so the highlights are visible.
- While a block menu, insert menu, "Move to…" picker or a dialog is open, ⌘F leaves the keyboard to it.

### Blocks: handle, menu and moving

Hover the left of any line and a pill appears (a type badge plus six dots); an empty line shows **+** instead.

- **Click the pill** to open the block menu: heading level, list / quote style, indent, inline formats; tables add row /
  column and border settings. Below that: "Insert below / Rule / Duplicate block / Move to… / Copy / Delete", then diagram,
  page embed and formula.
- **Drag the pill** to move the whole block. Paragraphs, lists, tables and fences move as one unit and are never split;
  illegal targets such as dropping a block inside itself or a table into a table are refused.
- **Click the caret to the right of the pill** (headings only) to fold / unfold that section; the caret beside a preview heading controls the same state.
- The **+** on an empty line opens "Insert block" for formulas, tables, callouts and so on at that line.

"Move to…" opens a list picker: search, ↑↓ to choose, Enter to move, Esc to cancel; nested blocks can only move among
their siblings.

The pill on the left belongs to **source** mode. In live, tables, formulas, diagrams, embeds, quotes and callouts, collapsible blocks and fenced code are shown typeset, so there is no source line on the left to hover. To edit a table, drag a column or resize media, use "Selecting and deleting blocks" and "Tables are editable in place" above. Switch to source to use the block menu on a source line.

The keyboard works too: **Alt+↑ / Alt+↓** swaps with the adjacent sibling; **Shift+Alt+↑ / ↓** moves the whole section
up / down. At the edges the key is consumed rather than falling back to "move by line", which would break tables and
fences. The cursor follows the block and ⌘Z undoes it.

### Wiki links

`[[Note title]]` points at the note with that unique title; `[[Note title#Heading]]` opens it and scrolls to that
section; when titles collide, `[[path/note|text]]` pins the target. Clicking an existing link opens it; when the
target does not exist, **clicking creates a note with that name in the current folder**. `![[image.png]]` embeds an
image / video / audio / PDF from the vault as media (read-only — its size cannot be dragged and rewritten like
`![]()`).

### Typing automation

- **Tab / Shift+Tab**: list items and code blocks gain or lose one indent level, and the bullet follows the parent
  (`-` → `+` → `*`, back to `-` after two blank lines); a normal paragraph adds or removes two spaces at the cursor.
  Focus never leaves the editor.
- **Continuing**: Enter continues `-`, `1.`, task boxes and `>`; a second Enter on an empty quote line exits the innermost quote.
- **Fences**: three backticks at the start of a line add the closing fence; with a selection, pressing backticks wraps it
  as inline code first and upgrades it to a fence on further presses.
- **Wiki links**: type `[[` to complete notes in the vault by title (including `![[` embeds); when titles collide the path
  is written into the link to pin the target.
- **Callouts**: type `> [` for the five types.
- **Column selection / multi-cursor**: Option (Alt) drag is a rectangular selection; **⌘⌥C** adds a cursor at the same
  column on every selected line.

### Callouts

`> [!TYPE]`, five of them: `NOTE` (blue) `TIP` (green) `IMPORTANT` (purple) `WARNING` (amber)
`CAUTION` (red). Whatever follows the marker becomes a custom title. **Typing `> [` in the editor
pops up the five types.**

**A plain quote (a line starting with `> `, no `[!TYPE]`) is rendered block by block too** — it
takes lists, code blocks, tables and nested quotes. In live mode the toolbar can also add headings,
lists, code blocks, tables, dividers, alignment, images and collapsible blocks inside a quote; every
line keeps its `>` prefix on write-back, so the new blocks and the caret stay in the quote.

This syntax is native to Obsidian and understood by GitHub — the file does not turn into plain text
elsewhere.

### Page embeds

The globe button on the toolbar: paste an address, pick a height. A relative path
(`assets/report.html`) points at a local page inside the notes folder and makes **no network
request**; a URL (`https://…`) makes the preview **fetch that page**.

### Diagrams

The rightmost toolbar button inserts a Mermaid diagram (flowchart / mindmap / sequence / class /
state / ER / pie / gantt) with visual direction and theme controls. Hovering a rendered diagram
reveals copy-source and edit. Settings are written back as **standard Mermaid source**, so the file
looks the same in Obsidian or on GitHub.

A Gantt chart gets an extra interactive layer: the preview stays a static chart by default, and **Edit schedule**
in the top-right corner switches to a draggable timeline. Drag a bar to move its dates, drag either edge to resize;
arrow keys nudge by a day and Shift+arrow changes the end date; Esc cancels a drag. On release only the task's own
source line is rewritten (adding a stable id if needed), so a single `⌘Z` undoes it. Dependencies (`after` / `until`),
`inclusiveEndDates` and `excludes weekends` follow Mermaid's semantics. Syntax outside the narrow parser (custom
`dateFormat x`, complex `excludes`, …) makes the whole chart read-only with an explanation — it never guesses.

### Linked scrolling

In split view both panes scroll together, driven by "which source line is this block" rather than by
height ratio — the two panes are almost never the same height, and ratios drift apart. The 🔗 button
on the metadata row turns it off.

### One-line reference

| Want | Write |
|---|---|
| Callout | `> [!WARNING]` |
| Task list | `- [ ] something` |
| Table | `\| a \| b \|` then `\|---\|---\|` |
| Borderless table | write `<!-- table: border=none -->` directly above it |
| Code block | ` ```bash ` |
| Image size | `![cover\|300](assets/a.png)` |
| Video / audio / PDF | `![](assets/a.mp4)` (the extension picks the control) |
| Page embed | ` ```embed ` plus a line with the address |
| Diagram | ` ```mermaid ` |
| Formula | `$a^2$` or `$$ … $$` (or a ` ```math ` fence) |
| Horizontal rule | `---` |

---

## 8. AI assistant

### Configure it first

**Settings → AI assistant**: pick a protocol (Anthropic / OpenAI-compatible) → enter the endpoint and **API Key** → pick a model. Hit "Test connection" to verify.

- The key is stored **locally only**, encrypted via the system keychain (never plaintext on disk), and cleared along with "Restore defaults"
- The OpenAI-compatible protocol covers most third-party gateways (DeepSeek, Qwen, self-hosted vLLM…); enter the endpoint up to `/v1`
- **Context window** auto-detects when left blank: it prefers a same-name model in pi's built-in catalog and falls back to 128k for unknown models. Override it for self-hosted gateways (it drives the usage ring in the composer; it does not change the request itself)

### What it can do

It calls the app's own tool layer (**reading real system state**, not mock data) — 22 tools in total:

- **14 read-only**: list/query agents, scheduled tasks, port services; read raw plist source, read logs, check a task's run state, read notes (including screenshots inside them), prepare an Agent creation plan, inventory Homebrew services…
- **8 requiring authorization**: edit plists, write files, perform write operations — each execution pops an **authorization card** stating **the exact command about to run**; it only runs once you hit "Allow"

Whether write tools are **visible** is decided by the **MCP permission mode** (default `readOnly` exposes only the 14 read-only tools). In **full** mode, external agents on HTTP connections **execute write tools directly**, without the built-in chat's per-call approval cards — enable it only for agents you trust. The stdio mount's write access is decided by the process you start yourself; the app has no control over it. The built-in chat always keeps per-call approval cards.

The built-in **Generate LaunchAgent** skill first shows a **creation plan card**: it read-only checks the program, working directory, Label conflicts, log policy, and an optional port conflict, then lists risks and post-apply acceptance criteria. It **does not** write or load anything. Write and load approval cards appear only after you explicitly ask to apply the plan.

**Diagnose jobs** resolves the resource first (launchd / cron / port) before collecting evidence. **Batch refactor suggestions** and **Import live config** are **read-only**: the former only suggests merges, and the latter only inventories brew services and Launcher visibility without taking over or rewriting Brew-managed services.

The built-in skills (generate a LaunchAgent, diagnose a job, …) **automatically verify after loading a task**: once the AI loads a plist, the app re-checks the run state and logs and hands the real readings back to the AI — if the job isn't running or the log shows errors, it keeps diagnosing and fixing instead of just reporting "done".

When creating a task, the built-in skill writes `stdout` / `stderr` to `~/Library/Logs/<Label>/` by default (system scope uses `/Library/Logs/<Label>/`), unless the program manages its own logs or you explicitly opt out — this gives the post-load verification real output to inspect. launchd does not rotate logs; configure rotation yourself for long-running jobs.

When the AI loads a task: `RunAtLoad` jobs start immediately; `StartInterval` / `StartCalendarInterval` / `WatchPaths` jobs wait for their trigger; manual-only jobs run once on load.

If the service manages its own logs, give the AI the **absolute path** to the log file; it can read files under the standard log directories or paths already configured on that task via `tail_log`.

### Composer, attachments, selection and branches

The composer keeps **text, `@` references, attachments and skills** in one document flow. References, files and skills are chips embedded in the sentence and wrap with the text instead of being pulled into a separate area. On send, the app splits the flow back into text, mentions, attachments and a skill; history bubbles restore the original positions.

**Skills and the `/` menu**: type `/` at the start of a line, after whitespace, after CJK text or full-width punctuation, or right after a chip to open Skills & actions (or click the `/` button in the toolbar). A slash inside a path or URL (`src/main`, `https://…`) never triggers it; after CJK text the menu stays open only while the typed query still matches a skill or action, so writing something like “morning/afternoon” does not leave a menu hanging. Use ↑↓ to move, Enter to pick, Esc to close. A picked skill becomes a chip in the message; you can pick several skills for one message, and picking one again removes it.

**Local files**: use the paperclip, drag files into the composer, paste a screenshot with `⌘V`, or choose "Add local files" from the `/` menu. `⌘⇧U` is the file-picker shortcut. A file being read shows a spinner chip first, then turns into a thumbnail or file name. Supported images are PNG / JPEG / WebP / GIF / BMP / AVIF; text files include `.txt` / `.md` / `.json` / `.log` / `.csv` and common source files.

- Up to 6 attachments per message (at most 4 images and 4 text files); images are compressed before sending, and each text file is capped at 32 KiB
- You can send an image with no text, or a skill with no task description yet
- Attachments and `@` references belong to the user message they were sent with and never drift to another turn. The left-to-right order of chips in the text is the order the model sees; nothing is reordered by read speed or type
- Full attachment payloads are kept only for the latest 3 user messages; older ones are replaced with placeholders so the session file cannot grow without bound. Placeholders keep the file name, type and position in the message
- If the model does not support images (some OpenAI-compatible endpoints), a conversation containing images fails explicitly instead of silently dropping them

**Context usage**: the small ring left of Send estimates how much of the model's context window is in use (turns yellow at 70%, red at 90%). The estimate anchors on the latest server-reported `usage` and adds later messages plus the current draft; hover it (or focus it with Tab) to expand a detail card with the server reading, messages added since, the current draft (text/files/references), remaining or excess tokens, the model and window, and the estimation rules. The window comes from "manual setting > built-in model catalog > 128k fallback" and can be overridden under **Settings → AI assistant → Context window**.

**Toolbar**: `@`, paperclip and `/` sit on the left; the right side holds the session auto-approve status, context ring, model chip and Send. On narrow windows the text labels collapse first, keeping the icons and the usage ring.

Each assistant reply shows its **finish time** and **whole-run duration** (including tool calls and approval waits), plus **copy** and **create branch** buttons. User messages also have a copy button. Copying includes only the message text — no thinking or tool output.

**Selection**: the "Select" button at the top right enters selection mode. Tick several user messages/assistant replies, then batch **copy** them or **export** them as a Markdown file (with role, time, duration and attachment names). Press `Esc` to exit.

**Branches**: the branch icon under an assistant reply creates a new chat from that reply, copying only that node and the context before it. Continuing in the new chat does not affect the original. Branching is unavailable while the current chat is generating or the target reply has not finished.

### Connecting external agents (MCP)

"AI assistant → toolbar **Connect MCP**" offers two forms:

| Form | Description |
|---|---|
| **stdio** | The `launcher-mcp` command (an entry point bundled in the app). Hit **Install to PATH** once and you can mount it by name alone, e.g. `claude mcp add launcher -- launcher-mcp`; installing is optional — the dialog always shows a copyable full-path command |
| **HTTP** | `http://127.0.0.1:7788/mcp`, available while the app runs, no extra process needed |

The top of the dialog shows the real state of the PATH link (installed / not installed / dangling / pointing at another copy); hit "Repair link" when it's out of sync.

---

## 9. Settings reference

| Group | Key | What it does |
|---|---|---|
| **General** | Theme | Dark / Light / Follow system |
| | Language | Simplified Chinese / English (takes effect immediately) |
| | Launch at login | Adds this app itself to your login items (on by default) |
| | Keep in menu bar when window closes | Closing the window doesn't quit; click the Dock or menu bar icon to bring it back |
| | Show menu bar icon / Show Dock icon | The two entry points can each be turned off |
| | Menu bar badge | Shows the number of running tasks next to the menu bar icon |
| **Launchd engine** | FSEvents directory watching | Auto-refresh the list when external tools add/remove plists (turn off for manual refresh only) |
| | Command timeout | Upper bound for waiting on `launchctl` / `kill`; raise it on slow machines or with many tasks |
| | Scheduled task log retention | Log segments older than this are cleaned up automatically (3 days by default) |
| | Agent log rotation threshold | User-scope Agent stdout/stderr under `~/Library/Logs/<Label>/` rotate with copytruncate above this size (Off / 5 / 10 / 25 / 50 MB) |
| | History files to keep | Keep `.1…N` after rotation; the oldest file is deleted |
| **Plist editor** | New task label prefix | Default Label prefix when creating an Agent (`com.user.` by default) |
| | XML indentation | Indentation used when saving/formatting plists (2 spaces / 4 spaces / Tab) |
| **Notebook** | Notes folder | Where notes live; blank uses the default, and it can point at an existing Obsidian vault |
| | Table style | Default border weight and colour in the preview (override one table with a `<!-- table: ... -->` comment directly above it) |
| | Quick note | Enable / shortcut (⌘⌥N by default) / folder (default `便签`) |
| | Sync | Mirror the notes folder to GitHub / GitLab / WebDAV / SMB / S3 — see [§6](#6-notebook) |
| **Security** | Quiet period | Don't ask again for this long after authorizing (aligned with macOS's ~5 minute authorization cache) |
| | Confirm dangerous actions | When off, deletes and similar stop asking twice (on by default) |
| **AI assistant** | Protocol / endpoint / key / model | See [§8](#8-ai-assistant) |
| | Runtime options | Tool-call limit, streaming, request timeout; MCP permission mode (read-only / full) |
| **About** | Version / architecture / install source | The "install source" decides which upgrade command the update check gives you |
| | Automatic update check | Runs at startup and every 10 minutes; a new version shows a banner in the bottom-right with Download or Later |
| **Login items** | — | Read-only explainer: how macOS login items relate to this app |

---

## 10. Permissions and security

**When the system authorization dialog appears** (app explains intent → native system dialog → you enter your password → the app continues):

- Reading/writing **system-level** files: `/Library/LaunchAgents`, `/Library/LaunchDaemons`, `/etc/crontab`
- Stopping or restarting processes that **belong to another user** (including root)

**The app never touches your password**: it goes only into macOS's native authorization dialog (the app neither reads nor stores it).

**Which operations really change your system** (all only after you click, and the UI says so):

| Operation | What changed | How to roll back |
|---|---|---|
| Create / save an Agent | Writes a `.plist` into the corresponding directory | **Delete** at the bottom of the drawer (or remove the file in Finder) |
| Start / stop / restart | Only launchd's runtime state | The opposite operation |
| Load at login | `launchctl`'s flag (across reboots) | Turn the switch off |
| Create / modify a scheduled task | Rewrites `crontab` (or `/etc/crontab`) | Delete in-app, or edit back with `crontab -e` |
| Kill / restart a port process | Terminates a real process | Restart relaunches with the recorded command line; some processes can only be restarted by relaunching their host app |
| Built-in AI write operations | Executed only after per-call confirmation on the authorization card | Same as above |
| External agent writes (MCP full) | Executed directly by the external agent, with no in-app per-call approval card | Same as above |

---

## 11. FAQ

**Q: I clicked "Start", why does the status change a few seconds later?**
`launchctl`'s state propagation has roughly a 2-second lag, and restarts (`kickstart -k`) are throttled by the system. The app refreshes automatically afterwards — just wait a moment.

**Q: The task shows "Stopped" but I can still see the process in `ps`?**
Two common cases: ① that process was started by you in a terminal and isn't managed by launchd (the app stopped launchd's copy); ② the task has `KeepAlive`, so killing it just gets it restarted immediately — to stop it, turn the policy off first or disable the task.

**Q: I edited a plist (or edited it elsewhere), why didn't the UI change?**
The list refreshes automatically; but **changes need a reload to take effect** — saving in the app reloads "tasks that were already loaded", while files edited by hand in Finder need a **Restart** on the card (or **Stop → Start**).

**Q: Does deleting a task delete its logs too?**
No. Deleting removes only that task; logs stay in the fixed directory and are cleaned up according to "Scheduled task log retention".

**Q: I hit "Stop" on a port service and the process came back?**
Something else is supervising it: an Agent with `KeepAlive`, an app's own auto-restart, or a Docker container (use the stop button in the Docker group, not kill).

**Q: Why can't I edit a Homebrew service's XML?**
It's managed by `brew services`; editing the file directly fights with brew's records. Use `brew services stop`, edit, then `start`.

**Q: If I quit this app, will my tasks keep running?**
Yes. Tasks belong to `launchd` / `cron`; the app is just their UI.

**Q: If I uninstall the app, will my tasks disappear?**
No. Uninstalling won't delete your plists or crontab entries (cleanup list in [docs/install.md](https://github.com/BeCrafter/Launcher/blob/main/docs/install.md)).

**Q: How do I send logs to someone for troubleshooting?**
Agent: drawer → **Log** tab → export (or hand over the file at `StandardOutPath`).
Scheduled task: log drawer → pick a segment → copy the body.

**Q: Will the AI send my information anywhere?**
Only conversations you start go to the model endpoint you configured; the app itself has no telemetry and no account system.

---

## 12. Where your data lives

| Path | Contents |
|---|---|
| `~/.config/launcher/config.json` | All settings (theme, language, timeouts, service aliases/overrides…) |
| `<notes folder>/便签/` | Quick notes as `.md` (the default folder; changeable in Settings) |
| `<notes folder>/日记/` | "Today's note" files, one per date (the default folder; changeable in Settings) |
| `<notes folder>/assets/` | Pasted / dropped images, audio, video and PDFs |
| `~/Library/Application Support/becrafter-launcher/` | AI sessions (`ai-sessions.json`) and the key file (`ai-keys.json`, encrypted via the system keychain) |
| `~/Library/Logs/BeCrafter-Launcher/cron/` | Scheduled task logs (split by hour) |
| `~/Library/LaunchAgents/`, `/Library/LaunchAgents/`, `/Library/LaunchDaemons/` | Your Agents (the app manages these files directly) |
| `crontab -l` / `/etc/crontab` | Your scheduled tasks (user-level / system-level) |

---

## 13. Glossary

| System term | In plain language |
|---|---|
| **launchd** | macOS's background task supervisor (starts and watches tasks at boot/login) |
| **LaunchAgent** | A launchd task belonging to a user (runs after login, has a graphical session) |
| **LaunchDaemon** | A system-level launchd task (runs at boot as root, no graphical session) |
| **plist** | A launchd task's configuration file (XML) |
| **Label** | A task's unique identifier and its "ID card"; renaming it is really a different task |
| **Load / unload** | `bootstrap` / `bootout`: hand a task to launchd / take it back |
| **Enable / disable** | `enable` / `disable`: the across-reboot "load automatically?" flag; `disable` **blocks** loading |
| **Run now** | `kickstart`: make an already-loaded task run once right now |
| **KeepAlive** | Restart the process whenever it exits (can be conditional, e.g. "only on crash", "not on clean exit") |
| **RunAtLoad** | Run once immediately when loaded |
| **StartInterval / StartCalendarInterval** | Run every N seconds / run by calendar (hour:minute, weekday) |
| **crontab** | The traditional scheduled-task table (read by the `cron` daemon) |
| **cron expression** | Five fields: `minute hour day month weekday`; `*` means any value |
| **lsof** | The "who has this port/file open" query tool — the data source for the Port services page |
| **PID** | Process ID |

---

## 14. Still stuck?

1. Check the FAQ above, and for install-related problems → [docs/install.md](https://github.com/BeCrafter/Launcher/blob/main/docs/install.md) (covers "damaged", architecture, upgrade channels, etc.)
2. Packaging and signing → the "Why does it say damaged" section of [docs/install.md](https://github.com/BeCrafter/Launcher/blob/main/docs/install.md)
3. When filing an issue, include: **app version** (Settings → About), macOS version, task name / port number, the relevant plist or the `crontab -l` line, and the raw log — with those it's usually a one-shot diagnosis

→ [File an issue](https://github.com/BeCrafter/Launcher/issues)
