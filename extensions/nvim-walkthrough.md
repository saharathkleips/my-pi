# Neovim Walkthrough

Guided, Neovim-integrated code walkthroughs for uncommitted changes or a git range. Pi builds a narrative tour (including targeted unchanged context that explains _why_ decisions were made) and pushes it to Neovim over a dedicated Unix socket.

## Features

- **Right vertical Markdown commentary pane** in Neovim showing tour title, progress (`2/5`), kind badge (`CONTEXT`, `CHANGE`, `GOTCHA`, `TEST`), explanation, and ASCII diagrams.
- **Active-stop highlighting & inline annotations**: Highlights `line..end_line` of the current stop and renders `virt_lines` annotations above key lines (ON by default, toggleable from either Neovim or Pi).
- **Bidirectional sync**: Step locally in Neovim with `]w` / `[w` or click `[◀ Prev]`, `[Next ▶]`, `[Annotations: ON/OFF]`, `[Stops ▾]`, and `[Close]` in Pi's pinned widget above the editor.
- **Session persistence**: Walkthrough state is saved in Pi's session via `pi.appendEntry()` (TUI-only, never sent to the model) and restored across turns and session reloads.
- **Mid-tour updates**: Ask follow-up questions to `append` new stops, or edit code and let Pi `update` stops in place.

## Neovim Setup

Copy [pi_walkthrough.lua](nvim-walkthrough/pi_walkthrough.lua) into your Neovim configuration (for example, `lua/dotfiles/pi_walkthrough.lua` in `~/dev/dotfiles`) and call `setup()` on startup:

```lua
require("dotfiles.pi_walkthrough").setup()
```

### Default Keymaps

- `]w` — Next stop
- `[w` — Previous stop
- `<leader>wo` — Reopen the last walkthrough
- `<leader>wa` — Toggle inline virtual-line annotations
- `<leader>wq` — Close walkthrough (clears split, highlights, and virtual lines)

### Highlight Groups

`pi_walkthrough.lua` defines default links you can override in your colorscheme:

- `PiWalkthroughRange` → `Visual`
- `PiWalkthroughAnnotation` → `DiagnosticVirtualTextInfo`
- `PiWalkthroughBadge` → `Title`

## Pi & `nono` Setup

Load the extension with `pi -e ~/dev/my-pi/extensions/nvim-walkthrough.ts` (or via your configured `my-pi` extensions directory) and invoke `/skill:walkthrough` or ask Pi for a walkthrough of your changes. Use `/walkthrough` (or `/walkthrough open|close|next|prev`) in Pi to reopen or control the current session's walkthrough at any time.

The bridge uses a dedicated walkthrough-only socket directory: `~/.pi/nvim-walkthrough` (override with `PI_NVIM_WALKTHROUGH_DIR` in both Pi and Neovim for isolated testing).

Under `nono`, grant access to the walkthrough socket directory only—never Neovim's general RPC sockets:

```bash
nono run --profile pi --allow-unix-socket-dir "$HOME/.pi/nvim-walkthrough" -- pi
```

## Protocol

- **Discovery**: Neovim writes `<pid>-<id>.json` (`{ "root": "<project_root>" }`) and listens on `<pid>-<id>.sock` inside `~/.pi/nvim-walkthrough`, updating the JSON file's mtime on `FocusGained`.
- **Requests** (newline-delimited JSON, up to 256 KiB): `load`, `append`, `update`, `close`, `next`, `prev`, `goto`, `toggle_annotations`.
- **Replies** (newline-delimited JSON): `{ "ok": true, "active": true, "index": 1, "total": 5, "annotations": true }` or `{ "error": "..." }`.
- **Path hygiene**: Both Pi and Neovim validate that every stop path resolves inside the worktree root.
