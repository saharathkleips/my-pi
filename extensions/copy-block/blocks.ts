export type CodeBlock = { language: string; text: string; preview: string };

/**
 * Strip a blockquote/list-item container prefix when looking for a fenced code block.
 * Supports nested blockquotes (`> `) and list items (`- `, `* `, `+ `, `1. `, `1) `)
 * as well as fenced blocks indented inside list items.
 *
 * Returns the remaining line body and the container prefix to strip from subsequent lines
 * of the block (for blockquote markers and list-item indentation).
 */
function stripBlockquotePrefix(body: string): { quoteDepth: number; rest: string } {
  let rest = body;
  let quoteDepth = 0;
  while (true) {
    const m = rest.match(/^ {0,3}> ?/);
    if (!m) break;
    quoteDepth++;
    rest = rest.slice(m[0].length);
  }
  return { quoteDepth, rest };
}

function stripContainerIndent(
  line: string,
  quoteDepth: number,
  indent: number,
): string | undefined {
  let rest = line;
  for (let i = 0; i < quoteDepth; i++) {
    const m = rest.match(/^ {0,3}> ?/);
    if (!m) return undefined;
    rest = rest.slice(m[0].length);
  }
  if (indent === 0) return rest;
  // Strip up to `indent` leading spaces (preserve blank lines as-is).
  const body = rest.replace(/\r?\n$|\r$/, "");
  if (!body.trim()) return rest.slice(Math.min(indent, body.length));
  let spaces = 0;
  while (spaces < indent && spaces < rest.length && rest[spaces] === " ") spaces++;
  return rest.slice(spaces);
}

/** Extract complete fenced code blocks (including inside lists/blockquotes), preserving their contents and line endings. */
export function codeBlocks(markdown: string): CodeBlock[] {
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) ?? [];
  const blocks: CodeBlock[] = [];
  let open:
    | {
        fence: string;
        language: string;
        quoteDepth: number;
        indent: number;
        lines: string[];
      }
    | undefined;
  let inList = false;

  for (const line of lines) {
    const body = line.replace(/\r?\n$|\r$/, "");
    if (!open) {
      const { quoteDepth, rest } = stripBlockquotePrefix(body);

      // Check for a fence directly (top-level or inside a blockquote, or indented inside a list item).
      const direct = rest.match(/^( *)(`{3,}|~{3,})([^\r\n]*)$/);
      if (direct) {
        const spaces = direct[1].length;
        const fence = direct[2];
        const info = direct[3];
        if ((spaces <= 3 || inList) && !(fence[0] === "`" && info.includes("`"))) {
          open = {
            fence,
            language: info.trim().split(/\s+/)[0] || "text",
            quoteDepth,
            indent: spaces,
            lines: [],
          };
          continue;
        }
      }

      // Check for a list item marker, possibly followed immediately by a fence on the same line (e.g. `- ```js`).
      const listItem = rest.match(/^( *)(?:[-*+]|\d{1,9}[.)])( +)(.*)$/);
      if (listItem) {
        inList = true;
        const itemIndent = listItem[1].length + listItem[0].length - listItem[3].length;
        const afterMarker = listItem[3];
        const sameLineFence = afterMarker.match(/^(`{3,}|~{3,})([^\r\n]*)$/);
        if (sameLineFence && !(sameLineFence[1][0] === "`" && sameLineFence[2].includes("`"))) {
          open = {
            fence: sameLineFence[1],
            language: sameLineFence[2].trim().split(/\s+/)[0] || "text",
            quoteDepth,
            indent: itemIndent,
            lines: [],
          };
          continue;
        }
      } else if (rest.trim() && !rest.startsWith(" ")) {
        inList = false;
      }
    } else {
      const stripped = stripContainerIndent(line, open.quoteDepth, open.indent);
      if (stripped === undefined) {
        // Container (e.g. blockquote) ended before the fence closed; abandon incomplete block.
        open = undefined;
        inList = false;
        continue;
      }
      const strippedBody = stripped.replace(/\r?\n$|\r$/, "");
      const close = strippedBody.match(/^ {0,3}(`+|~+)[ \t]*$/);
      if (close && close[1][0] === open.fence[0] && close[1].length >= open.fence.length) {
        const text = open.lines.join("");
        const preview =
          text
            .split(/\r\n|\n|\r/)
            .find((part) => part.trim())
            ?.trim() || "empty";
        blocks.push({ language: open.language, text, preview });
        open = undefined;
      } else {
        open.lines.push(stripped);
      }
    }
  }
  return blocks;
}
