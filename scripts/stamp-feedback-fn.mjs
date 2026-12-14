import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { feedbackRetired } from "../server/feedback.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, ".vercel", "output");
const serverFunc = join(output, "functions", "__server.func");
const funcDir = join(output, "functions", "api", "feedback.func");
const configPath = join(output, "config.json");
const tslibSrc = join(root, "node_modules", "tslib");

if (!existsSync(output)) {
  console.log("stamp-feedback-fn: no .vercel/output, skip");
  process.exit(0);
}

if (!existsSync(configPath)) {
  throw new Error("Missing Vercel routing manifest. Check the Nitro preset's compiled hook.");
}

if (existsSync(tslibSrc) && existsSync(serverFunc)) {
  for (const destRoot of [serverFunc, join(serverFunc, "_libs")]) {
    mkdirSync(join(destRoot, "node_modules"), { recursive: true });
    cpSync(tslibSrc, join(destRoot, "node_modules", "tslib"), { recursive: true });
  }
  console.log("stamp-feedback-fn: copied tslib into __server.func");
}

// Nitro can route /api/feedback through a link to the same function that
// serves every page. The built-in route already returns 410 in that case.
// Never replace the shared function's handler or runtime configuration.
if (existsSync(funcDir) && existsSync(serverFunc) && realpathSync(funcDir) === realpathSync(serverFunc)) {
  console.log("stamp-feedback-fn: using the built-in Nitro feedback route");
  process.exit(0);
}

const handler = `module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  res.statusCode = 410;
  res.setHeader("Content-Type", "application/json");
  res.end(${JSON.stringify(JSON.stringify(feedbackRetired))});
};
`;

mkdirSync(funcDir, { recursive: true });
writeFileSync(join(funcDir, "index.js"), handler);
writeFileSync(
  join(funcDir, ".vc-config.json"),
  JSON.stringify({
    runtime: "nodejs22.x",
    handler: "index.js",
    launcherType: "Nodejs",
    shouldAddHelpers: true,
  }),
);

const config = JSON.parse(readFileSync(configPath, "utf8"));
const routes = Array.isArray(config.routes) ? config.routes : [];
const dest = "/api/feedback";
const route = { src: "^/api/feedback$", dest };
config.routes = [route, ...routes.filter((item) => item.dest !== dest && item.src !== route.src)];
writeFileSync(configPath, JSON.stringify(config));
console.log("stamp-feedback-fn: patched config.json");
