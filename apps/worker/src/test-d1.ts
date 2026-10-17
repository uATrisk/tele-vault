import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite");

export function createMockD1Database(dbPath = ":memory:"): D1Database {
  const db = new DatabaseSync(dbPath);

  // Load and apply all migrations in sorted order
  db.exec(`CREATE TABLE IF NOT EXISTS _cf_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );`);

  const migrationsDir = path.resolve(__dirname, "../migrations");
  if (fs.existsSync(migrationsDir)) {
    const migrationFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of migrationFiles) {
      const applied = db
        .prepare("SELECT 1 FROM _cf_migrations WHERE name = ?")
        .get(file);
      if (applied) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      try {
        db.exec(sql);
      } catch (err: any) {
        if (!err.message?.includes("duplicate column name")) {
          throw err;
        }
      }
      db.prepare("INSERT INTO _cf_migrations (name) VALUES (?)").run(file);
    }
  }

  const mockD1: any = {
    prepare(query: string) {
      let boundParams: any[] = [];
      const stmtObj: any = {
        bind(...params: any[]) {
          boundParams = params.map((p) => (p === undefined ? null : p));
          return stmtObj;
        },
        async first<T = any>() {
          const stmt = db.prepare(query);
          const result = stmt.get(...boundParams) as T | undefined;
          return result || null;
        },
        async all<T = any>() {
          const stmt = db.prepare(query);
          const results = stmt.all(...boundParams) as T[];
          return { results };
        },
        async run() {
          const stmt = db.prepare(query);
          const result = stmt.run(...boundParams);
          return {
            success: true,
            meta: {
              changes: result.changes,
              last_row_id: Number(result.lastInsertRowid),
            },
          };
        },
      };
      return stmtObj;
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION");
      try {
        const results = [];
        for (const s of statements) {
          results.push(await s.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return mockD1 as D1Database;
}
