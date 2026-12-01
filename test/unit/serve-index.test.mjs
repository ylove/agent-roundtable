import { test } from "node:test";
import assert from "node:assert/strict";
import { renderIndex, indexRoutes } from "../../dist/serve/index.js";
import { executionStatus } from "../../dist/execution/run-admin.js";
import { frozenRun, makeContract } from "../fixtures/execution/run.mjs";
import { inlineProblems } from "./helpers.mjs";
import { newExecutionId, executionTag } from "../../dist/ids.js";
import { runCli } from "../../dist/cli.js";
import { registerDuel, unregisterDuel, persistedLiveDuels } from "../../dist/table/live-duels.js";

test("serve index pure renderer escapes fixture content and has only external assets", async () => {
  const { store } = await frozenRun(makeContract({ title: '<script>alert("bad")</script>' }));
  const report = await executionStatus(store.id);
  const html = renderIndex("/capability/", [{ report, lastEvent: "2026-01-01" }], [{ id: "duel-archive", topic: "<img src=x onerror=bad>", winner: "A" }], [], "<script>bad()</script>");
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes(`/capability/x/${store.id}/escalations`));
  assert.ok(html.includes("2026-01-01"));
  assert.deepEqual(inlineProblems(html), []);
  assert.ok(indexRoutes().every(route => !route.methods || route.methods.every(m => ["GET", "HEAD"].includes(m))));
});

test("serve index rejects invalid and unknown ids before opening a store", async () => {
  const route = indexRoutes().find(route => route.path instanceof RegExp && route.path.source.includes("x"));
  for (const id of ["bad", "%2e%2e", "%2Fetc", newExecutionId()]) {
    let notFound = false;
    await route.handler({ match: route.path.exec(`/x/${id}/`), notFound() { notFound = true; } });
    assert.equal(notFound, true, id);
  }
});

test("serve live duel registry is visible to the separate index and unregisters", () => {
  const duel = { id: "duel-index-fixture", agents: ["a", "b"], started: new Date().toISOString() };
  registerDuel(duel);
  try { assert.ok(persistedLiveDuels().some(d => d.id === duel.id)); }
  finally { unregisterDuel(duel.id); }
  assert.ok(!persistedLiveDuels().some(d => d.id === duel.id));
});

test("serve check-in status command accepts its six-character run tag", async t => {
  const { store } = await frozenRun();
  const output = [];
  t.mock.method(process.stdout, "write", text => { output.push(text); return true; });
  await runCli(["status", executionTag(store.id), "--json"]);
  assert.equal(JSON.parse(output.join("")).execution, store.id);
});

test("index observe handlers scrub snapshots and remove personal host fields on tailnet", async () => {
  const { scrubDeep } = await import("../../dist/execution/blobs.js");
  for (const address of ["127.0.0.1", "::1", "100.64.0.1"]) {
    let result;
    await indexRoutes(address).find(r => r.path === "/observe.json").handler({ json(status, value) { assert.equal(status, 200); result = value; } });
    assert.equal(result.v, 1);
    assert.deepEqual(result, scrubDeep(result));
    if (address === "100.64.0.1") { assert.ok(!("host" in result)); assert.ok(!("quotas" in result)); }
    else assert.ok("quotas" in result);
  }
});

test("index frames include sidebar, toggle and escaped data URL on every section", async () => {
  const { sitePage } = await import("../../dist/dashboard/shell.js");
  for (const active of ["overview", "runs", "duels", "escalations"]) {
    const html = sitePage({ base: "/cap/", title: active, active, body: "" });
    assert.match(html, /id="observe"/); assert.match(html, /class="observe-toggle"/);
    assert.match(html, /data-observe-url="\/cap\/observe.json"/);
    assert.match(html, /static\/observe.js/); assert.match(html, /static\/observe.css/);
    assert.deepEqual(inlineProblems(html), []);
  }
});

test("observe dispatcher enforces token and Host and supplies private JSON headers without a socket", async () => {
  const { SecureServer } = await import("../../dist/http/secure-server.js");
  const { Readable } = await import("node:stream");
  const { scrubDeep } = await import("../../dist/execution/blobs.js");
  const server = new SecureServer({ name: "fixture", routes: indexRoutes() }, {});
  server.port = 23456;
  async function request(path, host = "127.0.0.1:23456") {
    const req = Readable.from([]); req.url = path; req.method = "GET"; req.headers = { host };
    const result = {};
    await server.route(req, { writeHead(status, headers) { Object.assign(result, { status, headers }); }, end(body) { result.body = body?.toString(); } });
    return result;
  }
  assert.equal((await request("/observe.json")).status, 404);
  assert.equal((await request("/wrong-token/observe.json")).status, 404);
  assert.equal((await request(server.base + "observe.json", "evil.example")).status, 421);
  const response = await request(server.base + "observe.json");
  assert.equal(response.status, 200);
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.match(response.headers["Content-Type"], /application\/json/);
  assert.equal(response.headers["X-Content-Type-Options"], "nosniff");
  assert.deepEqual(JSON.parse(response.body), scrubDeep(JSON.parse(response.body)));
});
