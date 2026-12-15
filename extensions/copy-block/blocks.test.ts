import { strict as assert } from "node:assert";
import { test } from "node:test";
import { codeBlocks } from "./blocks.ts";

test("extracts labeled blocks, preserving whitespace and newlines", () => {
  assert.deepEqual(
    codeBlocks("before\n```js title\n  x\n\n```\n~~~markdown\r\n# hello\r\n~~~\r\n"),
    [
      { language: "js", text: "  x\n\n", preview: "x" },
      { language: "markdown", text: "# hello\r\n", preview: "# hello" },
    ],
  );
});

test("handles nested shorter fences and empty blocks", () => {
  assert.deepEqual(codeBlocks("````markdown\n```js\nhi\n```\n````\n```\n```\n"), [
    { language: "markdown", text: "```js\nhi\n```\n", preview: "```js" },
    { language: "text", text: "", preview: "empty" },
  ]);
});

test("ignores inline, indented and incomplete fences", () => {
  assert.deepEqual(codeBlocks("inline ```js\n    ```js\nno\n    ```\n```unfinished\nno"), []);
});

test("extracts fenced blocks nested in lists and preserves inner indentation", () => {
  const md = [
    "- Item one:",
    "  ```ts",
    "  if (ok) {",
    "    run();",
    "  }",
    "  ```",
    "1. Numbered:",
    "    ```sh",
    "    echo hi",
    "    ```",
    "- ```py",
    "  print(1)",
    "  ```",
    "",
  ].join("\n");
  assert.deepEqual(codeBlocks(md), [
    { language: "ts", text: "if (ok) {\n  run();\n}\n", preview: "if (ok) {" },
    { language: "sh", text: "echo hi\n", preview: "echo hi" },
    { language: "py", text: "print(1)\n", preview: "print(1)" },
  ]);
});

test("extracts fenced blocks inside blockquotes and abandons unclosed ones", () => {
  const md = [
    "> ```js",
    "> const a = 1;",
    "> ```",
    "",
    "> > ~~~sh",
    "> > ls -la",
    "> > ~~~",
    "",
    "> ```js",
    "> unclosed",
    "outside quote",
    "```",
    "",
  ].join("\n");
  assert.deepEqual(codeBlocks(md), [
    { language: "js", text: "const a = 1;\n", preview: "const a = 1;" },
    { language: "sh", text: "ls -la\n", preview: "ls -la" },
  ]);
});
