# Workspace Rules — Alpine Ski Bowl Simulator

## Always Run Servers in Detached Mode
- Always start the development or preview server on port `5189` in **detached mode** (`pnpm dev:detach` with `IsDaemon: false`), never as a blocking foreground command or a conversation-bound daemon task (`IsDaemon: true`).
- Use `pnpm dev:status` to check health (`http://localhost:5189/`, PID in `/tmp/alpine-ski-5189.pid`, logs in `/tmp/alpine-ski-5189.log`) and `pnpm dev:stop` to stop it cleanly.

## Discord Bridge (`#ski-sim`) & Event-Driven `ops/` Workflow

`🟦 Main · Ski Sim` is connected to Jeff's private Discord channel **`#ski-sim`** via `/Users/agikee/nextsteps/discord-bridge`. Keep operational bridge state in local `ops/`.

### Outbound Communication (`discord-post`) — Silent Except Real Blockers & One Goal Wrap-Up

Plain Paseo terminal output is **not** visible in Discord, and **`#ski-sim` stays silent during autonomous work** (`discord-bridge` suppresses unsolicited mid-run status posts with exit code `3`):

- **Direct reply when Jeff messages `#ski-sim`:** `discord-post "Concise reply"`
- **One completion report per finished goal (unpinged, receipt-verified):** `discord-post --complete --goal "<stable-goal-id>" --json "Result, checks, remaining limits, and proposed next goal."` (require `deliveryStatus: "sent"` or `duplicate_noop` with non-empty `messageIds` before marking reporting complete; never mint a new goal ID, blindly resend on `unknown`, or fake `--decision`/`--hard-stop`).
- **Reversible blocker / decision fork (routed via `Overview` + Waka Principles first → 60m timer only if unresolved):** `discord-post --decision "Fork + options + Recommendation (60m default): ..."`
- **Hard-stop blocker (routed via `Overview` + Waka Principles first → owner prompt with no timeout if explicit sign-off is required):** Required before external publishing, paid API spend, or deleting validation/feedback datasets: `discord-post --hard-stop "Exact action requiring explicit owner sign-off..."`
  - Personal Waka MCP lives exclusively on `Overview` in read-only mode (never install or call `waka_add_inspiration`). Record `waka-proxy` or `owner` rulings in `ops/DECISIONS.md` and standing preferences in `ops/PRINCIPLES.md`.

### Event-Driven Rhythm (Goal Co-Planning → Silent Autonomous Run)

1. **Phase 1 — Goal Session (co-plan in `#ski-sim`):** Inspect `docs/` and `ops/PRINCIPLES.md`, resolve 1–3 top ambiguities via `discord-post`, propose a concise **Goal Contract** (Target outcome, Explicit non-goals, Planned slices), and **wait for Jeff's `"Go"`** before marking `ops/GOAL.md` `ACTIVE` *(unless Jeff explicitly authorizes immediate execution)*.
2. **Phase 2 — Autonomous Run (hands-off & silent):** Execute and verify slices (`pnpm build`, `pnpm test`, `pnpm test:browser`, `pnpm validate:laps` as applicable) until `ops/GOAL.md` Definition of Done is met, routing real blockers via `--decision` / `--hard-stop`.
3. **Phase 3 — Wrap-up & Hold:** Update `ops/LOG.md`, send **one** concise wrap-up via `discord-post --complete --goal "<stable-goal-id>" --json "..."` (verify and record its non-empty `messageIds` receipt before closing `ops/GOAL.md`), and wait for Jeff's next `"Go"` (never chain goals autonomously).
