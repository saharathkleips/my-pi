# Neovim integration ideas

Ideas to revisit later; none are planned or prioritized yet. The existing `nvim-jump` extension already opens file references from Pi replies in Neovim.

- **Send a selection to Pi:** Add a reference to selected lines to Pi's prompt, ready for a question or instruction.
- **Send the current file or location:** Add the current file and cursor line to the prompt with a shortcut.
- **Include diagnostics:** Send errors and warnings from Neovim's language server, with file locations, to help Pi investigate or fix them.
- **Review Pi's changes in Neovim:** Provide a convenient way to open a Git diff after Pi edits files, potentially using Neovim's existing diff capabilities.
- **Ask about the symbol under the cursor:** Add its name and location to a prompt for questions such as explaining a function or finding its callers.

If implementing an integration, prefer a narrowly scoped communication channel, consistent with `nvim-jump`'s jump-only socket, rather than exposing Neovim's general RPC interface.
