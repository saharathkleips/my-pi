# Neovim jump

With the `dotfiles.pi_jump` Neovim hook running, Pi adds an **Open in Neovim** widget above the prompt when the latest assistant reply cites existing project files as `path#L123` or as Markdown links without a line number. Left-click a row in Pi fullscreen mode, use **More files** for additional matches, or use `/nvim-jump` from the keyboard. Rows show the original link text first, then the filename and line, then the project-relative directory. Original links are unchanged. In interactive sessions, the extension gives Pi a short reminder to link useful file references and include a line number when known.

The extension looks up live Neovim instances at click time, picking the most recently focused one in the same Git worktree (or launch directory outside Git). Focus a different Neovim and click again to change the target. The jump does not move terminal focus.

Load with `pi -e ~/dev/my-pi/extensions/nvim-jump.ts` if `my-pi` is not already loaded. This uses the jump-only socket directory `~/.pi/nvim-jump`; both processes must run on the same host. Under nono, add `--allow-unix-socket-dir "$HOME/.pi/nvim-jump"` to `nono run` (before `--`). Do not grant access to Neovim's general RPC sockets. For an isolated test, set `PI_NVIM_JUMP_DIR` to the same private absolute directory for both processes.
