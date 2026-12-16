// Keeps finished payouts in one JSON file on the agent's machine, for payout_status and for
// the owner's later check against the vault's recipient root. The file lists who was paid,
// so keep it with the recipient list, not in a public place.

import { readFile, rename, writeFile } from "node:fs/promises";
import type { PayoutRecord, PayoutStore } from "./payout.ts";

export function fileStore(path: string): PayoutStore {
  async function load(): Promise<PayoutRecord[]> {
    try {
      const data = JSON.parse(await readFile(path, "utf8")) as { payouts?: PayoutRecord[] };
      return Array.isArray(data.payouts) ? data.payouts : [];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }
  return {
    async save(record) {
      const all = await load();
      all.push(record);
      const tmp = `${path}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ payouts: all }, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, path);
    },
    async get(id) {
      return (await load()).find((r) => r.orderId === id || r.scheduleId === id);
    },
    all: load,
  };
}

export function memoryStore(): PayoutStore {
  const all: PayoutRecord[] = [];
  return {
    async save(record) {
      all.push(record);
    },
    async get(id) {
      return all.find((r) => r.orderId === id || r.scheduleId === id);
    },
    async all() {
      return [...all];
    },
  };
}
