# Copy code block

The **Copy code block** widget lists fenced blocks from the latest assistant reply by number, language, and first non-empty line. Click a row in Pi fullscreen mode, or use `/copy-block` to choose with the keyboard. A single block is copied immediately; **More blocks** opens the picker when there are more than seven. The widget disappears when the latest reply has no complete fenced blocks. `/tree` navigation and session reload restore it for the current branch.

Copying preserves the contents and line endings between the fences, without the fences themselves. The initial version recognizes top-level backtick and tilde fences, not fences nested in lists or blockquotes.

On macOS, local sessions use `pbcopy`. Remote sessions and non-macOS sessions send OSC 52 to the terminal; this requires terminal (and, if used, multiplexer) clipboard support and permission. OSC 52 cannot confirm that the terminal accepted the copy, and blocks over 100,000 encoded bytes are rejected. Only copy content you trust before pasting or executing it.
