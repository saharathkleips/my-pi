import { spawn } from "node:child_process";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { codeBlocks, type CodeBlock } from "./blocks.ts";

const widget = "copy-block";
const visibleCount = 7;

function safeLabel(text: string) {
  return (
    stripTerminalSequences(text)
      // Remove untrusted terminal controls and bidi overrides from widget labels.
      // oxlint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function label(block: CodeBlock, index: number) {
  return `${index + 1} · ${safeLabel(block.language).slice(0, 40) || "text"} · ${safeLabel(block.preview).slice(0, 100) || "empty"}`;
}

async function copyText(text: string) {
  // OSC 52 reaches the local terminal in SSH sessions, without writing a remote clipboard.
  if (
    process.env.SSH_CONNECTION ||
    process.env.SSH_CLIENT ||
    process.env.MOSH_CONNECTION ||
    process.env.PI_CLIPBOARD_OSC52 === "1" ||
    process.platform !== "darwin"
  ) {
    const encoded = Buffer.from(text, "utf8").toString("base64");
    if (encoded.length > 100_000) throw new Error("Block exceeds the OSC 52 clipboard size limit");
    process.stdout.write(`\x1b]52;c;${encoded}\x07`);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    const timer = setTimeout(() => child.kill(), 5000);
    child.once("error", reject);
    child.stdin.on("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`pbcopy failed (${code ?? "terminated"})`));
    });
    child.stdin.end(text);
  });
}

export default function (pi: ExtensionAPI) {
  let blocks: CodeBlock[] = [];

  async function copy(ctx: ExtensionContext, block: CodeBlock, index: number) {
    try {
      await copyText(block.text);
      ctx.ui.notify(`Copied block ${index + 1} · ${safeLabel(block.language)}`, "info");
    } catch (error) {
      ctx.ui.notify(
        `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
  }

  async function pick(ctx: ExtensionContext, found: CodeBlock[]) {
    if (!found.length) return ctx.ui.notify("No fenced code blocks in the latest reply", "info");
    const labels = found.map(label);
    const choice = labels.length === 1 ? labels[0] : await ctx.ui.select("Copy code block", labels);
    const index = choice === undefined ? -1 : labels.indexOf(choice);
    if (index >= 0) await copy(ctx, found[index], index);
  }

  function refresh(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    blocks = [];
    ctx.ui.setWidget(widget, undefined);
    const latest = ctx.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (latest?.type !== "message" || latest.message.role !== "assistant") return;
    blocks = latest.message.content
      .filter((part) => part.type === "text")
      .flatMap((part) => codeBlocks(part.text));
    if (!blocks.length) return;
    const found = blocks;
    const visible = found.slice(0, visibleCount);
    ctx.ui.setWidget(widget, (_tui, theme) => {
      let widths: number[] = [];
      return {
        render(width: number) {
          const rows = [
            truncateToWidth(theme.fg("dim", "  Copy code block · /copy-block"), width),
            ...visible.map((block, index) =>
              truncateToWidth(`  ${theme.fg("accent", `[${label(block, index)}]`)}`, width),
            ),
          ];
          if (found.length > visibleCount)
            rows.push(
              truncateToWidth(
                `  ${theme.fg("accent", `[More blocks (${found.length - visibleCount})]`)}`,
                width,
              ),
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
          const index = event.y - 1;
          if (index < visible.length) void copy(ctx, found[index], index);
          else if (index === visible.length && found.length > visibleCount) void pick(ctx, found);
          else return;
          return { handled: true };
        },
      };
    });
  }

  pi.on("session_start", (_event, ctx) => refresh(ctx));
  pi.on("session_tree", (_event, ctx) => refresh(ctx));
  pi.on("agent_end", (_event, ctx) => refresh(ctx));
  pi.registerCommand("copy-block", {
    description: "Copy a fenced code block from the latest assistant reply",
    handler: async (_args, ctx) => {
      if (ctx.hasUI) await pick(ctx, blocks);
    },
  });
}
