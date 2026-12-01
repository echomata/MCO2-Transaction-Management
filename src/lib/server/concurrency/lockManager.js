export class RowLockManager {
  constructor() {
    this.locks = new Map();
  }

  canGrant(entry, txId, mode) {
    if (entry.holders.size === 0) return true;
    if (entry.holders.size === 1 && entry.holders.has(txId)) return true;
    if (mode === 'S') {
      for (const holderMode of entry.holders.values()) {
        if (holderMode === 'X') return false;
      }
      return true;
    }
    return false;
  }

  async acquire(lockKey, txId, mode) {
    let entry = this.locks.get(lockKey);
    if (!entry) {
      entry = { holders: new Map(), queue: [] };
      this.locks.set(lockKey, entry);
    }

    if (this.canGrant(entry, txId, mode) && entry.queue.length === 0) {
      const existing = entry.holders.get(txId);
      entry.holders.set(txId, existing === 'X' || mode === 'X' ? 'X' : 'S');
      return false;
    }

    await new Promise((resolve) => {
      entry.queue.push({ txId, mode, resolve });
    });
    return true;
  }

  releaseAll(txId) {
    for (const [lockKey, entry] of this.locks.entries()) {
      entry.holders.delete(txId);
      // BUG: Forgot to wake queued waiters via processQueue(entry) -> T2 hangs forever!
      if (entry.holders.size === 0 && entry.queue.length === 0) {
        this.locks.delete(lockKey);
      }
    }
  }
}

export const rowLockManager = new RowLockManager();
