# Toolwindow

A [Herdr](https://herdr.dev) layout that puts IntelliJ-style tool windows around your terminals and agents: a Git branch button on top, a Git panel along the bottom, and Files, Changes and Android Devices on the right.

![Toolwindow](preview.png)

## What you get

- **Your agents and terminals** stay in the middle, with Herdr's own tabs
- **Sidebar** (left): each space is a card with its agents in it, and every agent shows its status and for how long. Agents that need you move to the top of their card, then come the ones working and the latest to finish, and a click on "needs you" opens the next one. Each card shows its branch and number of changed files. The + on a card starts a terminal, Claude Code or another installed agent in that space, or in a new worktree of its own. Right-click an agent to rename, pin, restart or close it. Agents idle for over an hour share one line. Fold the cards you don't need: they still say how many agents need you, work or are done
- **Git branch button** (top left): search, switch, create, merge and update branches
- **Git panel** (bottom): branch tree, commit graph, changed files, right-click menus, Log and Console tabs
- **Move a session to another space**: drag an agent onto another space's card, or right-click it and choose Move to Space. It keeps running and stays in its own folder; the sidebar names that folder when it isn't the space's. Works between spaces on the same machine.
- **Busy tabs hide instead of closing**: the − on the tab or pane of an agent or a running program leaves it running, listed as Hidden in the sidebar. Click it there to bring it back, or right-click it and choose Close to end it. A shell at its prompt, a file or a diff has an ×, which closes it. For the shortcuts to do the same, set `ctrl-shift-w` to `toolwindow-tabs.hide` and `ctrl-shift-x` to `toolwindow-tabs.hide-pane` in Herdr's `keys.json`
- **Right-click menus**: Cut, Copy and Paste in a terminal or Claude Code session, and Split Right, Split Down, Split and Move, Unsplit and Hide Other, All, Idle or Tabs to the Right on a tab
- **Icon strip** (right edge): opens and closes Files, Changes and Devices, with the Git panel's icon at the bottom
- **Changes** (right): pick files and commit, or shelve them. Shelves use the same `.idea/shelf` files as JetBrains IDEs
- **Files** (right): project tree with colored file icons
- **Diffs and editor** (main area): side by side or unified diffs, and an editor with preview that saves by itself
- **Devices** (right): start, stop and control Android emulators and phones

### Your agents, still in Herdr's terminal

Claude Code and other agents run in the main area as usual. The panels sit around them.

![A Claude Code session in the main area, the sidebar showing a project, three worktrees and their agents, with the Git panel below and the project tree on the right](images/agent-terminal.png)

### Git branch button on top

![The branch button at the top left with its menu open: commit, push, new branch, new worktree and the list of branches](images/branch-button.png)

### Git panel, diff and files

![The Git panel along the bottom, with a side by side diff above it and the project tree on the right](images/git.png)

### Devices panel with a running emulator

![The Devices panel on the right, showing a running Android emulator beside a diff](images/devices.png)

## Before you install

These mods are not passive decoration. They:

- run `git` in your projects, including commands that change things (commit, push, rebase, reset, delete branch) when you choose them
- run PowerShell, `cmd`, Explorer, `sh`, `mkdir` and `rm` (on a Mac also `mv`, `open` and `trash`), and the Android SDK's `adb` and `emulator`
- read and write files in your projects (editor, shelf) and save device screenshots to your Pictures folder
- read and write the clipboard when you copy, cut or paste
- connect to `adb` and running emulators on this computer. The mods themselves contact no other server; `git` uses your remotes

Tested on Windows 11 with Herdr 0.1.21. On macOS 26 the panels show, and the editor and the file actions are partly tested; commit, push, shelves and device control are not. Deleting files from the Files panel needs macOS 15 or newer. Linux is not tested, and the editor doesn't work there.
The Devices panel is tested with emulators, not yet with a real phone. A phone's picture will lag: Android takes about a second for each screenshot.

You need Git. The Devices panel also needs the Android SDK.

## Install

Open Herdr once, then in PowerShell:

```powershell
git clone https://github.com/setyoadiw/herdr-toolwindow.git
cd herdr-toolwindow
powershell -ExecutionPolicy Bypass -File install.ps1
```

On a Mac, in Terminal:

```sh
git clone https://github.com/setyoadiw/herdr-toolwindow.git
cd herdr-toolwindow
for m in mods/toolwindow-*; do mkdir -p ~/.config/herdr-app/$m && cp $m/mod.json ~/.config/herdr-app/$m/; done
cp -R mods/toolwindow-* ~/.config/herdr-app/mods/
cp layouts/toolwindow.* ~/.config/herdr-app/layouts/
```

`Ctrl+Shift+L` (`Cmd+Shift+L` on a Mac) switches between layouts. Your other layouts stay as they are.

To remove it, switch to another layout, then delete `layouts/toolwindow.json` and the `mods/toolwindow-*` folders from `~/.config/herdr-app`.

## License

[Apache License 2.0](LICENSE). It includes work from Herdr, IntelliJ IDEA Community, Lucide and Simple Icons: see [NOTICE](NOTICE).

Not affiliated with or endorsed by JetBrains, Google or Herdr.
