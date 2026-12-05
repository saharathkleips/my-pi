import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const widget = "nvim-jump";
const visibleRefs = 7;
type Target = { path: string; line?: number; label?: string };

function displayParts(project: string, { path, line, label }: Target) {
  const file = basename(path);
  const location = line === undefined ? file : `${file}:${line}`;
  return {
    title: !label || label === location ? location : `${label} · ${location}`,
    directory: relative(project, dirname(path)),
  };
}

function linkLabel(text: string) {
  return (
    stripTerminalSequences(text)
      .replace(/(`+)([^`]+)\1/g, "$2")
      .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*/g, (_, bold, italic) => bold ?? italic)
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || undefined
  );
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}

async function projectRoot(cwd: string) {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (await stat(join(dir, ".git")).catch(() => undefined)) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}

async function references(text: string, cwd: string, root: string) {
  const result = new Map<string, Target>();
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
      if (!inside(root, candidate)) continue;
      const path = await realpath(candidate).catch(() => undefined);
      if (
        !path ||
        /[\x00-\x1f\x7f-\x9f]/.test(path) ||
        !inside(root, path) ||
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

function requestJump(socket: string, target: Target): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = createConnection(socket);
    const timer = setTimeout(() => client.destroy(new Error("Neovim did not answer")), 2500);
    let reply = "";
    client.on("error", reject);
    client.once("close", () => {
      clearTimeout(timer);
      reject(new Error("Neovim closed the jump connection"));
    });
    client.once("connect", () =>
      client.write(`${JSON.stringify({ path: target.path, line: target.line })}\n`),
    );
    client.setEncoding("utf8");
    client.on("data", (chunk) => {
      reply += chunk;
      const newline = reply.indexOf("\n");
      if (newline === -1 && reply.length < 256) return;
      if (reply.slice(0, newline) === "ok") resolve();
      else reject(new Error("Neovim refused the jump (file unavailable or editor busy)"));
      client.destroy();
    });
  });
}

async function jump(root: string, target: Target) {
  const dir = process.env.PI_NVIM_JUMP_DIR || join(homedir(), ".pi", "nvim-jump");
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const instances = [];
  for (const name of names) {
    if (!/^\d+-\d+\.json$/.test(name)) continue;
    const file = join(dir, name);
    try {
      const meta = await stat(file, { bigint: true });
      if (!meta.isFile() || meta.size > 8192n) continue;
      const record = JSON.parse(await readFile(file, "utf8")) as { root?: string };
      if (record.root === root) {
        instances.push({
          socket: join(dir, name.replace(/\.json$/, ".sock")),
          focused: meta.mtimeNs,
        });
      }
    } catch {
      // An instance may exit or replace its record while we are reading it.
    }
  }
  instances.sort((a, b) => (a.focused > b.focused ? -1 : a.focused < b.focused ? 1 : 0));
  for (const { socket } of instances) {
    try {
      return await requestJump(socket, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        throw new Error(
          `Cannot connect to Neovim. In nono, grant --allow-unix-socket-dir "${dir}".`,
        );
      }
      if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
    }
  }
  throw new Error("No live Neovim with Pi jump enabled is open for this project");
}

export default function (pi: ExtensionAPI) {
  let targets: Target[] = [];
  let root = "";
  let revision = 0;

  async function open(ctx: ExtensionContext, project: string, target: Target) {
    try {
      await jump(project, target);
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : "Neovim jump failed", "error");
    }
  }

  async function pick(ctx: ExtensionContext, project: string, found: Target[]) {
    if (!found.length)
      return ctx.ui.notify("No project file references in the latest reply", "info");
    const labels = found.map((target) => {
      const { title, directory } = displayParts(project, target);
      return directory ? `${title} · ${directory}` : title;
    });
    const choice = labels.length === 1 ? labels[0] : await ctx.ui.select("Open in Neovim", labels);
    const target = choice && found[labels.indexOf(choice)];
    if (target) await open(ctx, project, target);
  }

  async function refresh(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    const current = ++revision;
    targets = [];
    ctx.ui.setWidget(widget, undefined);
    const latest = ctx.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (latest?.type !== "message" || latest.message.role !== "assistant") return;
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
    if (current !== revision || !found.length) return;
    targets = found;
    root = project;
    const visible = found.slice(0, visibleRefs);
    const more = found.slice(visibleRefs);
    ctx.ui.setWidget(widget, (_tui, theme) => {
      let widths: number[] = [];
      return {
        render(width: number) {
          const rows = [
            truncateToWidth(theme.fg("dim", "  Open in Neovim · /nvim-jump"), width),
            ...visible.map((target) => {
              const { title, directory } = displayParts(project, target);
              return truncateToWidth(
                `  ${theme.fg("accent", `[${title}]`)}${directory ? `  ${theme.fg("dim", directory)}` : ""}`,
                width,
              );
            }),
          ];
          if (more.length)
            rows.push(
              truncateToWidth(`  ${theme.fg("accent", `[More files (${more.length})]`)}`, width),
            );
          widths = rows.map(visibleWidth);
          return rows;
        },
        invalidate() {},
        handleMouse(event: { type: string; button: string; x: number; y: number }) {
          if (
            event.type !== "click" ||
            event.button !== "left" ||
            event.y < 1 ||
            event.x < 2 ||
            event.x >= (widths[event.y] ?? 0)
          )
            return;
          const target = visible[event.y - 1];
          if (target) void open(ctx, project, target);
          else if (more.length && event.y === visible.length + 1) void pick(ctx, project, more);
          else return;
          return { handled: true };
        },
      };
    });
  }

  pi.on("session_start", (_event, ctx) => refresh(ctx));
  pi.on("session_tree", (_event, ctx) => refresh(ctx));
  pi.on("agent_end", (_event, ctx) => refresh(ctx));
  pi.registerCommand("nvim-jump", {
    description: "Open a file reference from the latest reply in Neovim",
    handler: (_args, ctx) => pick(ctx, root, targets),
  });
}
