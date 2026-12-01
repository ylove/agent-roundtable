import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("pricing CLI set, list, unset, validation and env-file refusal", () => {
  const home = mkdtempSync(join(tmpdir(), "pricing-cli-"));
  const run = (args, extra = {}) => spawnSync(process.execPath, ["dist/index.js", "pricing", ...args], { encoding: "utf8", env: { ...process.env, ROUNDTABLE_HOME: home, ROUNDTABLE_PRICING_FILE: "", ...extra } });
  try {
    assert.equal(run(["set", "house", "--input", "1", "--output", "2", "--currency", "EUR", "--provider", "openai"]).status, 0);
    assert.equal(statSync(join(home, "pricing.json")).mode & 0o777, 0o600);
    mkdirSync(join(home, "usage"));
    writeFileSync(join(home, `usage/table-${new Date().toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ at: new Date().toISOString(), server: "srv-12345678", session: "meeting-12345678", kind: "meeting", agent: "test", provider: "openai", model: "house" }) + "\n");
    const list = run(["list", "--json"]);
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout).prices[0].currency, "EUR");
    assert.equal(run(["unset", "house", "--provider", "openai"]).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(home, "pricing.json"))), {});
    const before = readFileSync(join(home, "pricing.json"), "utf8");
    for (const command of ["set", "unset"]) assert.equal(run([command, "house"], { ROUNDTABLE_PRICING_FILE: "override.json" }).status, 2);
    for (const args of [["set", "bad id", "--input", "1", "--output", "2"], ["set", "x", "--input", "NaN", "--output", "2"], ["set", "x", "--input", "100001", "--output", "2"], ["set", "x", "--input", "-1", "--output", "2"]]) assert.equal(run(args).status, 2);
    assert.equal(readFileSync(join(home, "pricing.json"), "utf8"), before);
    assert.match(run(["--help"]).stdout, /Usage: roundtable pricing/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
