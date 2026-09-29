import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';
import { readDatabaseConfig } from './src/config/database';

export default defineConfig({
  dialect: 'mysql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: readDatabaseConfig(process.env),
});
