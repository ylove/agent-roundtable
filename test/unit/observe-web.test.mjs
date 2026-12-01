import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { OBSERVE_JS, OBSERVE_CSS, observeAside, observeToggle } from "../../dist/observe/web-assets.js";
import { inlineProblems } from "./helpers.mjs";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/observe/snapshot.json", import.meta.url), "utf8"));

function harness({ stored, throwing = false, url = "observe.json" } = {}) {
  class Element {
    children = []; textContent = ""; listeners = {}; attrs = {}; hidden = false;
    classList = { toggle() {} };
    appendChild(child) { this.children.push(child); return child; }
    replaceChildren() { this.children = []; }
    setAttribute(key, value) { this.attrs[key] = value; }
    getAttribute(key) { return this.attrs[key]; }
    addEventListener(key, fn) { this.listeners[key] = fn; }
    focus() {}
    text() { return [this.textContent, ...this.children.map(c => c.text())].join("\n"); }
  }
  const aside = new Element(), toggle = new Element(), close = new Element(), body = new Element();
  aside.attrs["data-observe-url"] = url;
  aside.querySelector = selector => selector === ".observe-close" ? close : body;
  const intervals = [], writes = [], requests = [], events = {};
  let next = fixture, failure = false, now = Date.parse(fixture.at);
  const document = { hidden: false, body: new Element(), getElementById: () => aside, querySelector: () => toggle, createElement: () => new Element(), addEventListener: (name, fn) => { events[name] = fn; } };
  vm.runInNewContext(OBSERVE_JS, {
    document, location: { href: "http://localhost/cap/", origin: "http://localhost" }, URL,
    Date: class extends Date { static now() { return now; } },
    localStorage: { getItem() { if (throwing) throw Error("storage"); return stored; }, setItem(k, v) { if (throwing) throw Error("storage"); writes.push([k, v]); } },
    fetch: async (url, options) => { requests.push([url, options]); if (failure) throw Error("offline"); return { ok: true, json: async () => next }; },
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
  });
  return { aside, toggle, close, body, writes, requests, document, events,
    flush: () => new Promise(resolve => setImmediate(resolve)),
    tick() { now += 1000; intervals.find(i => i.ms === 1000).fn(); },
    async poll(value, fail = false) { next = value; failure = fail; await intervals.find(i => i.ms === 1500).fn(); },
  };
}

test("observe assets use external, text-only DOM updates and escaped skeletons", () => {
  for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /eval\s*\(/, /new Function/, /\.style/, /\bon\w+\s*=/i, /set(?:Interval|Timeout)\s*\(\s*["']/]) assert.doesNotMatch(OBSERVE_JS, pattern);
  assert.deepEqual(inlineProblems(observeAside('\"><script>alert(1)</script>') + observeToggle()), []);
  assert.match(observeAside('\"><script>'), /data-observe-url="&quot;&gt;&lt;script&gt;"/);
  assert.match(observeToggle(), /disabled/);
  assert.match(OBSERVE_CSS, /white-space:nowrap;overflow-x:auto/);
});

test("fixture renders sections and hostile strings as bounded text with ticking elapsed time", async () => {
  const h = harness(); await h.flush();
  for (const title of ["Live cost", "Sessions", "Agents", "Tasks / steps", "By model", "Local models", "Host quota and context", "No price"]) assert.ok(h.body.text().includes(title), title);
  assert.equal(h.aside.hidden, false);
  const before = h.body.text(); h.tick(); assert.notEqual(h.body.text(), before);
  const hostile = structuredClone(fixture); hostile.sessions[0].title = '<script>alert("text")</script>';
  hostile.sessions[0].rows[0].current = "x".repeat(400);
  await h.poll(hostile);
  assert.ok(h.body.text().includes(hostile.sessions[0].title));
  assert.ok(!h.body.text().includes("x".repeat(201)));
  assert.ok(h.requests.every(([url, options]) => url === "observe.json" && options.cache === "no-store"));
  await h.poll(null, true); assert.ok(h.body.text().includes("Update failed")); assert.ok(h.body.text().includes(hostile.sessions[0].title));
  await h.poll({ v: 2 }); assert.ok(h.body.text().includes(hostile.sessions[0].title));
});

test("open state persists, never auto-closes, and disables reopening with no live sessions", async () => {
  const h = harness(); await h.flush();
  await h.poll({ ...fixture, live: 0 }); assert.equal(h.aside.hidden, false);
  h.close.listeners.click(); assert.equal(h.aside.hidden, true); assert.equal(h.toggle.disabled, true);
  assert.deepEqual(h.writes.at(-1), ["roundtable.observe.open", "0"]);
  await h.poll(fixture); assert.equal(h.aside.hidden, true); assert.equal(h.toggle.disabled, false);
  h.toggle.listeners.click(); assert.equal(h.aside.hidden, false);
  assert.deepEqual(h.writes.at(-1), ["roundtable.observe.open", "1"]);
  for (const stored of ["0", "1"]) { const h = harness({ stored }); await h.flush(); assert.equal(h.aside.hidden, stored === "0"); }
  const unavailable = harness({ throwing: true }); await unavailable.flush(); unavailable.close.listeners.click();
});

test("hidden pages do not poll and absolute or foreign URLs are rejected", async () => {
  const h = harness(); await h.flush(); h.document.hidden = true;
  await h.poll(fixture); assert.equal(h.requests.length, 1);
  h.document.hidden = false; await h.events.visibilitychange(); await h.flush(); assert.equal(h.requests.length, 2);
  for (const url of ["https://evil.example/observe.json", "//evil.example/observe.json", "http://localhost/observe.json"]) { const h = harness({ url }); await h.flush(); assert.equal(h.requests.length, 0); }
});
