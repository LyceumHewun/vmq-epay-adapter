# Task Completion
- Keep changes surgical and aligned with existing Bun/TypeScript ESM style.
- Before committing code changes, run `bun test` and `bun run typecheck` when feasible.
- Do not commit local `.env`, `node_modules/`, or runtime SQLite files from `data/`.
- Commit lockfile `bun.lock` when dependency state changes or for an initial project snapshot.