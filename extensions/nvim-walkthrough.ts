import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { discover, projectRoot, request } from "./nvim-bridge/client.ts";

const CHANNEL = "walkthrough";
const ENTRY_TYPE = "nvim-walkthrough";
const LIST_ENTRY_TYPE = "nvim-walkthrough-list";
const WIDGET_KEY = "nvim-walkthrough";
const REQUEST_LIMIT = 262144;
const REPLY_LIMIT = 8192;
const NO_EDITOR = "No live Neovim with the Pi walkthrough bridge is open for this worktree";

type StopKind = "context" | "change" | "gotcha" | "test";

type Annotation = {
  line: number;
  text: string;
};

type StopInput = {
  id?: string;
  kind: string;
  path: string;
  line: number;
  end_line?: number;
  title: string;
  body: string;
  annotations?: Annotation[];
};

type NormalizedStop = {
  id: string;
  kind: StopKind;
  path: string;
  line: number;
  end_line: number;
  title: string;
  body: string;
  annotations: Annotation[];
};

type WalkthroughState = {
  active: boolean;
  project: string;
  title: string;
  summary?: string;
  stops: NormalizedStop[];
  index: number;
  annotations: boolean;
};

type ListEntryData = {
  project: string;
  title: string;
  summary?: string;
  annotations?: boolean;
  stops: NormalizedStop[];
};

type NvimReply = {
  ok?: boolean;
  active?: boolean;
  error?: string;
  index?: number;
  total?: number;
  annotations?: boolean;
};

type Hitbox = {
  row: number;
  startX: number;
  endX: number;
  onClick: () => void;
};

const AnnotationSchema = Type.Object(
  {
    line: Type.Integer({ minimum: 1, description: "1-based line number in the file" }),
    text: Type.String({ minLength: 1, description: "Concise inline annotation text" }),
  },
  { additionalProperties: false },
);

const StopSchema = Type.Object(
  {
    id: Type.Optional(Type.String({ minLength: 1, description: "Optional stable stop ID" })),
    kind: Type.String({
      enum: ["context", "change", "gotcha", "test"],
      description: "Role of this stop in the narrative",
    }),
    path: Type.String({ minLength: 1, description: "Project-relative file path" }),
    line: Type.Integer({ minimum: 1, description: "1-based start line" }),
    end_line: Type.Optional(Type.Integer({ minimum: 1, description: "Optional 1-based end line" })),
    title: Type.String({ minLength: 1, description: "Short stop title" }),
    body: Type.String({ minLength: 1, description: "Markdown explanation for this stop" }),
    annotations: Type.Optional(
      Type.Array(AnnotationSchema, {
        description: "Optional inline virtual-line annotations for key lines in this stop",
      }),
    ),
  },
  { additionalProperties: false },
);

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !!rel && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}

function toPosixRelative(root: string, absPath: string): string {
  return relative(root, absPath).split("\\").join("/");
}

function normalizeKind(kind: string): StopKind {
  if (kind === "context" || kind === "change" || kind === "gotcha" || kind === "test") {
    return kind;
  }
  throw new Error(`Invalid walkthrough stop kind: ${kind}`);
}

async function normalizeStops(
  root: string,
  cwd: string,
  stops: StopInput[],
  startIndex = 1,
): Promise<NormalizedStop[]> {
  const normalized: NormalizedStop[] = [];
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const candidates = isAbsolute(stop.path)
      ? [stop.path]
      : [resolve(root, stop.path), resolve(cwd, stop.path)];

    let resolved: string | undefined;
    for (const candidate of candidates) {
      if (!inside(root, candidate)) continue;
      const real = await realpath(candidate).catch(() => undefined);
      if (!real || !inside(root, real)) continue;
      const info = await stat(real).catch(() => undefined);
      if (info?.isFile()) {
        resolved = real;
        break;
      }
    }

    if (!resolved) {
      throw new Error(`Walkthrough stop path is missing or outside project root: ${stop.path}`);
    }

    const endLine =
      stop.end_line !== undefined && stop.end_line >= stop.line ? stop.end_line : stop.line;

    normalized.push({
      id: stop.id ?? `stop-${startIndex + i}`,
      kind: normalizeKind(stop.kind),
      path: toPosixRelative(root, resolved),
      line: stop.line,
      end_line: endLine,
      title: stop.title,
      body: stop.body,
      annotations: (stop.annotations ?? []).map((a) => ({ line: a.line, text: a.text })),
    });
  }
  return normalized;
}

async function sendToNvim(root: string, payload: object, signal?: AbortSignal): Promise<NvimReply> {
  const instances = await discover(CHANNEL, root);
  for (const instance of instances) {
    const line = await request(CHANNEL, instance, payload, {
      signal,
      timeout: 4000,
      limit: REPLY_LIMIT,
      requestLimit: REQUEST_LIMIT,
    });
    if (line === undefined) continue;
    const reply = JSON.parse(line) as NvimReply;
    if (reply.error) throw new Error(reply.error);
    return reply;
  }
  throw new Error(NO_EDITOR);
}

function kindBadge(theme: Theme, kind: StopKind): string {
  const label = `[${kind.toUpperCase()}]`;
  switch (kind) {
    case "change":
      return theme.fg("accent", label);
    case "gotcha":
      return theme.fg("warning", label);
    case "test":
      return theme.fg("success", label);
    case "context":
    default:
      return theme.fg("muted", label);
  }
}

export default function (pi: ExtensionAPI) {
  let state: WalkthroughState | undefined;
  let stopsExpanded = false;
  let lastCtx: ExtensionContext | undefined;

  function persistState(next: WalkthroughState) {
    state = next;
    pi.appendEntry(ENTRY_TYPE, next);
  }

  function rebuildStateFromBranch(ctx: ExtensionContext) {
    const branch = ctx.sessionManager.getBranch();
    const latest = branch.findLast((e) => e.type === "custom" && e.customType === ENTRY_TYPE);
    if (latest?.type === "custom" && latest.data) {
      state = latest.data as WalkthroughState;
    } else {
      state = undefined;
    }
    stopsExpanded = false;
  }

  function updateWidget(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    if (!state || !state.active || state.stops.length === 0) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }

    ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
      let hitboxes: Hitbox[] = [];

      return {
        render(width: number): string[] {
          hitboxes = [];
          const current = state;
          if (!current || !current.active || current.stops.length === 0) return [];

          const idx = Math.max(1, Math.min(current.index, current.stops.length));
          const stop = current.stops[idx - 1];
          const progress = `${idx}/${current.stops.length}`;

          const header = truncateToWidth(
            `${theme.fg("accent", "Walkthrough")}: ${current.title}  ${theme.fg("dim", `(${progress})`)}  ${kindBadge(theme, stop.kind)} ${stop.title}`,
            width,
          );

          const buttons: Array<{
            label: string;
            color: "accent" | "muted" | "dim";
            onClick: () => void;
          }> = [
            {
              label: "[◀ Prev]",
              color: idx > 1 ? "accent" : "dim",
              onClick: () => void handleControl(ctx, "prev"),
            },
            {
              label: "[Next ▶]",
              color: idx < current.stops.length ? "accent" : "dim",
              onClick: () => void handleControl(ctx, "next"),
            },
            {
              label: `[Annotations: ${current.annotations ? "ON" : "OFF"}]`,
              color: current.annotations ? "accent" : "muted",
              onClick: () => void handleControl(ctx, "toggle_annotations"),
            },
            {
              label: stopsExpanded ? "[Stops ▴]" : "[Stops ▾]",
              color: "muted",
              onClick: () => {
                stopsExpanded = !stopsExpanded;
                tui.requestRender();
              },
            },
            {
              label: "[Close]",
              color: "dim",
              onClick: () => void handleControl(ctx, "close"),
            },
          ];

          let controlsLine = "  ";
          let cursorX = 2;
          for (let i = 0; i < buttons.length; i++) {
            const btn = buttons[i];
            const btnWidth = visibleWidth(btn.label);
            if (cursorX + btnWidth <= width) {
              hitboxes.push({
                row: 1,
                startX: cursorX,
                endX: cursorX + btnWidth,
                onClick: btn.onClick,
              });
            }
            controlsLine += theme.fg(btn.color, btn.label);
            cursorX += btnWidth;
            if (i < buttons.length - 1) {
              controlsLine += "  ";
              cursorX += 2;
            }
          }

          const rows = [header, truncateToWidth(controlsLine, width)];

          if (stopsExpanded) {
            for (let i = 0; i < current.stops.length; i++) {
              const s = current.stops[i];
              const rowIndex = rows.length;
              const num = i + 1;
              const marker = num === idx ? theme.fg("accent", "▸") : " ";
              const lineText = `  ${marker} ${theme.fg("dim", `${num}.`)} ${kindBadge(theme, s.kind)} ${s.title}  ${theme.fg("dim", `${s.path}:${s.line}`)}`;
              const rendered = truncateToWidth(lineText, width);
              hitboxes.push({
                row: rowIndex,
                startX: 2,
                endX: visibleWidth(rendered),
                onClick: () => void handleControl(ctx, "goto", num),
              });
              rows.push(rendered);
            }
          }

          return rows;
        },

        invalidate() {},

        handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
          if (event.type !== "click" || event.button !== "left") return undefined;
          const hit = hitboxes.find(
            (h) => h.row === event.y && event.x >= h.startX && event.x < h.endX,
          );
          if (!hit) return undefined;
          hit.onClick();
          return { handled: true };
        },
      };
    });
  }

  async function ensureNvimLoaded(current: WalkthroughState): Promise<NvimReply> {
    return sendToNvim(current.project, {
      root: current.project,
      action: "load",
      title: current.title,
      summary: current.summary,
      index: current.index,
      annotations: current.annotations,
      stops: current.stops,
    });
  }

  async function handleControl(
    ctx: ExtensionContext,
    action: "open" | "prev" | "next" | "goto" | "toggle_annotations" | "close",
    targetIndex?: number,
  ) {
    if (!state) return;
    if (!state.active && action !== "open" && action !== "goto") return;
    try {
      if (action === "open") {
        const reply = await ensureNvimLoaded(state);
        persistState({
          ...state,
          active: true,
          index: reply.index ?? state.index,
          annotations: reply.annotations ?? state.annotations,
        });
        updateWidget(ctx);
        return;
      }

      const payload =
        action === "goto"
          ? { root: state.project, action, index: targetIndex }
          : { root: state.project, action };

      let reply = await sendToNvim(state.project, payload);

      // If Neovim was restarted or the tour was closed, re-push the persisted tour first.
      if (reply.active === false && action !== "close") {
        await ensureNvimLoaded({
          ...state,
          index: action === "goto" && targetIndex ? targetIndex : state.index,
        });
        reply = await sendToNvim(state.project, payload);
      }

      if (action === "close") {
        persistState({ ...state, active: false });
      } else {
        persistState({
          ...state,
          active: true,
          index: reply.index ?? state.index,
          annotations: reply.annotations ?? state.annotations,
        });
      }
      updateWidget(ctx);
    } catch (error) {
      ctx.ui.notify(
        error instanceof Error ? error.message : "Walkthrough Neovim sync failed",
        "error",
      );
    }
  }

  async function openTourFromEntry(ctx: ExtensionContext, data: ListEntryData, stopIndex = 1) {
    try {
      const targetIndex = Math.max(1, Math.min(stopIndex, data.stops.length));
      const annotations = data.annotations ?? state?.annotations ?? true;
      const nextState: WalkthroughState = {
        active: true,
        project: data.project,
        title: data.title,
        summary: data.summary,
        stops: data.stops,
        index: targetIndex,
        annotations,
      };
      const reply = await ensureNvimLoaded(nextState);
      persistState({
        ...nextState,
        index: reply.index ?? targetIndex,
        annotations: reply.annotations ?? annotations,
      });
      updateWidget(ctx);
    } catch (error) {
      ctx.ui.notify(
        error instanceof Error ? error.message : "Walkthrough Neovim sync failed",
        "error",
      );
    }
  }

  pi.registerEntryRenderer(LIST_ENTRY_TYPE, (entry, _options, theme) => {
    const data = entry.data as ListEntryData;
    let widths: number[] = [];

    return {
      render(width: number) {
        const rows = [
          truncateToWidth(
            `  ${theme.fg("accent", `[Walkthrough: ${data.title}]`)}  ${theme.fg("dim", `(${data.stops.length} stops — click title or any stop to open)`)}`,
            width,
          ),
          ...data.stops.map((stop, i) =>
            truncateToWidth(
              `  ${theme.fg("dim", `${i + 1}.`)} ${kindBadge(theme, stop.kind)} ${theme.fg("accent", stop.title)}  ${theme.fg("dim", `${stop.path}:${stop.line}`)}`,
              width,
            ),
          ),
        ];
        widths = rows.map(visibleWidth);
        return rows;
      },
      invalidate() {},
      handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        const ctx = lastCtx;
        if (
          !ctx ||
          event.type !== "click" ||
          event.button !== "left" ||
          event.y < 0 ||
          event.x < 2 ||
          event.x >= (widths[event.y] ?? 0)
        ) {
          return undefined;
        }
        const stopIndex = event.y === 0 ? 1 : event.y;
        if (stopIndex < 1 || stopIndex > data.stops.length) return undefined;
        void openTourFromEntry(ctx, data, stopIndex);
        return { handled: true };
      },
    };
  });

  pi.registerTool({
    name: "walkthrough",
    label: "Walkthrough",
    description:
      "Load, append, update, or close a guided code walkthrough in Neovim for the current Git worktree. Displays a right vertical Markdown commentary pane, highlights the active stop's line range, and renders inline virtual-line annotations.",
    parameters: Type.Object(
      {
        action: Type.String({ enum: ["load", "append", "update", "close"] }),
        title: Type.Optional(
          Type.String({ minLength: 1, description: "Tour title (required for load)" }),
        ),
        summary: Type.Optional(
          Type.String({
            description: "Optional tour overview or ASCII diagram shown in the commentary pane",
          }),
        ),
        stops: Type.Optional(
          Type.Array(StopSchema, {
            minItems: 1,
            description: "Ordered narrative stops (required for load and append)",
          }),
        ),
        annotations: Type.Optional(
          Type.Boolean({
            description: "Whether inline virtual-line annotations start enabled (default true)",
          }),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_callId, { action, title, summary, stops, annotations }, signal, _onUpdate, ctx) {
      lastCtx = ctx;
      const cwd = await realpath(ctx.cwd);
      const root = await projectRoot(cwd);

      if (action === "close") {
        let warning = "";
        try {
          await sendToNvim(root, { root, action: "close" }, signal);
        } catch (error) {
          warning = ` (${error instanceof Error ? error.message : "Neovim not reachable"})`;
        }
        if (state) {
          persistState({ ...state, active: false });
        }
        updateWidget(ctx);
        return {
          content: [{ type: "text", text: `Walkthrough closed.${warning}` }],
          details: undefined,
        };
      }

      if (action === "load") {
        if (!title || !stops?.length) {
          throw new Error("walkthrough load requires both title and at least one stop");
        }
        const normalizedStops = await normalizeStops(root, cwd, stops, 1);
        const showAnnotations = annotations ?? true;
        const nextState: WalkthroughState = {
          active: true,
          project: root,
          title,
          summary,
          stops: normalizedStops,
          index: 1,
          annotations: showAnnotations,
        };

        const reply = await sendToNvim(
          root,
          {
            root,
            action: "load",
            title: nextState.title,
            summary: nextState.summary,
            index: 1,
            annotations: showAnnotations,
            stops: normalizedStops,
          },
          signal,
        );

        nextState.index = reply.index ?? 1;
        nextState.annotations = reply.annotations ?? showAnnotations;
        persistState(nextState);
        pi.appendEntry<ListEntryData>(LIST_ENTRY_TYPE, {
          project: root,
          title: nextState.title,
          summary: nextState.summary,
          annotations: showAnnotations,
          stops: normalizedStops,
        });
        updateWidget(ctx);

        return {
          content: [
            {
              type: "text",
              text: `Loaded walkthrough "${nextState.title}" (${normalizedStops.length} stops) in Neovim at stop ${nextState.index}/${normalizedStops.length}.`,
            },
          ],
          details: undefined,
        };
      }

      if (action === "append") {
        if (!state || !state.active) {
          throw new Error("No active walkthrough to append to; use load first");
        }
        if (!stops?.length) {
          throw new Error("walkthrough append requires at least one stop");
        }
        const normalizedNew = await normalizeStops(root, cwd, stops, state.stops.length + 1);
        let reply = await sendToNvim(
          root,
          {
            root,
            action: "append",
            stops: normalizedNew,
            goto_first_new: true,
          },
          signal,
        );

        const mergedStops = [...state.stops, ...normalizedNew];
        const nextState: WalkthroughState = {
          ...state,
          stops: mergedStops,
          index: reply.index ?? state.stops.length + 1,
          annotations: reply.annotations ?? state.annotations,
        };

        if (reply.active === false) {
          reply = await ensureNvimLoaded(nextState);
          nextState.index = reply.index ?? nextState.index;
        }

        persistState(nextState);
        updateWidget(ctx);

        return {
          content: [
            {
              type: "text",
              text: `Appended ${normalizedNew.length} stop(s) to "${nextState.title}" (now ${mergedStops.length} stops, viewing ${nextState.index}/${mergedStops.length}).`,
            },
          ],
          details: undefined,
        };
      }

      if (action === "update") {
        if (!state || !state.active) {
          throw new Error("No active walkthrough to update; use load first");
        }
        let updatedStops = [...state.stops];
        if (stops?.length) {
          const normalizedUpdates = await normalizeStops(root, cwd, stops, 1);
          for (const upd of normalizedUpdates) {
            const idx = updatedStops.findIndex((s) => s.id === upd.id);
            if (idx >= 0) {
              updatedStops[idx] = upd;
            } else {
              updatedStops.push(upd);
            }
          }
        }

        const nextState: WalkthroughState = {
          ...state,
          title: title ?? state.title,
          summary: summary ?? state.summary,
          stops: updatedStops,
          annotations: annotations ?? state.annotations,
        };

        let reply = await sendToNvim(
          root,
          {
            root,
            action: "update",
            title: nextState.title,
            summary: nextState.summary,
            annotations: nextState.annotations,
            stops: nextState.stops,
          },
          signal,
        );

        if (reply.active === false) {
          reply = await ensureNvimLoaded(nextState);
        }

        nextState.index = reply.index ?? nextState.index;
        nextState.annotations = reply.annotations ?? nextState.annotations;
        persistState(nextState);
        updateWidget(ctx);

        return {
          content: [
            {
              type: "text",
              text: `Updated walkthrough "${nextState.title}" (${nextState.stops.length} stops, viewing ${nextState.index}/${nextState.stops.length}).`,
            },
          ],
          details: undefined,
        };
      }

      throw new Error(`Unknown walkthrough action: ${action}`);
    },
  });

  pi.on("session_start", (_event, ctx) => {
    lastCtx = ctx;
    rebuildStateFromBranch(ctx);
    updateWidget(ctx);
  });

  pi.on("session_tree", (_event, ctx) => {
    lastCtx = ctx;
    rebuildStateFromBranch(ctx);
    updateWidget(ctx);
  });

  pi.registerCommand("walkthrough", {
    description: "Reopen, navigate, or close the current walkthrough (open | close | next | prev)",
    handler: async (args, ctx) => {
      lastCtx = ctx;
      const sub = (args ?? "").trim().toLowerCase() || "open";
      if (!state || state.stops.length === 0) {
        ctx.ui.notify("No walkthrough in this session yet", "info");
        return;
      }
      if (
        sub === "open" ||
        sub === "reopen" ||
        sub === "close" ||
        sub === "next" ||
        sub === "prev"
      ) {
        await handleControl(ctx, sub === "reopen" ? "open" : sub);
      } else {
        ctx.ui.notify("Usage: /walkthrough [open|close|next|prev]", "info");
      }
    },
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.hasUI) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
    }
    lastCtx = undefined;
  });
}
