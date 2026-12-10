# my-pi

Personal Pi Coding Agent workflow repo for extensions, prompts, and skills.

## Host setup

Install Pi using your preferred installation method (see the [Pi documentation](https://github.com/earendil-works/pi-coding-agent)), then register this checkout once:

```sh
pi install /absolute/path/to/my-pi
pi list
```

Pi loads the conventional `extensions/`, `prompts/`, and `skills/` directories directly from the checkout, so edits take effect on reload or restart. Keep the checkout in place. This registers the package for your user, not just the current project; use `pi remove /absolute/path/to/my-pi` to unregister it. Local packages are not installed by Pi, so run `pnpm install --frozen-lockfile` in this checkout to install extension dependencies, including the Neovim extension's `pi-tui` dependency.

If you previously ran `setup.sh`, check `~/.pi/agent/extensions`, `prompts`, and `skills` for symlinks to this checkout. Remove only those old symlinks before registering the package, to avoid loading the same resources twice. Do not delete real directories or unrelated configuration.

Run Pi through your existing nono profile from whichever project you are working in. The sandbox must allow Pi to read this checkout and any other paths it needs. Containers remain useful for reproducible or isolated project environments, but are not required by this workflow.

## Session handoff

With Pi 1.6+, run `/handoff` to carry forward the current goal, use `/handoff <goal>` to redirect it, or ask the agent
for a handoff. Review the prompt, then press Enter to start a fresh session and send it.

In a child session, run `/handoff-return` to draft a report for its parent. Edit it if needed, then press Enter to switch
back and immediately send the report to the parent agent. Escape cancels without switching. Both sessions remain available
in `/resume`. The return command needs a saved parent session.

## Neovim

- [File jumps](extensions/nvim-jump.md) open Pi’s file references in Neovim.
- [Overseer](extensions/nvim-overseer.md) lets the agent manage dev servers, with launch approval in Neovim.

## Developing this repo

Install Node.js and pnpm, then from this checkout:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm format
pnpm typecheck
```

The workspace configuration applies a seven-day minimum release age, blocks exotic transitive dependencies and trust-level downgrades, and controls dependency build scripts. The root `prepare` script installs a Git pre-commit hook that runs lint and formatting fixes and stages tracked changes; inspect `package.json` before installing. These settings apply to this workspace, not automatically to other projects or global installs. Review dependency and lockfile changes; these safeguards and nono are not substitutes for trusting code you run.
