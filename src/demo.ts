import { PresenceManager } from "./presence.ts";
import { RgaDocument, type RgaOp } from "./rga.ts";

function insertString(doc: RgaDocument, index: number, value: string): RgaOp[] {
  const ops: RgaOp[] = [];
  let offset = index;
  for (const ch of value) {
    ops.push(doc.insertAt(offset++, ch));
  }
  return ops;
}

const alice = new RgaDocument("alice");
const bob = new RgaDocument("bob");

const initOps = insertString(alice, 0, "hello");
for (const op of initOps) bob.apply(op);

const aliceOps = insertString(alice, 5, "!");
const bobOps = insertString(bob, 5, "?");

// Deliver in opposite orders.
for (const op of bobOps) alice.apply(op);
for (const op of aliceOps) bob.apply(op);

console.log("Concurrent insert convergence:");
console.log(`  alice: ${JSON.stringify(alice.text())}`);
console.log(`  bob:   ${JSON.stringify(bob.text())}`);

// Out-of-order buffering: delete arrives before child insert, child before parent.
const carol = new RgaDocument("carol");
const temp = new RgaDocument("writer");
const a = temp.insertAt(0, "a");
const b = temp.insertAt(1, "b");
const delB = temp.deleteAt(1);

carol.apply(delB);
carol.apply(b);
console.log(`Before parent arrives: text=${JSON.stringify(carol.text())}, pending=${carol.pendingCount()}`);
carol.apply(a);
console.log(`After parent arrives:  text=${JSON.stringify(carol.text())}, pending=${carol.pendingCount()}`);

// Presence TTL expiry.
const presence = new PresenceManager(5_000);
presence.updateCursor("alice", { anchor: 2, head: 5 }, 1_000, { label: "Alice", color: "#2563eb" });
presence.updateCursor("bob", { anchor: 5, head: 5 }, 4_000, { label: "Bob", color: "#16a34a" });

const expired = presence.expireStale(6_000);
const active = presence.listActive(6_000).map((s) => `${s.userId}@${s.cursor.anchor}-${s.cursor.head}`);
console.log("Presence TTL expiry:");
console.log(`  expired: [${expired.join(", ")}]`);
console.log(`  active:  [${active.join(", ")}]`);
