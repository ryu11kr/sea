/** GET — 앱 배포 버전 (가벼운 폴링용) */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function loadVersionFile() {
  const roots = [process.cwd(), join(dirname(fileURLToPath(import.meta.url)), "..")];
  for (const root of roots) {
    try {
      return JSON.parse(readFileSync(join(root, "version.json"), "utf8"));
    } catch {
      /* try next root */
    }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "GET") {
    return res.status(405).json({ error: "GET only" });
  }

  const sha = process.env.VERCEL_GIT_COMMIT_SHA || null;
  const shaBuild = sha ? parseInt(sha.replace(/[^a-f0-9]/gi, "").slice(0, 8), 16) || 0 : 0;
  const versionFile = loadVersionFile();

  return res.status(200).json({
    build: versionFile?.build ?? shaBuild,
    label: versionFile?.label ?? null,
    cacheName: versionFile?.cacheName ?? null,
    commitSha: versionFile?.commitSha ?? sha,
    updatedAt: versionFile?.updatedAt ?? null,
  });
}