import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parseEnv } from '../../config/env.js';
import { createDatabaseClient } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(): Promise<void> {
  const env = parseEnv(process.env);
  const database = createDatabaseClient(env);
  try {
    const migrationsFolder = path.join(__dirname, 'migrations');
    await migrate(database.db, { migrationsFolder });
  } finally {
    await database.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runMigrations()
    .then(() => {
      process.stdout.write('Migrations applied successfully.\n');
      process.exit(0);
    })
    .catch((err: unknown) => {
      process.stderr.write(`Migration failed: ${String(err)}\n`);
      process.exit(1);
    });
}
