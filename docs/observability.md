# Observability panel

The observability panel shows, while Roundtable works, what each agent is doing and what it costs: money spent so far in each currency, tokens by kind, context use, subscription quota and elapsed time. It appears in three places, all fed by the same snapshot, so they never disagree:

- **Claude Code**: a pane beside the chat, about a quarter of the width, that opens when a Roundtable session starts through the MCP tools.
- **The terminal**: a block pinned below the transcript of a table command such as `roundtable duel`.
- **The web UIs**: a sidebar in the `roundtable serve` index and in the live duel room.

## What it shows

| Item | Meaning |
| --- | --- |
| **Cost** | One total per currency, never converted: `$0.4182`, or `US$1.2346 + €0.4512` when prices are in different currencies. Sub-cent amounts keep their digits (`$0.000012`). The part that is estimated (a priced token count rather than a provider-reported cost) is shown as `(est. …)`. |
| `$ --` | Tokens of a model with no known price. The panel names the model and the command that sets a price. |
| `free` | A local model (Ollama, or an OpenAI-compatible endpoint you marked free). Local models are also listed apart. |
| **Tokens** | As Claude Code shows them (`456.2k`, `1.2M`): new input, cache reads (with the cache share of the prompt), cache writes, output, and reasoning where the provider reports it (OpenAI and DeepSeek reasoning, Codex, Antigravity thinking). Reasoning is part of output and is never counted twice. |
| **Cache savings** | What cache reads saved against new input, where both prices are known. |
| **Context** | The last call's prompt against the model's context window, where the window is known. |
| **Cap, budget** | A session's `max_usd` cap or a heads-down run's budget, and how much of it is used. Caps are in USD; spend priced in another currency counts at a conservative USD estimate. |
| **Agents** | Each seat, worker, orchestrator and runner: model, tokens, cost, context, and what it is working on now (a round, stage, turn or task, never message text). |
| **Tasks** | Heads-down tasks with their tokens, cost, elapsed time and shell commands (count, failures, time), kept apart from agents; for sessions at the table, each round or stage. |
| **Totals** | By agent, by task, by model and by provider, plus the whole workflow. |
| **Quota** | Claude Code's 5-hour and 7-day windows (Pro, Max and Ultra plans), with their reset times and the points used since the session started. These are account-wide: one process's share is not measurable, so the panel never claims one. Codex plan limits are not shown yet. |
| **Elapsed** | How long each session and task has run. |

## In Claude Code

The plugin (`claude plugin install agent-roundtable@agent-roundtable`) adds the pane. When a session starts through `start_meeting`, `start_local_meeting`, `start_collaboration`, `start_duel`, `casting_call`, `start_ultraplan` or `execute`, the pane opens beside the chat with tabs **Live · Agents · Tasks · Models · Quota** on one row (they shorten rather than wrap in a narrow pane).

- It closes by itself about ten seconds after the session's last turn: when a duel or casting call returns, when `end_meeting` or `end_collaboration` ends a meeting or collaboration, when a collaboration completes its rounds or an ultraplan is finalized, or when a heads-down run finishes.
- A pane you opened yourself never closes by itself. Closing the pane by hand keeps it closed for that session.
- Reopen it with `/roundtable-panel`, or from the band above the prompt: press **Ctrl+X Tab**, then **o**.
- Claude Code docks a pane beside the chat in its fullscreen layout from 144 columns (110 once you have opened the pane before). Elsewhere the band offers the pane instead of opening it unasked.
- The pane reads the read-only [`observe`](tools.md#observe) tool about once a second, and Claude Code's own quota and context figures. It makes no network requests, writes no files and runs no processes.

## In the terminal

Table commands draw the panel below the streaming transcript on a terminal:

```sh
roundtable duel 'A pocket planner' --team-a designer,builder --team-b marketer,skeptic --judges cfo
```

The transcript keeps scrolling above; the panel is redrawn in place every second. When the session ends, the panel stops and its last frame stays on screen above your prompt. `--panel auto` (the default) draws it on a terminal outside CI and without `--json`; `--panel off` turns it off; `--panel on` also prints a one-shot summary when the output is not a terminal. It works with `duel`, `debate`, `waffle`, `meeting` and `cast`, and with `duel --resume`. NDJSON output is never mixed with the panel.

## In the web UIs

The `roundtable serve` index and the live duel room have a sidebar with the same information. Close it with **×**; reopen it with the chart icon in the page header. The icon is disabled while nothing is running and the sidebar is closed. The sidebar never closes by itself, so you can review a finished session; your open or closed choice is remembered in the browser. On a tailnet bind the index leaves out host quota and cost.

## Prices

Prices come from a built-in table (Anthropic, OpenAI, DeepSeek and some others, each with its source and date), prices fetched from OpenRouter and Together when you use them, your own price file, and `ROUNDTABLE_PRICING_FILE`, in that order of precedence. A price may carry a currency and a context window:

```sh
roundtable pricing list
roundtable pricing set house-model --input 1 --output 4 --currency EUR --context 128000 --provider openai_compatible
```

See [configuration](configuration.md#model-pricing) for the file format and price fetching.

## Where the data comes from

Everything is read on this machine: the table ledger every metered call writes, each MCP server's live-session file, the duel and casting registry, heads-down run state, and the figures the `roundtable statusline` command saves from Claude Code. The snapshot holds counts, money, names and states only: never message text, prompts, file paths or capability URLs. Every string is cleaned of control and bidirectional characters and scrubbed, and the snapshot is bounded (at most 20 sessions and 128 KiB).
