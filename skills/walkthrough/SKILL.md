---
name: walkthrough
description: Guided Neovim-integrated code walkthrough of uncommitted changes or a specified git range, including targeted unchanged context, ordered as a conceptual narrative.
---

# Guided Code Walkthrough

Use this workflow when the user asks for a walkthrough of recent/uncommitted changes or a branch/commit range, so they understand **what** changed and **why** it is shaped that way without doing a full-service deep dive.

## 1. Gather the Diff & Context

1. **Inspect what changed:**
   - Default (uncommitted work): run `git status --short`, `git diff`, and `git diff --cached`. Also inspect untracked files that are part of the change.
   - If the user specified a commit/branch range (e.g. `main..HEAD` or `abc123..def456`): run `git diff --stat <range>` and `git diff <range>`.
2. **Pull in targeted unchanged context only:**
   - Read only the specific callers, interfaces/contracts, middleware, types, or sibling patterns that explain _why_ the new code is structured the way it is.
   - Do **not** tour the whole service or include boilerplate files unless they have a non-obvious contract.

## 2. Design the Narrative

1. **Order conceptually, not alphabetically:**
   - Start with the entry point, contract, or motivation (`context`), then walk through the core implementation (`change`), edge cases/invariants (`gotcha`), and verification (`test`).
   - Keep stops focused (usually 4–10 stops). Each stop should teach one clear idea.
2. **Assign kind badges:**
   - `context`: Unchanged code (caller, interface, middleware, sibling pattern) that explains _why_.
   - `change`: New or modified code implementing the feature/fix.
   - `gotcha`: Subtle invariant, ordering constraint, error-handling edge case, or non-obvious tradeoff.
   - `test`: Tests proving the behavior or edge cases.
3. **Add concise inline `annotations`:**
   - Attach `annotations: [{ line, text }]` to key lines inside a stop to highlight contracts, invariants, or gotchas directly above the code in Neovim. Keep each annotation to 1–2 short lines.
4. **Include a small ASCII diagram when helpful:**
   - If data or control crosses module/process/network boundaries, include a compact ASCII diagram in `summary` (and/or the relevant stop's `body`).

## 3. Push to Neovim & Summarize in Chat

1. Call the `walkthrough` tool with `action: "load"`, `title`, optional `summary`, and `stops`.
2. In your Pi chat reply, write only a brief 2–3 sentence summary of the goal and key takeaways, and invite follow-up questions. Do **not** repeat the stop list or file links in prose—the `walkthrough` tool already renders a clickable stop list in the transcript.
3. **Follow-ups & mid-tour edits:**
   - If the user asks a follow-up question that warrants showing more code, call `walkthrough` with `action: "append"` to add stops without losing their place.
   - If code is edited mid-walkthrough, call `walkthrough` with `action: "update"` to refresh affected stops.
   - When the user is done, call `walkthrough` with `action: "close"` (or they can close it from Neovim or the Pi widget).
