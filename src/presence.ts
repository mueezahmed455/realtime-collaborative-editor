export type CursorRange = {
  anchor: number;
  head: number;
};

export type PresenceMeta = {
  label?: string;
  color?: string;
};

export type PresenceState = {
  userId: string;
  cursor: CursorRange;
  updatedAt: number;
  label?: string;
  color?: string;
};

export class PresenceManager {
  readonly ttlMs: number;
  readonly #states = new Map<string, PresenceState>();

  constructor(ttlMs = 15_000) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError(`ttlMs must be a positive finite number, got ${ttlMs}`);
    }
    this.ttlMs = ttlMs;
  }

  updateCursor(
    userId: string,
    cursor: CursorRange,
    now = Date.now(),
    meta?: PresenceMeta,
  ): PresenceState {
    if (userId.length === 0) {
      throw new RangeError("userId must be a non-empty string");
    }
    if (!Number.isFinite(cursor.anchor) || cursor.anchor < 0) {
      throw new RangeError(`cursor.anchor must be >= 0, got ${cursor.anchor}`);
    }
    if (!Number.isFinite(cursor.head) || cursor.head < 0) {
      throw new RangeError(`cursor.head must be >= 0, got ${cursor.head}`);
    }
    if (!Number.isFinite(now)) {
      throw new RangeError(`now must be finite, got ${now}`);
    }

    const existing = this.#states.get(userId);
    if (existing && now < existing.updatedAt) {
      return cloneState(existing);
    }

    const next: PresenceState = {
      userId,
      cursor: { anchor: cursor.anchor, head: cursor.head },
      updatedAt: now,
      label: meta?.label ?? existing?.label,
      color: meta?.color ?? existing?.color,
    };
    this.#states.set(userId, next);
    return cloneState(next);
  }

  expireStale(now = Date.now()): string[] {
    if (!Number.isFinite(now)) {
      throw new RangeError(`now must be finite, got ${now}`);
    }

    const expired: string[] = [];
    for (const [userId, state] of this.#states) {
      if (now - state.updatedAt >= this.ttlMs) {
        this.#states.delete(userId);
        expired.push(userId);
      }
    }
    return expired;
  }

  listActive(now = Date.now()): PresenceState[] {
    this.expireStale(now);
    return [...this.#states.values()]
      .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
      .map(cloneState);
  }
}

function cloneState(state: PresenceState): PresenceState {
  const copy: PresenceState = {
    userId: state.userId,
    cursor: { anchor: state.cursor.anchor, head: state.cursor.head },
    updatedAt: state.updatedAt,
  };
  if (state.label !== undefined) copy.label = state.label;
  if (state.color !== undefined) copy.color = state.color;
  return copy;
}
