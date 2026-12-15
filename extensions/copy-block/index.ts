import { spawn } from "node:child_process";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { codeBlocks, type CodeBlock } from "./blocks.ts";

const entryType = "copy-block";

type BlockSummary = { language: string; preview: string };
type Data = { messageId: string; blocks: BlockSummary[] };

function safeLabel(text: string) {
  return (
    stripTerminalSequences(text)
      // Remove untrusted terminal controls and bidi overrides from labels.
      // oxlint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function label(block: BlockSummary, index: number) {
  return `${index + 1} · ${safeLabel(block.language).slice(0, 40) || "text"} · ${safeLabel(block.preview).slice(0, 100) || "empty"}`;
}

function extractBlocks(entry: SessionEntry | undefined): CodeBlock[] {
  if (entry?.type !== "message" || entry.message.role !== "assistant") return [];
  return entry.message.content
    .filter((part) => part.type === "text")
    .flatMap((part) => codeBlocks(part.text));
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
  let lastCtx: ExtensionContext | undefined;

  async function copy(ctx: ExtensionContext, messageId: string, index: number) {
    const block = extractBlocks(ctx.sessionManager.getEntry(messageId))[index];
    if (!block) {
      ctx.ui.notify("Code block is no longer available in this session", "error");
      return;
    }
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

  pi.registerEntryRenderer(entryType, (e, _options, theme) => {
    const { messageId, blocks } = e.data as Data;
    let widths: number[] = [];
    return {
      render(width: number) {
        const rows = [
          truncateToWidth(theme.fg("dim", "  Copy code block"), width),
          ...blocks.map((block, index) =>
            truncateToWidth(`  ${theme.fg("accent", `[${label(block, index)}]`)}`, width),
          ),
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
        const index = event.y - 1;
        if (index >= blocks.length) return;
        void copy(ctx, messageId, index);
        return { handled: true };
      },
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
  pi.on("agent_before_settle", (event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    const branch = ctx.sessionManager.getBranch();
    const latest = branch.findLast((e) => e.type === "message" && e.message.role === "assistant");
    if (!latest) return;
    const alreadyEmbedded = branch.some(
      (e) =>
        e.type === "custom" &&
        e.customType === entryType &&
        (e.data as Partial<Data> | undefined)?.messageId === latest.id,
    );
    if (alreadyEmbedded) return;
    const found = extractBlocks(latest);
    if (!found.length) return;
    const data: Data = {
      messageId: latest.id,
      blocks: found.map(({ language, preview }) => ({ language, preview })),
    };
    return {
      entries: [...event.entries, { type: "custom", customType: entryType, data }],
    };
  });
}
