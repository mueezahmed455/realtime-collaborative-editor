export type LamportId = {
  counter: number;
  siteId: string;
};

export type InsertOp = {
  type: "insert";
  id: LamportId;
  parentId: LamportId;
  value: string;
};

export type DeleteOp = {
  type: "delete";
  targetId: LamportId;
};

export type RgaOp = InsertOp | DeleteOp;

type Node = {
  id: LamportId;
  key: string;
  value: string;
  deleted: boolean;
  next: Node | null;
};

const ROOT_ID: LamportId = { counter: 0, siteId: "" };

function idKey(id: LamportId): string {
  return `${id.counter}:${id.siteId}`;
}

const ROOT_KEY = idKey(ROOT_ID);

export function compareId(a: LamportId, b: LamportId): number {
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0;
}

export class RgaDocument {
  readonly siteId: string;
  #clock = 0;
  readonly #head: Node = {
    id: ROOT_ID,
    key: ROOT_KEY,
    value: "",
    deleted: true,
    next: null,
  };
  readonly #nodes = new Map<string, Node>();
  readonly #pending = new Map<string, RgaOp[]>();
  readonly #pendingInsertKeys = new Set<string>();
  readonly #pendingDeleteKeys = new Set<string>();

  constructor(siteId: string) {
    if (siteId.length === 0) {
      throw new RangeError("siteId must be a non-empty string");
    }
    this.siteId = siteId;
    this.#nodes.set(ROOT_KEY, this.#head);
  }

  insertAt(index: number, char: string): InsertOp {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`insertAt index must be a non-negative integer, got ${index}`);
    }
    if ([...char].length !== 1) {
      throw new RangeError(`insertAt expects a single character, got ${JSON.stringify(char)}`);
    }

    const parent = index === 0 ? this.#head : this.#visibleNodeAt(index - 1);
    if (!parent) {
      throw new RangeError(`insertAt index ${index} out of bounds`);
    }

    this.#clock += 1;
    const op: InsertOp = {
      type: "insert",
      id: { counter: this.#clock, siteId: this.siteId },
      parentId: { counter: parent.id.counter, siteId: parent.id.siteId },
      value: char,
    };
    this.apply(op);
    return op;
  }

  deleteAt(index: number): DeleteOp {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`deleteAt index must be a non-negative integer, got ${index}`);
    }

    const target = this.#visibleNodeAt(index);
    if (!target) {
      throw new RangeError(`deleteAt index ${index} out of bounds`);
    }

    const op: DeleteOp = {
      type: "delete",
      targetId: { counter: target.id.counter, siteId: target.id.siteId },
    };
    this.apply(op);
    return op;
  }

  apply(op: RgaOp): boolean {
    if (op.type === "insert") {
      return this.#applyInsertOrBuffer(op);
    }
    if (op.type === "delete") {
      return this.#applyDeleteOrBuffer(op);
    }
    throw new TypeError(`Unknown op type: ${String((op as { type?: unknown }).type)}`);
  }

  text(): string {
    const chars: string[] = [];
    let curr = this.#head.next;
    while (curr !== null) {
      if (!curr.deleted) chars.push(curr.value);
      curr = curr.next;
    }
    return chars.join("");
  }

  pendingCount(): number {
    return this.#pendingInsertKeys.size + this.#pendingDeleteKeys.size;
  }

  #visibleNodeAt(index: number): Node | null {
    let curr = this.#head.next;
    let seen = 0;
    while (curr !== null) {
      if (!curr.deleted) {
        if (seen === index) return curr;
        seen += 1;
      }
      curr = curr.next;
    }
    return null;
  }

  #applyInsertOrBuffer(op: InsertOp): boolean {
    const key = idKey(op.id);
    if (key === ROOT_KEY || op.id.counter <= 0 || op.id.siteId.length === 0) {
      throw new RangeError(`Invalid insert op id: ${key}`);
    }
    if (this.#nodes.has(key) || this.#pendingInsertKeys.has(key)) {
      return false;
    }

    const parentKey = idKey(op.parentId);
    const parent = this.#nodes.get(parentKey);
    if (!parent) {
      this.#enqueuePending(parentKey, op);
      this.#pendingInsertKeys.add(key);
      return false;
    }

    this.#insertNode(parent, key, op);
    this.#flushFrom(key);
    return true;
  }

  #applyDeleteOrBuffer(op: DeleteOp): boolean {
    const targetKey = idKey(op.targetId);
    if (targetKey === ROOT_KEY) return false;

    const target = this.#nodes.get(targetKey);
    if (!target) {
      if (this.#pendingDeleteKeys.has(targetKey)) return false;
      this.#enqueuePending(targetKey, op);
      this.#pendingDeleteKeys.add(targetKey);
      return false;
    }

    if (target.deleted) return false;
    target.deleted = true;
    return true;
  }

  #insertNode(parent: Node, key: string, op: InsertOp): void {
    this.#clock = Math.max(this.#clock, op.id.counter);

    // Concurrent siblings are ordered descending by (counter, siteId); because every
    // descendant has a strictly larger Lamport id than its parent, skipping ids > op.id
    // stays inside parent's subtree and reproduces pre-order DFS regardless of arrival order.
    let curr = parent;
    while (curr.next !== null && compareId(curr.next.id, op.id) > 0) {
      curr = curr.next;
    }

    const node: Node = {
      id: { counter: op.id.counter, siteId: op.id.siteId },
      key,
      value: op.value,
      deleted: false,
      next: curr.next,
    };
    curr.next = node;
    this.#nodes.set(key, node);
  }

  #enqueuePending(depKey: string, op: RgaOp): void {
    let bucket = this.#pending.get(depKey);
    if (!bucket) {
      bucket = [];
      this.#pending.set(depKey, bucket);
    }
    bucket.push(op);
  }

  #flushFrom(initialKey: string): void {
    const queue = [initialKey];
    let head = 0;
    while (head < queue.length) {
      const depKey = queue[head++];
      const waiting = this.#pending.get(depKey);
      if (!waiting) continue;
      this.#pending.delete(depKey);

      for (const op of waiting) {
        if (op.type === "insert") {
          const key = idKey(op.id);
          this.#pendingInsertKeys.delete(key);
          if (this.#nodes.has(key)) continue;
          const parent = this.#nodes.get(depKey);
          if (!parent) continue;
          this.#insertNode(parent, key, op);
          queue.push(key);
        } else {
          const targetKey = idKey(op.targetId);
          this.#pendingDeleteKeys.delete(targetKey);
          const target = this.#nodes.get(targetKey);
          if (target) target.deleted = true;
        }
      }
    }
  }
}
