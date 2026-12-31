# Toolwindow

IntelliJ-style tool windows around your terminals in Herdr: a Git branch button at the top left to switch, create and merge branches, a full-width Git panel along the bottom, and Files, Changes and Android Devices on the right. Diffs and files open as tabs in the main area.

![Toolwindow](preview.png)

## What you see

- **Tabs and terminals** as in Herdr's `main` layout.
- **Sidebar:** one list in place of Spaces and Agents. Each space is a card: a letter tile in the space's color, its name, number of agents, a + with a menu to start a terminal or any installed agent in that space's folder (with "In a new worktree" ticked, Herdr's worktree window asks for a branch first), and an arrow to fold it, then a line with branch, ahead/behind and changed files. A folded card adds a line such as "1 needs you · 2 working". Under it, at least 42px per agent: icon with a status dot, title on up to two lines, then status and time ("Working · 3m"). Agents are ordered by activity, not by tab: those that need you, pinned ones, working ones, then the latest to finish. Those that need you have a red tint, and their card has a red edge; else the space in use has an edge in its color. "2 need you" beside the heading opens the next one.
- **Top row, 46px:** a branch button (160px) with the current branch and a chevron, then the tabs, then `Files`, `Changes` and `Devices` buttons.
- **Right panel, 368px, 280 to 900px:** one of three views.
  - *Files:* the project as a tree, folders first, with colored 16px file icons.
  - *Changes:* `Commit` and `Shelf` tabs. Commit has changed and unversioned files with checkboxes, an Amend box, a message field, `Commit` and `Commit and Push…`.
  - *Devices:* a Device Manager table (name, API, type, start or stop, more), and under it the screen of the picked device with power, volume, rotate, back, home, overview and screenshot buttons.
- **Git panel, 420px, 160 to 800px, full width under main area and right panel:** `Log` and `Console` tabs, `Fetch`, `Pull` and `Push`. Log has a strip of buttons, a branch tree, the commit graph with labels, author and date, and the changed files of the picked commit over its message.

## How it behaves

- The branch button opens a popup: search, Update, Commit, Push, New Branch, New Worktree, and every branch with its own actions.
- Double-click a changed file for a diff in a tab, side by side or unified. Double-click a file in Files for an editor that saves by itself; Markdown and other previewable files can show the editor, both, or the preview.
- Right-click commits, branches and files for their actions. Actions that lose work ask first.
- Shelves are read and written in `.idea/shelf`, the format JetBrains IDEs use.
- On a device's screen a click taps, a drag moves the finger live, the wheel scrolls, and typed text goes to the device. The picture stops while the panel is hidden.
- The Git panel is hidden in spaces without Git.
- Click a space or an agent to open it. Drag a space to move it, right-click it for its menu, hover an agent to pin it to the top of its space.
- Agent statuses mean the same as in `main`. A folded space shows `!` when one of its agents needs you and a dot when one is done, and the heading counts the agents that need you.

## Built from

- `layouts/toolwindow.json`: Herdr 0.1.21's `main`, with blocks `branch-bar`, `git-dock` and `devices` added, `agents` removed, the sidebar showing `toolwindow-side`, and the `files` and `changes` blocks showing `toolwindow-git`.
- `mods/toolwindow-git`: every Git, file, diff and editor view. Its `view` prop picks one: `branch`, `dock`, `project` or `commit`; without it, it's the Git panel in a tab. Runs `git`, PowerShell, `cmd` and `sh`, and on a Mac `open` and `trash`.
- `mods/toolwindow-devices`: the Devices panel. Talks to adb's server on 127.0.0.1:5037, to an emulator's gRPC port for pictures and its console port for touch, and runs `emulator`, `adb`, PowerShell and Explorer.
- `mods/toolwindow-tabs`: Herdr's `sheet-tabs` with the icon strip at the right edge, a Devices button for layouts without the strip, and the command `toolwindow-tabs.devices`.
- `mods/toolwindow-menu`: Herdr's `menu` with Cut, Copy and Paste for terminals and the split items for tabs. The layout's `terminal_menu` names it, and `toolwindow-tabs` opens it for tabs.
- `mods/toolwindow-side`: Herdr's `sheet-side` with the agents inside their space's card.
- `mods/toolwindow-pane`: Herdr's `sheet-pane` pane header, with a − that hides an agent or a running program in place of the x that ends it. Tabs do the same; a shell at its prompt (`program.shell`), a file or a diff has an ×.
- Hiding uses `tab.settle`: `toolwindow-tabs` leaves settled tabs out, and `toolwindow-side` lists the ones without an agent as "Hidden" rows. A tab of only files or diffs closes. A split pane goes to a hidden tab of its own.
- Shipped mods it uses: icons from `workspace-chrome` and `pane`.

## Watch out

- `fs.writeFile` ignores where a part of a `Uint8Array` starts: copy with `slice`, not `subarray`, or pictures are saved broken and show black.
- An image is blank while it loads, and Herdr doesn't say when it's done. Give each picture a new file, stack it on those of the last 0.6 seconds and one older, then delete the rest.
- Device pictures belong in `data/toolwindow-devices`, not under `mods`: Herdr loads what is saved there a second time, and the older picture that shows meanwhile flickers.
- The sidebar scrolls to its direct children, so a card is drawn row by row: only its first and last rows have round corners.
- Two or more agents idle for over an hour share a line such as "3 idle" at the end of their card; a click shows them. Not the pinned ones, nor the one in use while folded.
- Right-click on an agent: Rename, Pin, Restart, Close. Herdr has no restart: open a new tab with the agent's `run` from `knownAgents()`, and end the old one once the new one is live. Claude Code gets `--resume <id>` only if that conversation is saved under `~/.claude/projects`. The id is in the terminal's label `claude-resume.session` if a hook writes it, else in how it was started.
- Text can't be measured and there is no line limit with an ellipsis: titles are cut for two lines by the usual letter width.
- Changed files are counted when a repository's Git folder changes, an agent's turn ends or after a minute. While the Git panel watches a repository, the sidebar reads that answer from `globalThis.gitConsole.repo` and runs nothing.
- Sizes are in points. A Mac's screen has two pixels for each, so ask the emulator for twice as many or the picture is blurry.
- Reading from a quiet socket gives up after 30 seconds. Treat that as normal and ask again.
- A click event has no position; use the window's mouse position to place a menu.
- Android takes 0.7 to 2 seconds for one screenshot, so a phone's picture lags. An emulator's stream reaches about 27 pictures a second.
- Herdr's `writeTextFile` replaces read-only files on a Mac without a word: the editor checks first.
- Tested on Windows 11, partly on macOS 26, and not with a real phone. The editor works on Windows and macOS only.

## Done when

- `herdr-app check` passes for all four mods.
- `layout.switch {name: "toolwindow"}` shows the spaces as cards with their agents, the branch button, the three buttons on the right and, in a Git project, the Git panel with its graph.
- Double-clicking a file opens the editor in a tab, and double-clicking a changed file opens its diff.
- A click on an emulator's screen opens the app under it, and the picture never flashes black while dragging.
