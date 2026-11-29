// Runs `prisma migrate deploy` during a Vercel build, so the database is updated from Vercel's servers
// (which can reach Neon) instead of from your own computer. Does nothing outside Vercel.
// A failure is printed loudly but does not stop the build; the app then shows the real database error.
import { spawnSync } from "node:child_process";

if (!process.env.VERCEL) {
  console.log("[migrate] not on Vercel, skipping (run `npm run db:deploy` yourself).");
  process.exit(0);
}
if (!process.env.DIRECT_URL) {
  console.log("[migrate] DIRECT_URL is not set in Vercel Environment Variables, skipping. Add it (Neon direct host, no -pooler).");
  process.exit(0);
}
const result = spawnSync("npx", ["prisma", "migrate", "deploy"], { stdio: "inherit", shell: process.platform === "win32" });
if (result.status !== 0) console.log("[migrate] FAILED (see the lines above). The build continues, but the database may be out of date.");
process.exit(0);
