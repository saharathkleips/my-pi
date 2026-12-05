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
