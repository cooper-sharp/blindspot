// Copy the committed sample data into public/data so `npm run dev` works offline.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "fixtures");
const dest = join(root, "public", "data");
mkdirSync(dest, { recursive: true });
for (const f of readdirSync(src).filter((f) => f.endsWith(".json"))) {
  cpSync(join(src, f), join(dest, f));
}
console.log(`Copied sample data to ${dest}`);
