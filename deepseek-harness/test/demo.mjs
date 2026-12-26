import { fixture } from "./fixture.mjs";
const f = fixture();
const user = text => f.add("user", text);
user("Create a new export job on every CSV download request.");
f.add("assistant", "Added a POST /exports handler.");
user("Correction: from now on, retries must reuse the original job ID.");
await f.call("notes", { op: "rule", key: "retry", source: "u2",
  quote: "retries must reuse the original job ID", text: "Reuse the job ID on retries." });
await f.call("notes", { op: "write", section: "todo", text: "Test a timeout after the first insert." });
f.add("tool", "large build log\n".repeat(3000));
f.add("assistant", "The route now accepts an idempotency key.");
await f.compact();
user("Add retries to the background worker too.");
console.log(await f.compact());
console.log("\nrecall(id=u2) →", await f.call("recall", { id: "u2" }));
