// From the repository root: node src/prepare-dsh.mjs ../still-stands-dsh
// In DSH Web, open Plugins → Add plugin and select the printed directory.
// The destination must be new. Nothing is registered or enabled automatically.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length || destination.startsWith("-")) {
  console.error("Usage: node src/prepare-dsh.mjs <new-folder>");
  process.exit(1);
}
const output = resolve(destination);
if (existsSync(output)) throw new Error(`Choose a new folder. Already exists: ${output}`);

const root = fileURLToPath(new URL("../deepseek-harness/", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");
const pkg = JSON.parse(read("package.json"));
if (pkg.dsh?.manifestVersion !== 1 || pkg.dsh.bundle?.patch !== "./cordis.patch.yml" ||
    !read("cordis.patch.yml").includes("name: " + pkg.name)) {
  throw new Error("The DSH preset and package manifest do not match.");
}

// Build the same core, icon and license as npm pack. Do not copy local test
// data, node_modules, old archives or other files from a developer checkout.
await import("../deepseek-harness/build.mjs");
const files = [
  "package.json", "cordis.patch.yml", "index.js", "session.js",
  "core/history.js", "core/notes.js", "core/words.js",
  "locale/en.json", "locale/zh.json", "icon.png", "LICENSE", "README.md",
];
for (const file of files) {
  if (!existsSync(join(root, file))) throw new Error(`Missing bundle file: ${file}`);
}
mkdirSync(output);
for (const file of files) {
  const target = join(output, file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(root, file), target, constants.COPYFILE_EXCL);
}
console.log(`DSH Web → Plugins → Add plugin (${pkg.name}@${pkg.version})\n${output}`);
