import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL } from './schema.ts';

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
  }

  close(): void {
    this.sqlite.close();
  }
}
