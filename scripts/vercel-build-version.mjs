import { readFileSync, writeFileSync } from "node:fs";
import { writeDeployVersionJs } from "./write-deploy-version.mjs";

const sha = process.env.VERCEL_GIT_COMMIT_SHA || "";

let cachePrefix = "sea-tide";
try {
  const cfg = JSON.parse(readFileSync("pwa.config.json", "utf8"));
  if (cfg.cachePrefix) cachePrefix = cfg.cachePrefix;
} catch {
  /* ignore */
}

let existingBuild = 0;
try {
  const cur = JSON.parse(readFileSync("version.json", "utf8"));
  const n = Number(cur?.build);
  if (Number.isFinite(n) && n > 0 && n < 1_000_000_000) existingBuild = n;
} catch {
  /* ignore */
}

const build = existingBuild || 1;
const payload = {
  build,
  cacheName: `${cachePrefix}-${build}`,
  label: `빌드 ${build}`,
  updatedAt: new Date().toISOString(),
  ...(sha ? { commitSha: sha } : {}),
};

writeFileSync("version.json", `${JSON.stringify(payload, null, 2)}\n`);
writeDeployVersionJs(payload);
console.log(`version.json → build ${build}${sha ? ` (${sha.slice(0, 7)})` : ""}`);

const supabaseUrl = (process.env.SUPABASE_URL || "").trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || "").trim();
const syncRuntime = {
  configured: Boolean(supabaseUrl && supabaseAnonKey),
  supabaseUrl: supabaseUrl || null,
  supabaseAnonKey: supabaseAnonKey || null,
  builtAt: new Date().toISOString(),
};
writeFileSync("cloud-sync.runtime.json", `${JSON.stringify(syncRuntime, null, 2)}\n`);
console.log(`cloud-sync.runtime.json → configured ${syncRuntime.configured ? "yes" : "no"}`);