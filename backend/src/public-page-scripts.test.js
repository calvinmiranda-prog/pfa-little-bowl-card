import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("public donation page inline scripts parse successfully", () => {
  for (const filename of ["index.html", "sponsor-a-day.html"]) {
    const html = readFileSync(resolve(root, filename), "utf8");
    const scripts = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)];
    assert.ok(scripts.length > 0, filename + " should contain its expected inline script");
    scripts.forEach((match, index) => {
      assert.doesNotThrow(() => new Script(match[1], { filename: filename + "#" + index }));
    });
  }
});
