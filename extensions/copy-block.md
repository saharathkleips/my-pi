# Copy code block

After an assistant reply with complete fenced code blocks, Pi appends a **Copy code block** entry to the transcript listing every block by number, language, and first non-empty line. Left-click any row in Pi fullscreen mode to copy that block. The entry is TUI-only (never sent to the model) and stores only the message ID and row labels, re-reading the block text from the session entry on click. Blocks stay clickable as the conversation scrolls on, across `/tree` navigation, and after session reload.

Copying preserves the contents and line endings between the fences, without the fences themselves. Both top-level fences and fences nested in lists or blockquotes (backtick or tilde) are recognized.

On macOS, local sessions use `pbcopy`. Remote sessions and non-macOS sessions send OSC 52 to the terminal; this requires terminal (and, if used, multiplexer) clipboard support and permission. OSC 52 cannot confirm that the terminal accepted the copy, and blocks over 100,000 encoded bytes are rejected. Only copy content you trust before pasting or executing it.
