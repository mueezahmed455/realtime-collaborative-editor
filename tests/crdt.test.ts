import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PresenceManager } from "../src/presence.ts";
import { RgaDocument, type RgaOp } from "../src/rga.ts";

function insertString(doc: RgaDocument, index: number, value: string): RgaOp[] {
  const ops: RgaOp[] = [];
  let offset = index;
  for (const ch of value) {
    ops.push(doc.insertAt(offset++, ch));
  }
  return ops;
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe("RgaDocument", () => {
  it("supports single-site insert, delete, and Unicode characters", () => {
    const doc = new RgaDocument("s1");
    insertString(doc, 0, "helo");
    doc.insertAt(2, "l");
    assert.equal(doc.text(), "hello");

    doc.insertAt(5, "😀");
    assert.equal(doc.text(), "hello😀");

    doc.deleteAt(1);
    assert.equal(doc.text(), "hllo😀");
    doc.deleteAt(4);
    assert.equal(doc.text(), "hllo");
  });

  it("validates siteId, indices, and single-char inputs", () => {
    assert.throws(() => new RgaDocument(""), RangeError);
    const doc = new RgaDocument("s1");
    assert.throws(() => doc.insertAt(1, "a"), RangeError);
    assert.throws(() => doc.insertAt(-1, "a"), RangeError);
    assert.throws(() => doc.insertAt(0, ""), RangeError);
    assert.throws(() => doc.insertAt(0, "ab"), RangeError);
    assert.throws(() => doc.deleteAt(0), RangeError);
  });

  it("converges identically for concurrent inserts at the same index under both orders", () => {
    // Higher siteId wins on equal Lamport counter.
    const a1 = new RgaDocument("alice");
    const b1 = new RgaDocument("bob");
    const opA = a1.insertAt(0, "A");
    const opB = b1.insertAt(0, "B");

    a1.apply(opB);
    b1.apply(opA);
    assert.equal(a1.text(), "BA");
    assert.equal(b1.text(), "BA");

    // Higher Lamport counter wins over siteId at the same parent.
    const r1 = new RgaDocument("a");
    const r2 = new RgaDocument("z");
    const seed = r1.insertAt(0, "x");
    r2.apply(seed);
    const bump = r1.insertAt(1, "y");
    const higherCounter = r1.insertAt(1, "1");
    const lowerCounter = r2.insertAt(1, "2");

    const order1 = new RgaDocument("o1");
    const order2 = new RgaDocument("o2");
    for (const op of [seed, bump, higherCounter, lowerCounter]) order1.apply(op);
    for (const op of [seed, bump, lowerCounter, higherCounter]) order2.apply(op);
    assert.equal(order1.pendingCount(), 0);
    assert.equal(order2.pendingCount(), 0);
    assert.equal(order1.text(), order2.text());
    assert.equal(order1.text(), "x12y");
  });

  it("is idempotent on duplicate inserts and deletes", () => {
    const src = new RgaDocument("a");
    const ins = src.insertAt(0, "z");
    const del = src.deleteAt(0);

    const dst = new RgaDocument("b");
    assert.equal(dst.apply(ins), true);
    assert.equal(dst.apply(ins), false);
    assert.equal(dst.text(), "z");
    assert.equal(dst.apply(del), true);
    assert.equal(dst.apply(del), false);
    assert.equal(dst.text(), "");
  });

  it("buffers out-of-order inserts and deletes and flushes automatically", () => {
    const writer = new RgaDocument("w");
    const opA = writer.insertAt(0, "a");
    const opB = writer.insertAt(1, "b");
    const opC = writer.insertAt(2, "c");
    const delB = writer.deleteAt(1);

    const reader = new RgaDocument("r");
    // Deliver delete, duplicates, and grandchild before dependencies.
    assert.equal(reader.apply(delB), false);
    assert.equal(reader.apply(delB), false);
    assert.equal(reader.apply(opC), false);
    assert.equal(reader.apply(opC), false);
    assert.equal(reader.apply(opB), false);
    assert.equal(reader.pendingCount(), 3);
    assert.equal(reader.text(), "");

    assert.equal(reader.apply(opA), true);
    assert.equal(reader.pendingCount(), 0);
    assert.equal(reader.text(), "ac");
  });

  it("preserves concurrent inserts anchored after a concurrently deleted character", () => {
    const a = new RgaDocument("a");
    const b = new RgaDocument("b");
    const init = insertString(a, 0, "xyz");
    for (const op of init) b.apply(op);

    // a deletes 'y'; b inserts '!' after 'y' before seeing the delete.
    const delY = a.deleteAt(1);
    const insBang = b.insertAt(2, "!");

    a.apply(insBang);
    b.apply(delY);

    assert.equal(a.text(), "x!z");
    assert.equal(b.text(), "x!z");
  });

  it("converges across 3 replicas under seeded random chaos with shuffling and duplicates", () => {
    const siteIds = ["alice", "bob", "carol"];

    for (let seed = 1; seed <= 20; seed += 1) {
      const rng = makeRng(seed * 1337);
      const replicas = siteIds.map((id) => new RgaDocument(id));
      const allOps: RgaOp[] = [];
      const steps = 120;

      for (let step = 0; step < steps; step += 1) {
        const actor = replicas[Math.floor(rng() * replicas.length)];
        const currentLen = [...actor.text()].length;

        if (currentLen === 0 || rng() < 0.72) {
          const pos = Math.floor(rng() * (currentLen + 1));
          const ch = String.fromCharCode(97 + Math.floor(rng() * 26));
          allOps.push(actor.insertAt(pos, ch));
        } else {
          const pos = Math.floor(rng() * currentLen);
          allOps.push(actor.deleteAt(pos));
        }

        // Occasionally gossip a random buffered subset mid-flight.
        if (rng() < 0.35 && allOps.length > 0) {
          const target = replicas[Math.floor(rng() * replicas.length)];
          const op = allOps[Math.floor(rng() * allOps.length)];
          target.apply(op);
        }
      }

      // Build a stream with duplicates and deliver distinct shuffles to all 3 replicas + observer.
      const duplicated = [...allOps];
      for (const op of allOps) {
        if (rng() < 0.4) duplicated.push(op);
      }

      const observer = new RgaDocument("observer");
      for (const replica of [...replicas, observer]) {
        for (const op of shuffle(duplicated, rng)) {
          replica.apply(op);
        }
      }

      const expected = observer.text();
      assert.equal(observer.pendingCount(), 0, `seed ${seed}: observer has pending ops`);
      for (const replica of replicas) {
        assert.equal(replica.pendingCount(), 0, `seed ${seed}: ${replica.siteId} has pending ops`);
        assert.equal(replica.text(), expected, `seed ${seed}: ${replica.siteId} diverged`);
      }

      // Re-applying shuffled ops must be a no-op.
      for (const op of shuffle(allOps, rng)) {
        assert.equal(observer.apply(op), false, `seed ${seed}: re-apply changed state`);
      }
    }
  });
});

describe("PresenceManager", () => {
  it("tracks active cursors, preserves metadata, and ignores stale timestamps", () => {
    const pm = new PresenceManager(10_000);
    const created = pm.updateCursor("alice", { anchor: 1, head: 4 }, 1_000, {
      label: "Alice",
      color: "#111",
    });
    created.cursor.head = 999;

    const updated = pm.updateCursor("alice", { anchor: 5, head: 5 }, 2_000);
    assert.deepEqual(updated, {
      userId: "alice",
      cursor: { anchor: 5, head: 5 },
      updatedAt: 2_000,
      label: "Alice",
      color: "#111",
    });

    const ignored = pm.updateCursor("alice", { anchor: 0, head: 0 }, 1_500);
    assert.equal(ignored.updatedAt, 2_000);
    assert.equal(ignored.cursor.anchor, 5);
  });

  it("expires stale users at TTL boundary and returns sorted active users", () => {
    const pm = new PresenceManager(5_000);
    pm.updateCursor("charlie", { anchor: 3, head: 3 }, 1_000);
    pm.updateCursor("bob", { anchor: 2, head: 2 }, 3_000);
    pm.updateCursor("alice", { anchor: 1, head: 1 }, 5_999);

    assert.deepEqual(pm.expireStale(5_999), []);
    assert.deepEqual(pm.expireStale(6_000), ["charlie"]);

    const active = pm.listActive(7_999).map((s) => s.userId);
    assert.deepEqual(active, ["alice", "bob"]);

    const afterBobExpires = pm.listActive(8_000).map((s) => s.userId);
    assert.deepEqual(afterBobExpires, ["alice"]);
  });

  it("validates TTL, userId, and cursor positions", () => {
    assert.throws(() => new PresenceManager(0), RangeError);
    assert.throws(() => new PresenceManager(Number.NaN), RangeError);
    const pm = new PresenceManager(1_000);
    assert.throws(() => pm.updateCursor("", { anchor: 0, head: 0 }, 0), RangeError);
    assert.throws(() => pm.updateCursor("u", { anchor: -1, head: 0 }, 0), RangeError);
    assert.throws(() => pm.updateCursor("u", { anchor: 0, head: -1 }, 0), RangeError);
  });
});
