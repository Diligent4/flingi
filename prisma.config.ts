import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * Migrations use a direct connection. Neon (via Vercel) provides
 * DATABASE_URL_UNPOOLED for that; locally DATABASE_URL is already direct.
 */
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: { url },
});
