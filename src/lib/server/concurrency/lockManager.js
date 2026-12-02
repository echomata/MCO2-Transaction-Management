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

  // FIX from Commit 05: Drain compatible FIFO waiters whenever a lock holder releases
  processQueue(entry) {
    while (entry.queue.length > 0) {
      const next = entry.queue[0];
      if (!this.canGrant(entry, next.txId, next.mode)) break;
      entry.queue.shift();
      const existing = entry.holders.get(next.txId);
      entry.holders.set(next.txId, existing === 'X' || next.mode === 'X' ? 'X' : 'S');
      next.resolve();
    }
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
      const hadLock = entry.holders.delete(txId);
      if (hadLock) {
        this.processQueue(entry);
      }
      if (entry.holders.size === 0 && entry.queue.length === 0) {
        this.locks.delete(lockKey);
      }
    }
  }
}

export const rowLockManager = new RowLockManager();
