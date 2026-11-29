# Workspace Rules — Alpine Ski Bowl Simulator

## Always Run Servers in Detached Mode
- Always start the development or preview server on port `5189` in **detached mode** (`pnpm dev:detach` with `IsDaemon: false`), never as a blocking foreground command or a conversation-bound daemon task (`IsDaemon: true`).
- Use `pnpm dev:status` to check health (`http://localhost:5189/`, PID in `/tmp/alpine-ski-5189.pid`, logs in `/tmp/alpine-ski-5189.log`) and `pnpm dev:stop` to stop it cleanly.

## Discord workflow

Main serves `#ski-sim`. Follow the [shared Discord workflow](/Users/agikee/nextsteps/discord-bridge/docs/project-workflow.md).

Read `docs/` before scoping work. Verify slices with `pnpm build`, `pnpm test`, `pnpm test:browser`, and `pnpm validate:laps` as applicable. Request approval for external publishing, paid APIs, or deletion of validation or feedback datasets.
