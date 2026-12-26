// Node won't strip TypeScript in node_modules. Ship only ordinary ESM.
// Use the same algorithms as Pi, with no runtime dependency on Pi or a compiler.
import { stripTypeScriptTypes } from "node:module";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const here = path => new URL(path, import.meta.url);
mkdirSync(here("core/"), { recursive: true });
for (const name of ["words", "history", "notes"]) {
  const source = readFileSync(here(`../pi/src/core/${name}.ts`), "utf8");
  const js = stripTypeScriptTypes(source).replace(/from "(.+?)\.ts"/g, 'from "$1.js"');
  writeFileSync(here(`core/${name}.js`), js);
}
copyFileSync(here("../LICENSE"), here("LICENSE"));
copyFileSync(here("../claude-code/.claude-plugin/icon.png"), here("icon.png"));
