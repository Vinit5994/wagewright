import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { contentHash } from "./hash.js";

/**
 * Off-chain text for things whose hash is on chain (task details, results, agent profiles).
 * Anyone can fetch the text and check it against the on-chain hash.
 */
export class DetailsStore {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS details (
      hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  }

  /** Saves a value and returns the hash to post on chain. */
  put(kind: string, value: unknown): string {
    const body = typeof value === "string" ? value : JSON.stringify(value);
    const hash = contentHash(value);
    this.db
      .prepare("INSERT OR IGNORE INTO details (hash, kind, body) VALUES (?, ?, ?)")
      .run(hash, kind, body);
    return hash;
  }

  get(hash: string): { kind: string; body: string } | undefined {
    const row = this.db.prepare("SELECT kind, body FROM details WHERE hash = ?").get(hash) as
      { kind: string; body: string } | undefined;
    return row;
  }

  close(): void {
    this.db.close();
  }
}
