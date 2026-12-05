export type CodeBlock = { language: string; text: string; preview: string };

/** Extract complete top-level fenced blocks, preserving their contents and line endings. */
export function codeBlocks(markdown: string): CodeBlock[] {
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) ?? [];
  const blocks: CodeBlock[] = [];
  let open: { fence: string; language: string; lines: string[] } | undefined;
  for (const line of lines) {
    const body = line.replace(/\r?\n$|\r$/, "");
    if (!open) {
      const match = body.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/);
      if (!match || (match[1][0] === "`" && match[2].includes("`"))) continue;
      open = { fence: match[1], language: match[2].trim().split(/\s+/)[0] || "text", lines: [] };
    } else {
      const close = body.match(/^ {0,3}(`+|~+)[ \t]*$/);
      if (close && close[1][0] === open.fence[0] && close[1].length >= open.fence.length) {
        const text = open.lines.join("");
        const preview =
          text
            .split(/\r\n|\n|\r/)
            .find((part) => part.trim())
            ?.trim() || "empty";
        blocks.push({ language: open.language, text, preview });
        open = undefined;
      } else open.lines.push(line);
    }
  }
  return blocks;
}
