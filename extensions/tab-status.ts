import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ENABLE_FOCUS = "\x1b[?1004h";
const DISABLE_FOCUS = "\x1b[?1004l";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

type State = "idle" | "working" | "done";

export default function (pi: ExtensionAPI) {
  let state: State = "idle";
  let focused = true;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stdinListener: ((chunk: Buffer | string) => void) | undefined;
  let focusEnabled = false;
  let lastCtx: ExtensionContext | undefined;

  function baseTitle(ctx: ExtensionContext) {
    const repo = basename(ctx.cwd) || ctx.cwd;
    const session = pi.getSessionName()?.trim();
    return session ? `${session} · ${repo}` : repo;
  }

  function renderTitle(ctx: ExtensionContext) {
    const base = baseTitle(ctx);
    if (state === "working") {
      ctx.ui.setTitle(`${FRAMES[frame % FRAMES.length]} ${base}`);
    } else if (state === "done") {
      ctx.ui.setTitle(`✓ ${base}`);
    } else {
      ctx.ui.setTitle(base);
    }
  }

  function stopSpinner() {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    frame = 0;
  }

  function startSpinner(ctx: ExtensionContext) {
    stopSpinner();
    state = "working";
    renderTitle(ctx);
    timer = setInterval(() => {
      frame = (frame + 1) % FRAMES.length;
      if (lastCtx) renderTitle(lastCtx);
    }, 80);
  }

  function teardownFocus(disableTerminalMode: boolean) {
    if (stdinListener) {
      process.stdin.off("data", stdinListener);
      stdinListener = undefined;
    }
    if (disableTerminalMode && focusEnabled) {
      process.stdout.write(DISABLE_FOCUS);
      focusEnabled = false;
    }
  }

  function setupFocus(ctx: ExtensionContext) {
    teardownFocus(false);
    if (!ctx.hasUI || !process.stdout.isTTY) return;
    process.stdout.write(ENABLE_FOCUS);
    focusEnabled = true;
    // Observe raw stdin passively: Pi's fullscreen TUI consumes DECSET 1004 focus
    // reports before ctx.ui.onTerminalInput listeners run.
    stdinListener = (chunk) => {
      const data = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const lastIn = data.lastIndexOf(FOCUS_IN);
      const lastOut = data.lastIndexOf(FOCUS_OUT);
      if (lastIn === -1 && lastOut === -1) return;
      if (lastIn > lastOut) {
        focused = true;
        if (state === "done" && lastCtx) {
          state = "idle";
          renderTitle(lastCtx);
        }
      } else {
        focused = false;
      }
    };
    process.stdin.on("data", stdinListener);
  }

  pi.on("session_start", (_event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    state = "idle";
    focused = true;
    setupFocus(ctx);
    renderTitle(ctx);
  });

  pi.on("session_info_changed", (_event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    // Defer so our title wins after Pi's built-in updateTerminalTitle().
    queueMicrotask(() => {
      if (lastCtx === ctx) renderTitle(ctx);
    });
  });

  pi.on("input", (_event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    if (state === "done") {
      state = "idle";
      renderTitle(ctx);
    }
  });

  pi.on("agent_start", (_event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    startSpinner(ctx);
  });

  pi.on("agent_settled", (_event, ctx) => {
    lastCtx = ctx;
    if (!ctx.hasUI) return;
    stopSpinner();
    state = focused ? "idle" : "done";
    renderTitle(ctx);
  });

  pi.on("session_shutdown", (event, ctx) => {
    stopSpinner();
    teardownFocus(event.reason === "quit");
    state = "idle";
    if (ctx.hasUI) renderTitle(ctx);
    lastCtx = undefined;
  });
}
