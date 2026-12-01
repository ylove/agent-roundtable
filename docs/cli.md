# CLI reference

The `agent-roundtable` binary is `dist/index.js`. With no arguments it starts the orchestrator MCP stdio server. From a source checkout, replace `agent-roundtable` with `node dist/index.js`. Requires Node 22.19+.

| Subcommand | Arguments | Purpose |
| --- | --- | --- |
| `mcp` | none, or `--worker --execution <exe> --agent <id> --token-file <path>` | Start an orchestrator or authenticated worker MCP server. |
| `hook` | `pre-tool-use` | Run the worker lease hook on hook JSON from stdin. |
| `run` | `<exe>` | Run a heads-down runner; normally started by `execute`. |
| `watch` | `<exe> --as <orchestrator> [--timeout-min 50]` | Wait for one orchestrator wake and print one JSON line. |
| `status` | `<exe-or-tag> [--json]` | Show tasks, budget, escalations, runner and watchers. |
| `verify` | `<exe> [--json]` | Verify execution and global audit chains. |
| `purge` | `<exe> --confirm` | Delete a terminal run's worktrees, branches and log. |
| `statusline` | `[--agents N] [--plain] [--no-host]` | A Claude Code `statusLine` command: the host's line, the roundtable's spend, the busiest agents. Always exits 0. |
| `usage` | `[--json] [--watch]` | Who is using what, on which platform, with measured / reported / estimated labels. `--watch` refreshes every 2 s. |
| `pricing` | `list [--json]`, `set <model> --input <n> --output <n> [options]`, `unset <model> [--provider <id>]` | Inspect recent model prices and edit the private user price file. |
| `stop` | `<agent> [--execution <exe> \| --session <id>] [--reason <text>]` | Stop one agent: a heads-down worker or an at-the-table session. |
| `serve` | `[--detach] [--no-keep-runners] [--bind loopback\|tailnet]`, `status`, `stop`, `--print-service launchd\|systemd` | Local supervisor and read-only index. [Long-running runs](long-running.md). |
| `down` | none | Stop the local service. Alias of `serve stop`, with the same output. |
| `notify` | `init ntfy`, `test` | Set up and test private check-in channels. [Setup](long-running.md#private-check-in-channels). |
| `runtimes` | `[--json]` | List installed CLI runtimes, paths and versions. See [CLI runtimes](runtimes.md). |
| `agents` | `[--json]`, `import <absolute file\|dir>`, `starter`, or `--open [--no-hold]` | Browse and import personas or open the local drop zone. See [agents library](agents-library.md). |
| `postmortem` | `pending [--project <dir>] [--json]` or `signoff <pm> --by <identity> <artifact-id>... [--json]` | Review pending text and hashes, then sign off exactly the selected ids. [Postmortem sign-off](modes/postmortem.md#signing-off-persisted-lessons). |
| `up` | `[--setup] [--no-input] [--no-serve] [--open] [--check-keys]` | First-run setup (terminal only), the doctor, then the local service and the next steps. [Getting started](getting-started.md#quick-start-roundtable-up). |
| `doctor` | `[--json] [--check-keys]` | One line per check: Node, bundled undici, git, `bin` (roundtable on PATH, advisory), provider keys (names only), runtimes, Docker, Chrome. Exit 0 when Node, git and a key pass. |
| `--version` | `-v`, `version` | Print the version. |
| `help` | `--help`, `-h` | Print usage. |

`doctor` reports an informational Node update notice for bundled undici versions covered by GHSA-xjj6-f33q-929c. Outbound requests already use the pinned npm undici package through global `fetch`, including the runner, workers and serve supervisor. The notice does not change the command's exit status; `--json` includes it as a nonessential check.

`doctor` and `up` also show an informational postmortem review notice when a project has items pending or lessons accepted before sign-off. Legacy lessons keep flowing into prompts; review with `roundtable postmortem pending --project <dir>` and `postmortem(action: "lessons", project)`. This notice does not affect exit status.

These are the named subcommands for heads-down runs, usage, runtime detection and the agents library of `src/cli.ts`; no arguments is an alias for `mcp`. The binary also dispatches table and connector commands, listed next. Unknown, repeated and valueless flags are refused, except `--help` or `-h`, which print the usage (or the command's own help where it has one). `hook` and `mcp` keep strict parsing, because Claude Code reads the hook's exit code and an MCP client reads `mcp`'s stdout. Execution ids are the `exe-…` values returned by the tools, not contract ids.

```sh
agent-roundtable help
agent-roundtable usage
agent-roundtable stop cfo --reason "that is enough"
agent-roundtable status <execution-id> --json
agent-roundtable watch <execution-id> --as main --timeout-min 50
agent-roundtable verify <execution-id> --json
```

`watch` waits for at most 50 minutes by default, accepts a positive timeout up to 1440 minutes, and exits after each wake. Run the exact command returned by `execute` in the background and re-arm it after handling the result. Errors go to stderr. See the [heads-down guide](heads-down.md#watch-and-status).

`statusline` reads the host's JSON on stdin, prints at most three lines within about 150 ms and exits 0 whatever happens (a status line must never show a stack trace); it ignores unknown flags and keeps a 2-second cache. `usage` prints a friendly report, or the usage view as JSON for scripts. `stop` needs no scope when the agent name is unambiguous; otherwise it names the places (`--execution`, `--session`) and exits 1. Setup, vocabulary and examples: the [usage guide](usage.md).

`run` is detached when started by the tools and survives MCP shutdown. It recovers state before scheduling work and exits when finished or after six hours fully paused. `status` inspects the run; the MCP `execution_status` tool provides the richer focused views and ensures runner liveness.

The generated worker configuration invokes `mcp --worker`; its token file is single-use and must be in the execution's expected agent directory. You normally never invoke it manually. The worker server has 8 tools and skips dotenv. The default and explicit orchestrator `mcp` forms have 49 tools and keep the host's umask. Heads-down processes (`run`, `watch`, `status`, `verify`, `purge`, worker MCP and hook) use umask 0077 and explicit private state modes.

Exit status of the subcommands above is 0 for success, 1 for a refusal or failed verification, and 2 for usage errors or a denied hook. `statusline` always exits 0. The hook fails closed on errors. `verify` reports incomplete trailing writes separately from chain corruption. `purge` refuses running or paused runs; the confirmation flag authorizes deleting the terminal run and is audited. Abort or resume a live run through `control_execution` first.

## Table commands

`roundtable` and `agent-roundtable` are the same binary (`bin` in `package.json`); the table commands are written with `roundtable` in these docs. They run at the table from a terminal and are described in [at the table from the terminal](table-cli.md).

| Command | Arguments | Purpose |
| --- | --- | --- |
| `cast` | `"<brief>" [--agents a,b,...] [--agents-dir <abs>] [--seats N] [--dry-run] [--json]` | Audition personas and recommend a cast; see [Casting Call](modes/casting-call.md). |
| `duel` | `<brief> --team-a <a,...> --team-b <c,...> --judges <j,...> [--kind web\|code\|diagram\|text] [--criteria "a,b"] [--rounds 1\|2] [--open] [--no-room] [--no-hold] [--json] [--seat ...] [--mix auto\|cheap] [--preflight\|--no-preflight] [--turn-timeout S] [--max-seconds S] [--agents-dir DIR]`; or `--dry-run`; or `--replay <archive> [--speed N]` | Two teams build competing artifacts, judges assess them, dissents are recorded. See [duel](modes/duel.md). |
| `debate`, `waffle`, `meeting` | `<topic> --agents <a,b,...> [--rounds N] [--seat ...] [--mix ...] [--duel duel-<id> [--no-duel-source]] [--json]` | Stream a collaboration (debate, waffle-house, collaborate) with per-seat models and spend. With `--duel` the topic may be omitted. |
| `preview` | `start <exe> <task>` or `start --prototype <dir>` `[--script dev\|start\|preview] [--port N] [--display live\|click\|screenshot]`; `list [--json]`; `stop <id>` | Run a task's or a prototype's dev server in a locked-down container on `127.0.0.1`. Display overrides `ROUNDTABLE_PREVIEW_DISPLAY`; defaults to `live` when started from an interactive terminal, `click` otherwise. See [previews](previews.md). |
| `config` | `show`, or `set env-file\|agents-dir <absolute-path>` | Save the env-file and persona-directory settings; `show` prints only set or unset. See [configuration](configuration.md#saved-cli-settings-and-env-files). |
| `connectors` | `trust <name>` | Clear a configured connector's tool pin so its next table start records the current list. See [metadata and pinning](connectors.md#metadata-and-pinning). |

Every table command accepts `--help`. Exit codes are 0 for completion or tie, 1 for failure or interruption, and 2 for usage errors or missing credentials.

See [configuration](configuration.md), [contracts and execution](heads-down.md), and [registration examples](getting-started.md#registering-with-claude-code).

## Credential references and connectors

`roundtable config set secret <ENV_NAME> <secret://ref>` and `config unset secret <ENV_NAME>` manage credential references. `roundtable secrets check` prints each reference name with `ok` or a safe reason and exits 1 on failure.

`roundtable config set connector <name> --command <absolute-path> [--arg value] [--env VAR=value] [--tool name]` configures a stdio MCP server; `--arg`, `--env` and `--tool` repeat. `--tool` lets seats at the table call that non-read-only tool (see [connectors at the table](connectors.md#at-the-table)). Credential-shaped env names require references. Remove it with `config unset connector <name>`. `config show` lists reference backends and connector/env names without values or locators. See [secrets](secrets.md) and [worker connectors](connectors.md).

`roundtable config set notify.<key> <value>` sets allowlisted private check-in options; credentials must be `secret://` references. `status` also accepts an unambiguous six-character run tag. See [long-running runs](long-running.md).

`roundtable connectors trust <name>` clears that configured connector's accepted tool digest. After reviewing a tool-list change, run it to record the current list on the next table start. It also rewrites an unreadable or invalid pin file. See [metadata and pinning](connectors.md#metadata-and-pinning).

## Postmortem review

`ROUNDTABLE_LESSON_SIGNOFF=human` limits sign-off to the CLI. The CLI works in both `any` and `human` modes. This stops MCP sign-off, including prompt-injected calls. It is not a sandbox; agents with shell access can still run the CLI.

`roundtable postmortem pending [--project <dir>] [--json]` lists the current project's pending artifact ids, kinds, targets, text and hashes. A project key also works for `--project`.

`roundtable postmortem signoff <pm> --by <identity> <artifact-id>... [--json]` signs off the explicit pending ids, leaving the rest pending. The identity comes from the person accepting the lessons and must match the frozen contract's orchestrator for an execution. Repeated signed-off ids are reported without reapplying them. Exit codes are 0 for success, 1 for refusal or a failed application, and 2 for usage errors. See [persisted lesson sign-off](modes/postmortem.md#signing-off-persisted-lessons).

## Model pricing

`roundtable pricing list [--json]` shows effective rates, currency, context and source for models in today's and yesterday's table ledger, followed by missing-price commands.

```sh
roundtable pricing set house-model --input 1 --output 4 --cache-read 0.1 --cache-write 1.25 --currency EUR --context 128000 --provider openai_compatible
roundtable pricing list
roundtable pricing unset house-model --provider openai_compatible
```

`set` requires input and output rates per million tokens, each finite and between 0 and 100000. Cache rates, three-letter uppercase currency (default USD), context window and provider are optional. `set` and `unset` atomically update `<ROUNDTABLE_HOME>/pricing.json` with mode 0600; they refuse with exit 2 while `ROUNDTABLE_PRICING_FILE` is set and direct you to edit that file. `roundtable pricing --help` prints all options. See [pricing configuration](configuration.md).
