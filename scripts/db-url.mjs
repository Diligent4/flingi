// Prints DATABASE_URL with a different database name, for local scratch databases.
// Usage: node scripts/db-url.mjs pulse_preview
import dotenv from "dotenv";

dotenv.config({ quiet: true });
const u = new URL(process.env.DATABASE_URL);
u.pathname = "/" + (process.argv[2] || "pulse_preview");
process.stdout.write(u.href);
