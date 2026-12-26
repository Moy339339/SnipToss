// npm run lint: oxlint (.oxlintrc.json), with the findings that were looked at and left alone kept in scripts/lint-baseline.json.
// They are all from the React Compiler family (react/refs, react/immutability, react/set-state-in-effect and the dependency rules). Up to oxlint 1.94 a function
// with a deliberate `eslint-disable … exhaustive-deps` in it was skipped by those rules altogether; since 1.95 it is checked, and what the comments explain
// (an effect that must not run again for a callback, the latest value kept in a ref) is reported once more.
// The baseline counts them per file and rule. More than recorded fails, whether the finding is new or an old one grew; fewer says to lower the baseline.
//   node scripts/lint.mjs            # check
//   node scripts/lint.mjs --update   # after fixing some of them, lower the baseline to the current counts (it never raises one)
//   node scripts/lint.mjs --list     # list the ones in the baseline, line by line

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BASELINE = join(ROOT, "scripts", "lint-baseline.json");

const run = spawnSync(
  process.execPath,
  [join(ROOT, "node_modules/oxlint/bin/oxlint"), "-c", ".oxlintrc.json", "-f", "json", "packages", "scripts", "tests"],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
let found;
try {
  found = JSON.parse(run.stdout).diagnostics;
} catch {
  // A broken configuration or a crash prints text, not JSON: that must not pass for "nothing found"
  console.error(run.stdout, run.stderr, run.error ?? "");
  process.exit(1);
}

const line = (d) => {
  const at = d.labels[0]?.span;
  return `${d.filename.replaceAll("\\", "/")}:${at?.line ?? 0}:${at?.column ?? 0} ${d.severity} ${d.code}: ${d.message}`;
};
/** file → rule → its findings */
const groups = new Map();
for (const d of found) {
  const key = `${d.filename.replaceAll("\\", "/")}|${d.code}`;
  groups.set(key, [...(groups.get(key) ?? []), d]);
}
const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
const allowed = (key) => {
  const [file, rule] = key.split("|");
  return baseline[file]?.[rule] ?? 0;
};

const over = [...groups].filter(([key, ds]) => ds.length > allowed(key));
const under = Object.entries(baseline).flatMap(([file, rules]) =>
  Object.entries(rules).filter(([rule, n]) => (groups.get(`${file}|${rule}`)?.length ?? 0) < n),
).length;

if (process.argv.includes("--list")) for (const [key, ds] of groups) if (allowed(key)) for (const d of ds) console.log(line(d));
for (const [key, ds] of over) {
  if (allowed(key)) console.error(`${key.replace("|", " ")}: ${ds.length}, the baseline allows ${allowed(key)}. One of these is new:`);
  for (const d of ds) console.error(line(d));
}

if (process.argv.includes("--update")) {
  const next = {};
  for (const [file, rules] of Object.entries(baseline)) {
    const kept = Object.entries(rules)
      .map(([rule, n]) => [rule, Math.min(n, groups.get(`${file}|${rule}`)?.length ?? 0)])
      .filter(([, n]) => n > 0);
    if (kept.length) next[file] = Object.fromEntries(kept);
  }
  writeFileSync(BASELINE, JSON.stringify(next, null, 2) + "\n");
} else if (under) console.log("Fewer findings than the baseline allows: lower it with node scripts/lint.mjs --update");

const errors = over.flatMap(([, ds]) => ds).filter((d) => d.severity === "error").length;
const kept = found.length - over.reduce((n, [, ds]) => n + ds.length, 0);
console.log(`Lint: ${errors} errors, ${over.flatMap(([, ds]) => ds).length - errors} warnings; ${kept} known findings (may only go down)`);
if (errors) process.exit(1);
