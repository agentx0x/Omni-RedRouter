import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATION_STATEMENTS, SCHEMA_SQL } from './schema.ts';

export interface DbOptions {
  dbPath: string; // ':memory:' or file path
}

export class OmniDatabase {
  public readonly sqlite: DatabaseSync;
  public readonly dbPath: string;

  constructor(options: DbOptions) {
    this.dbPath = options.dbPath;
    if (options.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    }
    this.sqlite = new DatabaseSync(options.dbPath);
    if (options.dbPath !== ':memory:') {
      this.sqlite.exec('PRAGMA journal_mode = WAL;');
      this.sqlite.exec('PRAGMA synchronous = NORMAL;');
    }
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    this.sqlite.exec('PRAGMA busy_timeout = 5000;');
    this.sqlite.exec(SCHEMA_SQL);
    for (const stmt of MIGRATION_STATEMENTS) {
      try {
        this.sqlite.exec(stmt);
      } catch {
        // Ignore if column already exists on upgraded databases
      }
    }
  }

  backupToFile(destPath: string): void {
    if (this.dbPath === ':memory:') {
      throw new Error('Cannot create file backup for in-memory database');
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
    const escaped = destPath.replace(/'/g, "''");
    this.sqlite.exec(`VACUUM INTO '${escaped}'`);
  }

  checkpointWal(): void {
    if (this.dbPath !== ':memory:') {
      try {
        this.sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Ignore if already closed or not in WAL mode
      }
    }
  }

  close(): void {
    this.checkpointWal();
    this.sqlite.close();
  }
}
