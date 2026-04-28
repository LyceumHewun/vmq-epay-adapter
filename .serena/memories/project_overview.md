# Project Overview
- Name: vmq-epay-adapter
- Purpose: Bun/TypeScript adapter that accepts 易支付 V1 gateway requests from a card/shop platform, forwards payment creation to v免签, and converts v免签 return/notify callbacks back into 易支付-style notifications.
- Main entry: `src/server.ts`.
- Key areas: config loading (`src/config.ts`), SQLite order storage (`src/db.ts`), HTML responses (`src/html.ts`), signing (`src/signature.ts`), v免签 client helpers (`src/vmq.ts`), shared types (`src/types.ts`).
- Tests: `tests/server.test.ts`, `tests/signature.test.ts`.
- Runtime data: SQLite files under `data/` are local generated files and should not be committed.