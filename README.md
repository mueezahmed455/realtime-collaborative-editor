# realtime-collaborative-editor

[![CI](https://github.com/mueezahmed455/realtime-collaborative-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/mueezahmed455/realtime-collaborative-editor/actions/workflows/ci.yml)

Zero-dependency TypeScript core for collaborative text editing, built on Node.js 24 native TypeScript execution and `node:test`.

## Scope

Implements a from-scratch **RGA (Replicated Growable Array) sequence CRDT** and an ephemeral **presence/awareness state manager** (not a wrapper around Yjs or Automerge). React UI and WebSocket relay transport are future layers.

## Design

- **`src/rga.ts`** — `RgaDocument` with Lamport IDs `{ counter, siteId }`:
  - `insertAt(index, char)` emits causal `InsertOp { type: "insert", id, parentId, value }`.
  - `deleteAt(index)` emits idempotent tombstone `DeleteOp { type: "delete", targetId }`.
  - `apply(op)` enforces deterministic tie-breaking (higher Lamport counter, then higher `siteId` in UTF-16 code-unit order) for strong eventual consistency.
  - Buffers out-of-order inserts/deletes whose `parentId` or `targetId` has not arrived yet and flushes dependent chains iteratively when dependencies arrive.
  - `text()` returns visible characters excluding tombstones.
- **`src/presence.ts`** — `PresenceManager` with `updateCursor`, `expireStale`, and `listActive` for cursor/selection tracking with TTL expiry and stale-update rejection.

## Usage

Requires Node.js >= 24.

```sh
npm test
npm run demo
```

Or directly:

```sh
node --test
node src/demo.ts
```
