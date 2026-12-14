import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "nitro";

function copyTslib(destRoot: string) {
  const src = join(process.cwd(), "node_modules", "tslib");
  if (!existsSync(src) || !existsSync(destRoot)) return;
  const dest = join(destRoot, "node_modules", "tslib");
  mkdirSync(join(destRoot, "node_modules"), { recursive: true });
  cpSync(src, dest, { recursive: true });
}

function functionDirs(dir: string, found: string[] = []) {
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    const next = join(dir, name);
    if (!statSync(next).isDirectory()) continue;
    if (name.endsWith(".func")) found.push(next);
    else functionDirs(next, found);
  }
  return found;
}

export function stampTslib() {
  copyTslib(join(process.cwd(), ".output", "server"));
  for (const dir of functionDirs(join(process.cwd(), ".vercel", "output", "functions"))) {
    copyTslib(dir);
    copyTslib(join(dir, "_libs"));
  }
}

export default defineConfig({
  noExternals: true,
  traceDeps: ["tslib*"],
  hooks: {
    // Nitro's Vercel preset owns the compiled hook that writes the routing
    // and function manifests. Copy tslib only after those files are built.
    close() {
      stampTslib();
    },
  },
});
