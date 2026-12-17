import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { discover, projectRoot, request } from "./nvim-bridge/client.ts";

const entry = "nvim-jump";
type Target = { path: string; line?: number; label?: string };
type Data = { messageId?: string; project: string; targets: Target[] };

function displayParts(project: string, { path, line, label }: Target) {
  const file = basename(path);
  const location = line === undefined ? file : `${file}:${line}`;
  const dir = dirname(path);
  return {
    title: !label || label === location ? location : `${label} · ${location}`,
    directory: inside(project, path) ? relative(project, dir) : dir,
  };
}

function linkLabel(text: string) {
  return (
    stripTerminalSequences(text)
      .replace(/(`+)([^`]+)\1/g, "$2")
      .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*/g, (_, bold, italic) => bold ?? italic)
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
      .replace(/\s+/g, " ")
      .trim() || undefined
  );
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}

async function references(text: string, cwd: string, root: string) {
  const result = new Map<string, Target>();
  const tmp = await realpath("/tmp").catch(() => undefined);
  const allowed = (path: string) => inside(root, path) || (tmp !== undefined && inside(tmp, path));
  // Accept file-only destinations in Markdown links, but not arbitrary words in prose.
  const links =
    /(?<!!)\[([^\]\n]+)\]\((?:<([^<>\n]+)>|([^\s<>()]+))\)|(?:^|[\s(`"'<>])([^\s`"'<>()[\]#]+#L[1-9]\d*(?:-L[1-9]\d*)?)(?=$|[\s`"'<>),.;:\]])/g;
  for (const [, linkText, angle, markdown, bare] of text.matchAll(links)) {
    const [ref, fragment, ...rest] = (angle ?? markdown ?? bare).split("#");
    const anchor = fragment?.match(/^L([1-9]\d*)(?:-L[1-9]\d*)?$/);
    if (!ref || rest.length || (fragment !== undefined && !anchor)) continue;
    const line = anchor ? Number(anchor[1]) : undefined;
    if (
      (line !== undefined && line > 2147483647) ||
      /^[a-z][a-z+.-]*:/i.test(ref) ||
      ref.startsWith("//")
    )
      continue;
    const candidates = ref.startsWith("/")
      ? [ref, resolve(root, `.${ref}`)]
      : [resolve(cwd, ref), resolve(root, ref)];
    for (const candidate of candidates) {
      if (!allowed(candidate) && !inside("/tmp", candidate)) continue;
      const path = await realpath(candidate).catch(() => undefined);
      if (
        !path ||
        /\p{Cc}/u.test(path) ||
        !allowed(path) ||
        !(await stat(path).catch(() => undefined))?.isFile()
      )
        continue;
      const key = `${path}\0${line ?? ""}`;
      const label = linkText ? linkLabel(linkText) : undefined;
      const existing = result.get(key);
      if (!existing || (!existing.label && label)) result.set(key, { path, line, label });
      break;
    }
  }
  return [...result.values()];
}

async function jump(root: string, { path, line }: Target) {
  for (const instance of await discover("jump", root)) {
    const reply = await request("jump", instance, { path, line });
    if (reply === undefined) continue;
    if (reply === "ok") return;
    throw new Error("Neovim refused the jump (file unavailable or editor busy)");
  }
  throw new Error("No live Neovim with Pi jump enabled is open for this project");
}

export default function (pi: ExtensionAPI) {
  let lastCtx: ExtensionContext | undefined;

  async function open(ctx: ExtensionContext, project: string, target: Target) {
    try {
      await jump(project, target);
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : "Neovim jump failed", "error");
    }
  }

  async function find(ctx: ExtensionContext) {
    const branch = ctx.sessionManager.getBranch();
    const latest = branch.findLast((e) => e.type === "message" && e.message.role === "assistant");
    if (latest?.type !== "message" || latest.message.role !== "assistant") return;
    const alreadyEmbedded = branch.some(
      (e) =>
        e.type === "custom" &&
        e.customType === entry &&
        (e.data as Partial<Data> | undefined)?.messageId === latest.id,
    );
    if (alreadyEmbedded) return;
    const cwd = await realpath(ctx.cwd);
    const project = await projectRoot(cwd);
    const found = await references(
      latest.message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n"),
      cwd,
      project,
    );
    return { messageId: latest.id, project, found };
  }

  pi.registerEntryRenderer(entry, (e, _options, theme) => {
    const { project, targets } = e.data as Data;
    let widths: number[] = [];
    return {
      render(width: number) {
        const rows = [
          truncateToWidth(theme.fg("dim", "  Open in Neovim"), width),
          ...targets.map((target) => {
            const { title, directory } = displayParts(project, target);
            return truncateToWidth(
              `  ${theme.fg("accent", `[${title}]`)}${directory ? `  ${theme.fg("dim", directory)}` : ""}`,
              width,
            );
          }),
        ];
        widths = rows.map(visibleWidth);
        return rows;
      },
      invalidate() {},
      handleMouse(event: { type: string; button: string; x: number; y: number }) {
        const ctx = lastCtx;
        if (
          !ctx ||
          event.type !== "click" ||
          event.button !== "left" ||
          event.y < 1 ||
          event.x < 2 ||
          event.x >= (widths[event.y] ?? 0)
        )
          return;
        const target = targets[event.y - 1];
        if (!target) return;
        void open(ctx, project, target);
        return { handled: true };
      },
    };
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (!ctx.hasUI) return;
    return {
      systemPrompt:
        event.systemPrompt +
        "\n\nWhen pointing the user to a project file, prefer a project-relative Markdown link, e.g. [label](path/to/file.ts). Add a #L123 fragment if you know the relevant line. Link the first useful mention; no need to link repeats or guess line numbers.",
    };
  });

  pi.on("session_start", (_event, ctx) => {
    lastCtx = ctx;
  });
  pi.on("session_tree", (_event, ctx) => {
    lastCtx = ctx;
  });
  pi.on("session_shutdown", () => {
    lastCtx = undefined;
  });
  pi.on("agent_before_settle", async (event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    const result = await find(ctx);
    if (!result?.found.length) return;
    const data: Data = {
      messageId: result.messageId,
      project: result.project,
      targets: result.found,
    };
    // TUI-only transcript entry: persisted, never sent to the model.
    return {
      entries: [...event.entries, { type: "custom", customType: entry, data }],
    };
  });
}
