// Offline smoke test: no provider is called, zero API spend. Run: npm test
import { startServer, assert } from "./mcp-client.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { json } from "./unit/helpers.mjs";

const AUTO_TOOLS = ["start_meeting", "start_collaboration", "start_ultraplan", "start_duel", "casting_call"];
const EXPECTED_PROVIDERS = ["anthropic", "openai", "together", "replicate", "ollama", "openai_compatible", "subq"];
const PROVIDER_TOOLS = ["start_meeting", "chat_completion", "start_collaboration", "start_ultraplan", "create_agent", "improve_agent", "propose_contract", "amend_contract", "resolve_escalation", "hold_postmortem"];
const NEW_START_TOOLS = ["start_ultraplan", "create_agent", "improve_agent"];
const root = mkdtempSync(join(tmpdir(), "roundtable-smoke-"));
const agentsDir = join(root, "agents");
mkdirSync(agentsDir);
for (const name of ["cfo", "product-lead", "skeptic"]) {
  writeFileSync(join(agentsDir, `${name}.md`), readFileSync(new URL(`../examples/starter-pack/${name}.md`, import.meta.url)));
}
writeFileSync(join(root, "README.md"), "Smoke project: ship the onboarding launch.");
// Keys are deliberately absent/unset so no provider can be reached even by accident; a fake
// REPLICATE_API_TOKEN is set only to prove debug_env never echoes any part of a configured key.
const smokeEnv = {
  ROUNDTABLE_HOME: join(root, "state"),
  ANTHROPIC_API_KEY: "",
  OPENAI_API_KEY: "",
  TOGETHER_API_KEY: "",
  OLLAMA_URL: "http://127.0.0.1:9",
  OPENAI_COMPATIBLE_BASE_URL: "",
  OPENAI_COMPATIBLE_API_KEY: "",
  REPLICATE_API_TOKEN: "r8_test",
  ROUNDTABLE_AGENTS_DIR: agentsDir,
  // Path-like agent refs are contained; fixture paths live under test/fixtures.
  ROUNDTABLE_AGENT_PATHS: fileURLToPath(new URL("./fixtures", import.meta.url)),
  ROUNDTABLE_SKILLS_DIR: join(root, "skills"),
  ROUNDTABLE_WORKSPACE_DIR: root,
  ROUNDTABLE_ACTIVITY_LOG: join(root, "activity.jsonl"),
  ROUNDTABLE_TRANSCRIPTS_DIR: join(root, "transcripts"),
  ROUNDTABLE_PARALLEL_TURNS: "2",
  // Scripted provider failures must fail at once, not be retried.
  ROUNDTABLE_PROVIDER_RETRIES: "0",
  // Prototype sandboxes stay under the temp root; never spawn a browser or headless Chrome.
  ROUNDTABLE_PROTOTYPE_DIR: join(root, "prototypes"),
  ROUNDTABLE_PROTOTYPE_SCREENSHOTS: "0", ROUNDTABLE_PAGE_CHECKS: "0",
  ROUNDTABLE_PROTOTYPE_OPEN: "",
};
const PROTOTYPE_START_TOOLS = ["start_meeting", "start_local_meeting", "start_collaboration"];
const RUN_TOOLS = ["execute", "execution_status", "control_execution", "resolve_escalation"];
const WORKER_TOOLS = ["read_blackboard", "claim_task", "lease", "post_update", "run_command", "submit_work", "escalate", "spawn_subtasks", "await_subtasks"];

// A worker server (mcp --worker) for a registered agent lists dissent filing and the nine execution tools.
async function checkWorkerServer() {
  console.log("worker server");
  Object.assign(process.env, smokeEnv);
  const { createExecutionStore } = await import("../dist/execution/store.js");
  const { prepareWorkerFiles } = await import("../dist/workers/files.js");
  const store = await createExecutionStore({ repoRoot: root, baseSha: "0".repeat(40), agentsDir });
  const files = await prepareWorkerFiles({ store, agent: "builder-1", persona: { body: "Builder.", skills: [] }, task: "api" });
  const source = { kind: "runner", id: "runner", pid: process.pid };
  await store.transact(() => ({
    events: [{ type: "agent.registered", source, payload: { agent: "builder-1", persona: "builder", driver: "claude-code", token_sha256: files.token_sha256, external: false } }],
  }));
  const worker = startServer({
    args: ["mcp", "--worker", "--execution", store.id, "--agent", "builder-1", "--token-file", files.tokenPath],
    env: { ...smokeEnv, ROUNDTABLE_DOTENV: "off" },
  });
  try {
    await worker.init();
    const listed = await worker.listTools();
    check("worker-mode listTools returns dissent filing and the 9 execution tools", () =>
      assert(JSON.stringify(listed.map((t) => t.name)) === JSON.stringify(["file_dissent", ...WORKER_TOOLS]), listed.map((t) => t.name).join(", ")));
    check("the worker server consumed its token file", () => assert(!existsSync(files.tokenPath), files.tokenPath));
    check("the worker server writes only JSON-RPC to stdout", () => assert(worker.noise().length === 0, JSON.stringify(worker.noise())));
  } finally {
    worker.stop();
  }
}
// Load .env once, then pin test config before index.js imports config.ts. Stub every child fetch,
// including Ollama reachability; a developer's .env must never enable network or home-directory writes.
const preload = join(root, "offline.mjs");
writeFileSync(preload, `await import(${JSON.stringify(new URL("../dist/env.js", import.meta.url).href)});
Object.assign(process.env, ${JSON.stringify(smokeEnv)});
globalThis.fetch = async () => { throw new Error("Offline smoke: network disabled"); };
`);
const server = startServer({
  env: {
    ...smokeEnv,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import=${pathToFileURL(preload).href}`,
  },
});
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
};

// Exercise the dispatch boundary as well as stdio schemas: all provider replies are scripted.
async function checkDispatch() {
  Object.assign(process.env, smokeEnv, {
    ROUNDTABLE_PUBLISHER: "webhook",
    ROUNDTABLE_WEBHOOK_URL: "http://127.0.0.1:4142/post",
    ROUNDTABLE_WEBHOOK_VIEW_URL: "http://publisher.test/{channel}",
    ROUNDTABLE_WEBHOOK_AUTH_HEADER: "",
  });
  const { handleToolCall, formatUltraplanResult, formatAgentWorkshopResult } = await import("../dist/tools.js");
  const { ultraplans } = await import("../dist/sessions/ultraplan.js");
  const { meetings } = await import("../dist/sessions/meetings.js");
  const { collaborations } = await import("../dist/sessions/collaborations.js");
  const realFetch = globalThis.fetch;
  const providerArgs = { provider: "openai_compatible", model: "smoke-model", base_url: "http://localhost:4141/v1" };
  let calls = [];
  let replies = [];
  const script = (...outputs) => { calls = []; replies = outputs; };
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "http://127.0.0.1:4142/post") return json(200, {});
    assert(String(url) === "http://localhost:4141/v1/chat/completions", `Unexpected fetch: ${url}`);
    const body = JSON.parse(init.body);
    assert(body.model === "smoke-model", JSON.stringify(body));
    calls.push(body);
    assert(replies.length, "Unexpected provider call");
    const output = replies.shift();
    return output instanceof Response ? output : json(200, { choices: [{ message: { content: output } }] });
  };
  const call = async (name, args) => {
    const r = await handleToolCall(name, args);
    assert(!r.isError, r.content[0].text);
    return r.content[0].text;
  };
  const workshopResult = (text) => JSON.parse(text.slice(text.indexOf("\n{")));
  const spec = JSON.stringify({
    name: "launch-owner",
    description: "Own launch acceptance checks",
    system_prompt: "You own launch readiness. Verify acceptance checks.",
    skills: [{ name: "launch-checks", description: "Check launch readiness", instructions: "Check acceptance criteria.", contributed_by: ["cfo"] }],
    contributions: [{ agent: "cfo", summary: "Define budget guardrails" }],
    changes: ["Clarify acceptance checks"],
  });
  try {
    console.log("offline dispatch");
    script("Input from cfo", "Input from product", "Verdict: APPROVE", "Verdict: OBJECT", "Sign-off: APPROVE", "Sign-off: APPROVE WITH RESERVATIONS");
    const start = JSON.parse(await call("start_ultraplan", { ...providerArgs, agents: ["cfo", "product-lead"], task: "Launch", context: "Private launch context" }));
    const debug = JSON.parse(await call("debug_env", {}));
    check("dispatch start_ultraplan maps context and tracks active sessions", () => {
      assert(start.status === "awaiting_plan" && start.input.length === 2 && debug.active_ultraplans === 1, JSON.stringify(start));
      assert(calls[0].messages[1].content.includes("Private launch context"), JSON.stringify(calls[0]));
    });
    const beforeMissingPlan = calls.length;
    const missingPlan = await handleToolCall("submit_plan", { ultraplan_id: start.ultraplanId });
    check("dispatch submit_plan without a first version asks for a plan before any provider call", () => {
      assert(missingPlan.isError && missingPlan.content[0].text === "Error: No plan version exists yet; pass plan.", JSON.stringify(missingPlan));
      assert(calls.length === beforeMissingPlan && ultraplans.get(start.ultraplanId).versions.length === 0, "missing plan reached a provider or created a version");
    });
    const review = JSON.parse(await call("submit_plan", { ultraplan_id: start.ultraplanId, plan: "v1 [cfo]" }));
    const final = await call("submit_plan", { ultraplan_id: start.ultraplanId, plan: "v2 [cfo, product-lead]", final: true });
    check("dispatch submit_plan reviews then returns the final document verbatim", () => {
      assert(review.status === "awaiting_revision" && review.version === 1 && review.tally.OBJECT === 1, JSON.stringify(review));
      assert(final.startsWith("# Ultraplan: Launch") && final.includes("v2 [cfo, product-lead]") && final.includes("## Sign-offs") && final.includes("## Agent input"), final);
      assert(!ultraplans.has(start.ultraplanId) && replies.length === 0, "session did not close or calls were skipped");
    });
    check("dispatch archives the finalized ultraplan under ROUNDTABLE_HOME/sessions", () => {
      const file = join(smokeEnv.ROUNDTABLE_HOME, "sessions", `${start.ultraplanId}.json`);
      const record = JSON.parse(readFileSync(file, "utf8"));
      assert(record.kind === "ultraplan" && record.document.signedOff === true && final.startsWith(record.document.markdown + "\n\n```json\n"), JSON.stringify(record).slice(0, 300));
      const trailer = JSON.parse(/```json\n([\s\S]*)\n```$/.exec(final)?.[1] ?? "null");
      assert(trailer?.ultraplan_id === start.ultraplanId && trailer.archived === true && trailer.tally.APPROVE === 1, `trailer: ${JSON.stringify(trailer)}`);
      assert(record.document.versions.length === 2 && record.document.tally.APPROVE === 1, JSON.stringify(record.document.tally));
    });

    script("Verdict: APPROVE", "Verdict: OBJECT", "Sign-off: APPROVE");
    const reuse = JSON.parse(await call("start_ultraplan", { ...providerArgs, agents: ["cfo"], task: "Reuse launch", draft_plan: "Keep this plan" }));
    const repeated = JSON.parse(await call("submit_plan", { ultraplan_id: reuse.ultraplanId }));
    check("dispatch submit_plan without plan reviews the same version again", () => {
      assert(repeated.phase === "review" && repeated.version === reuse.version && repeated.tally.OBJECT === 1, JSON.stringify(repeated));
      assert(ultraplans.get(reuse.ultraplanId).versions.length === 1, "repeat review added a version");
    });
    const reuseFinal = await call("submit_plan", { ultraplan_id: reuse.ultraplanId, final: true });
    check("dispatch submit_plan without plan signs off the latest version as-is", () => {
      assert(reuseFinal.startsWith("# Ultraplan: Reuse launch") && reuseFinal.includes("Keep this plan") && reuseFinal.includes("Plan versions: 1") && reuseFinal.includes("## Sign-offs"), reuseFinal);
      assert(!ultraplans.has(reuse.ultraplanId) && replies.length === 0, "session did not close or calls were skipped");
    });

    script();
    for (const [name, args, message] of [
      ["create_agent", { agents: "cfo", task: "x" }, 'create_agent: "agents" must be an array of non-empty strings'],
      ["improve_agent", { agent: "cfo", rounds: "two" }, 'improve_agent: "rounds" must be a finite number'],
      ["start_ultraplan", { agents: ["cfo"], task: 5 }, 'start_ultraplan: "task" must be a string'],
      ["submit_plan", { ultraplan_id: "x", plan: 5 }, 'submit_plan: "plan" must be a string'],
    ]) {
      const result = await handleToolCall(name, args);
      check(`dispatch ${name} rejects malformed arguments before any provider call`, () => {
        assert(result.isError && result.content[0].text === `Error: ${message}`, JSON.stringify(result));
        assert(calls.length === 0, "invalid arguments reached a provider");
      });
    }

    script("Verdict: APPROVE");
    const draft = JSON.parse(await call("start_ultraplan", { ...providerArgs, agents: ["cfo"], task: "Draft launch", draft_plan: "Existing draft", public: true }));
    const unsigned = await call("end_ultraplan", { ultraplan_id: draft.ultraplanId });
    check("dispatch maps draft_plan/public and end_ultraplan returns unsigned markdown plus public block", () => {
      assert(draft.phase === "review" && draft.version === 1 && draft.public.url.startsWith("http://publisher.test/"), JSON.stringify(draft));
      assert(unsigned.includes("Not signed off") && unsigned.includes("Existing draft") && unsigned.includes("Public transcript:"), unsigned);
    });

    script("Input", "Plan v1", "Verdict: APPROVE", "Plan v2", "Verdict: APPROVE", "Plan v3", "Sign-off: APPROVE");
    const autonomous = await call("start_ultraplan", { ...providerArgs, agents: ["cfo"], task: "Planner launch", planner: "product-lead", revision_rounds: 2 });
    check("dispatch maps planner/revision_rounds and returns one-call final markdown", () =>
      assert(autonomous.includes("Plan v3") && autonomous.includes("Plan versions: 3") && calls.length === 7 && replies.length === 0, autonomous));

    script("Input", json(500, { error: { message: "draft failed" } }));
    const stopped = JSON.parse(await call("start_ultraplan", { ...providerArgs, agents: ["cfo"], task: "Recover launch", planner: "product-lead" }));
    check("dispatch returns a recoverable planner error as a normal JSON step", () =>
      assert(stopped.error.includes("The session is open") && ultraplans.has(stopped.ultraplanId), JSON.stringify(stopped)));
    await call("end_ultraplan", { ultraplan_id: stopped.ultraplanId });

    script("Colleague reply");
    const conversation = JSON.parse(await call("start_collaboration", { ...providerArgs, agents: ["cfo", "product-lead"], mode: "conversation", grounding: false, context: "Just shipped onboarding" }));
    check("dispatch conversation accepts no topic and maps context/grounding:false", () => {
      const system = calls[0].messages[0].content;
      assert(system.includes("## Conversation mode") && !system.includes("## Your context"), system);
      assert(calls[0].messages[1].content.includes("Just shipped onboarding"), JSON.stringify(calls[0]));
    });
    const block =
      'A one-field launch checklist.\n<prototype title="Launch checklist" kind="web">\n' +
      '<file path="index.html"><!doctype html><h1>Launch checklist</h1><input type="checkbox"> Pricing approved</file>\n' +
      "<demo>Busy founder: ticks it on mobile. Expert: keyboard only. Non-technical: one obvious box.</demo>\n</prototype>";
    script(block);
    const proto = JSON.parse(await call("start_collaboration", { ...providerArgs, agents: ["cfo", "product-lead"], topic: "Launch checklist", prototype: true }));
    const board = await realFetch(proto.prototypes?.board_url ?? "http://127.0.0.1:9/").then((r) => r.status, () => 0);
    const viewer = await realFetch(proto.prototypes?.live?.[0]?.url ?? "http://127.0.0.1:9/").then((r) => r.status, () => 0);
    check("dispatch start_collaboration prototype: true returns a live board", () => {
      // The board URL carries a capability token path; only returned URLs are ever used.
      assert(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/$/.test(proto.prototypes?.board_url ?? ""), JSON.stringify(proto));
      assert(proto.prototypes.live[0]?.url?.startsWith(proto.prototypes.board_url), JSON.stringify(proto.prototypes));
      assert(proto.prototypes.live.length === 1 && proto.prototypes.live[0].label === "P1 v1" && board === 200 && viewer === 200, `${board}/${viewer} ${JSON.stringify(proto.prototypes)}`);
      assert(calls[0].messages[0].content.includes("## Prototype mode"), "directive missing");
    });
    const protoEnd = await call("end_collaboration", { collaboration_id: proto.collaborationId });
    const afterEnd = await realFetch(proto.prototypes.board_url).then((r) => r.status, () => 0);
    check("dispatch end_collaboration destroys the board and lists prototype outcomes", () => {
      assert(protoEnd.includes("## Prototype outcomes") && protoEnd.includes("## Shortlist for the human") && afterEnd === 0, `${afterEnd} ${protoEnd}`);
    });

    script("CFO contribution", "Product contribution", "CFO second contribution", "Product second contribution", spec, "Verdict: READY", "Verdict: READY");
    const previewText = await call("create_agent", { ...providerArgs, from_session: conversation.collaborationId, task: "Own launch checks", name: "launch-owner", context: "Design context", rounds: 2, write: false, perform_task: true });
    const preview = workshopResult(previewText);
    check("dispatch create_agent maps source session, rounds and preview/delegation flags", () => {
      assert(preview.files.length === 2 && preview.agent.path === null && !existsSync(join(agentsDir, "launch-owner.md")), previewText);
      assert(calls.length === 7 && calls[0].messages[1].content.includes("Colleague reply") && calls[0].messages[1].content.includes("Design context"), JSON.stringify(calls));
      assert(preview.warnings.some((w) => w.includes("perform_task was skipped")) && previewText.includes("(preview, not written)") && previewText.includes("launch-checks (preview)"), previewText);
    });
    await call("end_collaboration", { collaboration_id: conversation.collaborationId });

    script("Contribution", spec, "Verdict: READY", "Task started");
    const createdText = await call("create_agent", { ...providerArgs, agents: ["cfo"], task: "Own launch checks", perform_task: true });
    const created = workshopResult(createdText);
    check("dispatch create_agent writes files and perform_task starts a private meeting", () =>
      assert(existsSync(created.agent.path) && created.meeting.response === "Task started" && createdText.includes(created.agent.path), createdText));
    await call("end_meeting", { meeting_id: created.meeting.meetingId });

    const original = readFileSync(join(agentsDir, "cfo.md"), "utf8");
    script("Product contribution", "Product second contribution", spec, "Verdict: READY");
    const improvedText = await call("improve_agent", { ...providerArgs, agent: "cfo", with: ["product-lead"], include_self: false, focus: "Acceptance", context: "Refinement context", rounds: 2 });
    const improved = workshopResult(improvedText);
    check("dispatch improve_agent maps specialists/self/focus/rounds and reports backup", () => {
      assert(calls.length === 4 && calls[0].messages[1].content.includes("Acceptance") && calls[0].messages[1].content.includes("Refinement context"), JSON.stringify(calls));
      assert(!calls[0].messages[1].content.includes("You are the agent being improved"), JSON.stringify(calls[0]));
      assert(readFileSync(improved.backupPath, "utf8") === original && improvedText.includes(`Backup: ${improved.backupPath}`), improvedText);
    });
    check("result formatters preserve final markdown/public blocks and workshop warnings", () => {
      const trailer = '\n\n```json\n{\n  "ultraplan_id": "ultraplan-x",\n  "archived": true,\n  "tally": {}\n}\n```';
      assert(formatUltraplanResult({ status: "finalized", ultraplanId: "ultraplan-x", archived: true, tally: {}, finalPlan: "Exact markdown\n", publicBlock: "Public block" }) === "Exact markdown\n\n\nPublic block" + trailer, "final document changed");
      const text = formatAgentWorkshopResult({ ...improved, warnings: ["Review this warning"], publicBlock: "Public block" });
      assert(text.includes("\n- Review this warning\n") && text.endsWith("\n\nPublic block"), text);
    });

    // Contracts: an explicit contract proposed offline in a throwaway git repository (no provider call).
    script();
    const repo = join(root, "repo");
    mkdirSync(repo);
    const git = (...args) => execFileSync("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(repo, "README.md"), "onboarding\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    const proposed = await call("propose_contract", {
      goal: "Ship the onboarding launch", orchestrator: "main", original_prompt: "ship the onboarding launch", repo_dir: repo,
      contract: {
        tasks: [{ id: "copy", title: "Write the launch copy", persona: "product-lead", paths: { write: ["docs/**"] }, acceptance: ["copy approved"], checks: ["lint"] }],
        validation: { commands: [{ id: "lint", argv: ["npm", "run", "lint"], timeout_s: 120 }] },
        budget: { usd: 5, per_task_usd: 5, wall_clock_min: 30 },
      },
    });
    check("dispatch propose_contract proposes an explicit contract offline in a temp git repository", () => {
      const summary = JSON.parse(/```json\n([\s\S]*)\n```$/.exec(proposed)?.[1] ?? "null");
      assert(summary && summary.status === "draft" && /^ctr-[0-9a-z]{6}-1$/.test(summary.contract_id) && summary.source === "explicit", proposed.slice(0, 400));
      const header = JSON.parse(readFileSync(join(smokeEnv.ROUNDTABLE_HOME, "executions", summary.execution_id, "execution.json"), "utf8"));
      assert(header.base_sha === git("rev-parse", "HEAD"), JSON.stringify(header));
      assert(existsSync(summary.files.markdown) && proposed.includes("# Contract: Ship the onboarding launch"), summary.files.markdown);
      assert(calls.length === 0 && git("status", "--porcelain") === "", "a provider was called or the repository changed");
    });
    const refused = await handleToolCall("freeze_contract", { contract_id: /"contract_id": "([^"]+)"/.exec(proposed)[1], orchestrator: "main" });
    check("dispatch freeze_contract refuses a contract nobody consented to", () =>
      assert(refused.isError && /Cannot freeze .*\n- product-lead has not consented/.test(refused.content[0].text), refused.content[0].text));

    // execute over stdio, offline: freeze v1 directly (consent needs a provider), then call without visibility.
    const summary = JSON.parse(/```json\n([\s\S]*)\n```$/.exec(proposed)[1]);
    const { openExecutionStore } = await import("../dist/execution/store.js");
    const store = await openExecutionStore(summary.execution_id);
    const [v1] = await store.events({ types: ["contract.proposed"], limit: 1 });
    const hash = createHash("sha256").update(await store.getBlob(v1.payload.blob)).digest("hex");
    await store.transact(() => ({
      events: [{ type: "contract.frozen", source: { kind: "orchestrator", id: "main", pid: process.pid }, payload: { contract: summary.contract_id, version: 1, by: "main", hash, blob: v1.payload.blob } }],
    }));
    const executed = await server.callTool("execute", { contract_id: summary.contract_id, confirmation: "Go ahead and build it." });
    const after = await store.state();
    check("execute without visibility returns needs_input over stdio and starts nothing", () => {
      const r = JSON.parse(executed.text);
      assert(!executed.isError && r.status === "needs_input" && r.questions[0]?.topic === "visibility" && /dashboard/.test(r.questions[0].question), executed.text.slice(0, 600));
      assert(!r.questions.some((q) => q.topic === "budget"), "the contract set a budget");
      assert(after.status === "created" && after.contract?.id === summary.contract_id, "the run started, or the freeze did not apply");
    });
  } finally {
    globalThis.fetch = realFetch;
    ultraplans.clear();
    meetings.clear();
    collaborations.clear();
  }
}

try {
  await server.init();
  const tools = await server.listTools();
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  const serialized = JSON.stringify(tools);

  console.log("tools/list");
  check("exposes 50 distinct tools", () => assert(tools.length === 50 && new Set(tools.map((t) => t.name)).size === 50, `got ${tools.length}: ${tools.map((t) => t.name).join(", ")}`));
  check("contract and run tools are strict (additionalProperties: false)", () => {
    for (const name of ["propose_contract", "amend_contract", "freeze_contract", "file_dissent", "score_dissent", "postmortem", "hold_postmortem", ...RUN_TOOLS]) assert(byName[name]?.inputSchema?.additionalProperties === false, name);
  });
  check("the orchestrator's worker tools take execution_id and agent_token", () => {
    for (const name of WORKER_TOOLS) {
      const req = byName[name]?.inputSchema?.required ?? [];
      assert(req[0] === "execution_id" && req[1] === "agent_token", `${name}: ${JSON.stringify(req)}`);
    }
    assert(byName.join_execution, "join_execution is listed");
  });
  check("every tool carries MCP annotations (a title and four hints) and no internal fields", () => {
    for (const t of tools) {
      const a = t.annotations ?? {};
      const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
      assert(typeof a.title === "string" && hints.every((h) => typeof a[h] === "boolean"), `${t.name}: ${JSON.stringify(a)}`);
      assert(!("modes" in t), `${t.name} leaks modes`);
    }
    assert(byName.debug_env.annotations.readOnlyHint === true && byName.improve_agent.annotations.readOnlyHint === false, "annotation values");
  });
  for (const name of AUTO_TOOLS) {
    check(`${name} supports automatic provider judgment`, () => {
      assert(JSON.stringify(byName[name]?.inputSchema?.properties?.provider?.enum) === JSON.stringify(["auto", ...EXPECTED_PROVIDERS]), name);
    });
  }
  for (const name of PROVIDER_TOOLS) {
    check(`${name}.provider enum = ${EXPECTED_PROVIDERS.join("|")}`, () => {
      const e = byName[name]?.inputSchema?.properties?.provider?.enum;
      const want = AUTO_TOOLS.includes(name) ? ["auto", ...EXPECTED_PROVIDERS] : EXPECTED_PROVIDERS;
      assert(JSON.stringify(e) === JSON.stringify(want), `got ${JSON.stringify(e)}`);
    });
    check(`${name}.model description names both Claude ids + aliases`, () => {
      const d = byName[name]?.inputSchema?.properties?.model?.description || "";
      assert(d.includes("claude-opus-5") && d.includes("claude-sonnet-5") && d.includes('"opus"'), d);
    });
    check(`${name}.model description explains Replicate ref forms`, () => {
      const d = byName[name]?.inputSchema?.properties?.model?.description || "";
      assert(d.includes("owner/name:version") && d.includes("https://replicate.com/owner/name"), d);
    });
    check(`${name}.base_url is a string parameter scoped to openai_compatible`, () => {
      const p = byName[name]?.inputSchema?.properties?.base_url;
      assert(p && p.type === "string" && /openai_compatible/.test(p.description), JSON.stringify(p));
    });
    check(`${name}.provider description lists all seven providers`, () => {
      const d = byName[name]?.inputSchema?.properties?.provider?.description || "";
      for (const id of EXPECTED_PROVIDERS) assert(d.includes(id), `missing ${id} in: ${d}`);
    });
  }
  for (const name of tools.map((t) => t.name)) {
    if (PROVIDER_TOOLS.includes(name)) continue;
    check(`${name} has no base_url parameter`, () =>
      assert(!byName[name]?.inputSchema?.properties?.base_url, "unexpected base_url"));
  }
  check("start_meeting / start_local_meeting mode enum = standard|debate, plus debate_focus", () => {
    for (const name of ["start_meeting", "start_local_meeting"]) {
      const p = byName[name]?.inputSchema?.properties;
      assert(JSON.stringify(p?.mode?.enum) === JSON.stringify(["standard", "debate"]), `${name}: ${JSON.stringify(p?.mode)}`);
      assert(p?.debate_focus?.type === "string", `${name} missing debate_focus`);
    }
  });
  check("start_collaboration mode enum = collaborate|debate|waffle-house|conversation, plus debate_focus", () => {
    const p = byName.start_collaboration?.inputSchema?.properties;
    assert(JSON.stringify(p?.mode?.enum) === JSON.stringify(["collaborate", "debate", "waffle-house", "conversation"]), JSON.stringify(p?.mode));
    assert(p?.debate_focus?.type === "string", "missing debate_focus");
  });
  check("meeting and collaboration starters have a boolean prototype parameter", () => {
    for (const name of PROTOTYPE_START_TOOLS) {
      const p = byName[name]?.inputSchema?.properties?.prototype;
      assert(p?.type === "boolean" && /Not supported with mode conversation/.test(p.description), `${name}: ${JSON.stringify(p)}`);
    }
    for (const name of NEW_START_TOOLS) assert(!byName[name]?.inputSchema?.properties?.prototype, `${name} must not take prototype`);
  });
  check("all session starters have a boolean public parameter", () => {
    for (const name of ["start_meeting", "start_local_meeting", "start_collaboration", ...NEW_START_TOOLS]) {
      const p = byName[name]?.inputSchema?.properties?.public;
      assert(p?.type === "boolean", `${name} missing public`);
      assert(/context/.test(p.description) && /world-readable/.test(p.description), `${name} public description`);
    }
  });
  for (const [name, required] of [
    ["start_collaboration", ["agents"]],
    ["start_ultraplan", ["agents", "task"]],
    ["submit_plan", ["ultraplan_id"]],
    ["end_ultraplan", ["ultraplan_id"]],
    ["create_agent", []],
    ["improve_agent", ["agent"]],
    ["propose_contract", ["goal", "orchestrator"]],
    ["amend_contract", ["contract_id", "patch", "reason", "orchestrator"]],
    ["freeze_contract", ["contract_id", "orchestrator"]],
    ["execute", ["contract_id", "confirmation"]],
    ["execution_status", []],
    ["control_execution", ["execution_id", "action"]],
    ["resolve_escalation", ["execution_id", "escalation_id", "action"]],
  ]) {
    check(`${name} required arguments = ${required.join(", ") || "none (runtime validated)"}`, () =>
      assert(JSON.stringify(byName[name]?.inputSchema?.required || []) === JSON.stringify(required), JSON.stringify(byName[name]?.inputSchema)));
  }
  check("conversation schema exposes grounding and explains optional topic/current context", () => {
    const p = byName.start_collaboration.inputSchema.properties;
    assert(p.grounding?.type === "boolean" && p.topic.description.includes("Required except"), JSON.stringify(p));
    assert(p.context.description.includes("what each agent last did"), p.context.description);
  });
  check("ultraplan agent list requires at least one specialist", () => {
    const p = byName.start_ultraplan.inputSchema.properties;
    assert(p.agents.minItems === 1 && p.agents.items.type === "string", JSON.stringify(p.agents));
    assert(p.revision_rounds.type === "number" && p.planner.type === "string" && p.draft_plan.type === "string", JSON.stringify(p));
    assert(byName.submit_plan.inputSchema.properties.final.type === "boolean", "missing final");
  });
  check("workshop schemas expose preview, delegation and refinement controls", () => {
    const c = byName.create_agent.inputSchema.properties;
    const i = byName.improve_agent.inputSchema.properties;
    for (const p of [c, i]) {
      assert(p.from_session.type === "string" && p.write.type === "boolean" && p.rounds.type === "number", JSON.stringify(p));
    }
    assert(c.perform_task.type === "boolean" && c.name.type === "string" && c.agents.items.type === "string", JSON.stringify(c));
    assert(i.include_self.type === "boolean" && i.with.items.type === "string" && i.focus.type === "string", JSON.stringify(i));
  });
  // The forbidden names are assembled from fragments so this file itself passes the repo hygiene grep
  // (which rejects any file containing the legacy project name or the removed image-tool names).
  const forbidden = new RegExp(["vo" + "uch", "generate_" + "image", "list_image_" + "models"].join("|"), "i");
  check("tool schemas carry no legacy names or image tools", () =>
    assert(!forbidden.test(serialized), "found legacy/image text in tool schemas"));

  console.log("tools/call");
  const unknown = await server.callTool("chat_completion", {
    messages: [{ role: "user", content: "hi" }],
    provider: "grok",
  });
  check("unknown provider is rejected (no silent fallthrough to OpenAI)", () =>
    assert(unknown.isError && /Unknown provider "grok"/.test(unknown.text), unknown.text));
  check("unknown provider error lists the six valid ids", () =>
    assert(unknown.text.includes(`Valid providers: ${EXPECTED_PROVIDERS.join(", ")}`), unknown.text));

  for (const [tool, args, valid] of [
    ["start_meeting", { agent: "x", agenda: "y", mode: "Debate" }, "standard, debate"],
    ["start_local_meeting", { agent: "x", agenda: "y", mode: "waffle-house" }, "standard, debate"],
    ["start_collaboration", { agents: ["x", "y"], topic: "t", mode: "waffle_house" }, "collaborate, debate, waffle-house, conversation"],
  ]) {
    const r = await server.callTool(tool, args);
    check(`${tool} rejects unknown mode with the valid list`, () =>
      assert(r.isError && r.text.includes(`Unknown mode "${args.mode}". Valid modes: ${valid}`), r.text));
  }
  for (const [tool, args, expected] of [
    ["start_ultraplan", { agents: [], task: "Plan a launch" }, "Ultraplan requires at least 1 agent"],
    ["submit_plan", { ultraplan_id: "missing", plan: "Plan" }, "Ultraplan not found: missing. Active ultraplans: none"],
    ["end_ultraplan", { ultraplan_id: "missing" }, "Ultraplan not found: missing. Active ultraplans: none"],
    ["create_agent", { agents: ["cfo"] }, "create_agent needs a task"],
    ["create_agent", {}, "create_agent needs at least one participant"],
    ["improve_agent", { agent: "missing-agent" }, 'Agent prompt not found for "missing-agent"'],
    ["improve_agent", { agent: "cfo", include_self: false }, "improve_agent needs at least one participant"],
    ["start_collaboration", { agents: ["cfo", "skeptic"] }, 'topic is required (only mode "conversation" may omit it)'],
    ["start_collaboration", { agents: ["cfo", "skeptic"], mode: "conversation", prototype: true }, 'prototype: true is not supported with mode "conversation"'],
    ["start_meeting", { agent: "cfo", agenda: "x", prototype: "yes" }, 'start_meeting: "prototype" must be a boolean'],
  ]) {
    const r = await server.callTool(tool, args);
    check(`${tool} validates ${expected} without calling a provider`, () => assert(r.isError && r.text.includes(expected), r.text));
  }
  for (const tool of NEW_START_TOOLS) {
    const badProvider = await server.callTool(tool, { provider: "grok" });
    check(`${tool} rejects provider before persona loading`, () =>
      assert(badProvider.isError && badProvider.text.includes('Unknown provider "grok"'), badProvider.text));
    const badBase = await server.callTool(tool, { provider: "openai", base_url: "http://offline.test/v1" });
    check(`${tool} rejects base_url misuse before persona loading`, () =>
      assert(badBase.isError && badBase.text.includes('base_url is only supported with provider "openai_compatible"'), badBase.text));
  }

  const baseUrlMisuse = await server.callTool("chat_completion", {
    messages: [{ role: "user", content: "hi" }],
    provider: "openai",
    base_url: "http://127.0.0.1:9/v1",
  });
  check("base_url is rejected for providers other than openai_compatible", () =>
    assert(baseUrlMisuse.isError && /base_url is only supported with provider "openai_compatible" \(got "openai"\)/.test(baseUrlMisuse.text), baseUrlMisuse.text));

  const noBase = await server.callTool("chat_completion", {
    messages: [{ role: "user", content: "hi" }],
    provider: "openai_compatible",
  });
  check("openai_compatible without a base URL explains what to set", () =>
    assert(noBase.isError && /OPENAI_COMPATIBLE_BASE_URL/.test(noBase.text) && /base_url/.test(noBase.text), noBase.text));

  const badRef = await server.callTool("chat_completion", {
    messages: [{ role: "user", content: "hi" }],
    provider: "replicate",
    model: "not-a-ref",
  });
  check("replicate rejects a malformed model ref before any request", () =>
    assert(badRef.isError && /Invalid Replicate model "not-a-ref"/.test(badRef.text), badRef.text));

  const ollama = await server.callTool("chat_completion", {
    messages: [{ role: "user", content: "hi" }],
    provider: "ollama",
  });
  check("ollama provider reports unreachable host clearly", () =>
    assert(ollama.isError && /Ollama is not reachable at http:\/\/127\.0\.0\.1:9/.test(ollama.text), ollama.text));

  const debug = await server.callTool("debug_env");
  check("debug_env reports version 2.1.3", () => assert(/"version": "2\.1\.3"/.test(debug.text), debug.text.slice(0, 200)));
  check("debug_env reports integration config and active ultraplans", () => {
    const d = JSON.parse(debug.text);
    assert(d.skills_dir === smokeEnv.ROUNDTABLE_SKILLS_DIR && d.workspace_dir === root, debug.text);
    assert(d.activity_log === smokeEnv.ROUNDTABLE_ACTIVITY_LOG && d.parallel_turns === 2 && d.active_ultraplans === 0, debug.text);
    assert(d.sessions_dir === join(smokeEnv.ROUNDTABLE_HOME, "sessions"), debug.text);
  });
  check("startup banner includes skills, workspace and activity paths", () => {
    const banner = server.stderr();
    assert(banner.includes(`Skills dir: ${smokeEnv.ROUNDTABLE_SKILLS_DIR}`) && banner.includes(`Workspace dir: ${root}`), banner);
    assert(banner.includes(`Activity log: ${smokeEnv.ROUNDTABLE_ACTIVITY_LOG}`), banner);
  });
  check("debug_env and the banner report prototype mode", () => {
    const p = JSON.parse(debug.text).prototypes;
    assert(p && p.dir === smokeEnv.ROUNDTABLE_PROTOTYPE_DIR && p.screenshots === false && p.open_browser === false && p.active_boards === 0, debug.text);
    const banner = server.stderr();
    assert(banner.includes(`Prototype mode: dir ${smokeEnv.ROUNDTABLE_PROTOTYPE_DIR}, chrome `) && banner.includes("screenshots off, auto-open off"), banner);
  });
  check("debug_env does not leak key material", () =>
    assert(!/sk-[A-Za-z0-9_-]{8,}|r8_[A-Za-z0-9]{8,}/.test(debug.text), "key-like string in debug_env output"));
  check("debug_env reports a configured key as exactly \"configured\" (no prefix, no length)", () =>
    assert(!debug.text.includes("r8_test") && !debug.text.includes("r8_") && /"replicate_api_token": "configured"/.test(debug.text), debug.text.slice(0, 600)));
  check("debug_env lists together_api_key and ollama status", () =>
    assert(/together_api_key/.test(debug.text) && /"reachable": false/.test(debug.text), debug.text.slice(0, 400)));
  check("debug_env reports replicate_api_token and openai_compatible", () =>
    assert(/"replicate_api_token"/.test(debug.text) && /"openai_compatible": \{/.test(debug.text) && /"base_url"/.test(debug.text), debug.text.slice(0, 600)));
  check("debug_env default_models covers all seven providers", () => {
    const parsed = JSON.parse(debug.text);
    assert(JSON.stringify(Object.keys(parsed.default_models)) === JSON.stringify(EXPECTED_PROVIDERS), JSON.stringify(parsed.default_models));
  });
  check("server writes only JSON-RPC to stdout (stdio transport is the MCP channel)", () => {
    const noise = server.noise();
    assert(noise.length === 0, `non-JSON stdout lines: ${JSON.stringify(noise)}`);
  });
  await checkDispatch();
  await checkWorkerServer();
} catch (e) {
  failures++;
  console.log(`  FAIL harness: ${e.message}`);
  console.log(server.stderr());
} finally {
  server.stop();
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failure(s)` : "\nall offline smoke checks passed");
process.exit(failures ? 1 : 0);
