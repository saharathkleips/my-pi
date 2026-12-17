# Tab status

Updates the terminal tab title with the current session name, repository, and agent state:

- **Idle:** `<session> · <repo>` (or `<repo>` when unnamed)
- **Working:** `⠋ <session> · <repo>` (animated braille spinner)
- **Done (while tab is unfocused):** `✓ <session> · <repo>` — clears automatically when you switch back to the tab

Use Pi's built-in `/name <label>` command (for example, `/name PAY-1234`) to label a tab. The name persists with the session and is preserved across state changes.

Focus tracking uses standard terminal focus reporting (`DECSET 1004`), which Ghostty supports out of the box without desktop notifications, sounds, or Dock bounces.
