import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REGISTRY_URL = "https://channels.nixos.org/flake-registry.json";
const NIXPKGS_REPO = "https://github.com/NixOS/nixpkgs.git";
const TRACKER_PATH = resolve(import.meta.dirname, "../src/tracker.ts");
const RELEASE_RE = /^nixos-(\d{2})\.(\d{2})$/;

function compareReleaseBranches(a, b) {
  const ma = a.match(RELEASE_RE);
  const mb = b.match(RELEASE_RE);
  if (!ma || !mb) return a.localeCompare(b);
  return Number(ma[1]) * 100 + Number(ma[2]) - (Number(mb[1]) * 100 + Number(mb[2]));
}

async function fetchActiveReleases() {
  const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${REGISTRY_URL}: HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data?.flakes)) {
    throw new Error("Unexpected flake-registry.json schema: missing flakes array");
  }

  const candidates = new Set();
  for (const entry of data.flakes) {
    if (entry?.from?.id !== "nixpkgs") continue;
    const ref = entry?.from?.ref;
    if (typeof ref === "string" && RELEASE_RE.test(ref)) {
      candidates.add(ref);
    }
  }

  return [...candidates].sort(compareReleaseBranches);
}

function filterExistingBranches(branches) {
  if (branches.length === 0) return [];
  const refs = branches.map((b) => `refs/heads/${b}`);
  const out = execFileSync("git", ["ls-remote", "--heads", NIXPKGS_REPO, ...refs], {
    encoding: "utf8",
  });

  const existing = new Set(
    out
      .split("\n")
      .map((line) => line.split("\t")[1]?.replace(/^refs\/heads\//, ""))
      .filter(Boolean),
  );

  return branches.filter((b) => existing.has(b));
}

function updateTrackerFile(filePath, releases, dryRun) {
  const source = readFileSync(filePath, "utf8");
  const match = source.match(
    /(export const ALL_BRANCHES = \[\n)([\s\S]*?)(\] as const;)/,
  );
  if (!match) {
    throw new Error("Could not locate ALL_BRANCHES in src/tracker.ts");
  }

  const existingEntries = [...match[2].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const nonReleaseEntries = existingEntries.filter((b) => !RELEASE_RE.test(b));
  const nextEntries = [...nonReleaseEntries, ...releases];
  const formattedBody = nextEntries.map((b) => `  "${b}",\n`).join("");
  const updated = source.replace(match[0], `${match[1]}${formattedBody}${match[3]}`);

  if (updated === source) {
    console.log("ALL_BRANCHES is already up to date:", nextEntries.join(", "));
    return false;
  }

  if (dryRun) {
    console.log("[dry-run] Would update ALL_BRANCHES to:", nextEntries.join(", "));
    return true;
  }

  writeFileSync(filePath, updated, "utf8");
  console.log("Updated ALL_BRANCHES to:", nextEntries.join(", "));
  return true;
}

const dryRun = process.argv.includes("--dry-run");
const registryReleases = await fetchActiveReleases();
if (registryReleases.length === 0) {
  throw new Error("No active nixos-XX.YY branches found in flake-registry.json");
}

const verifiedReleases = filterExistingBranches(registryReleases);
if (verifiedReleases.length === 0) {
  throw new Error(
    `None of the registry releases exist on ${NIXPKGS_REPO}: ${registryReleases.join(", ")}`,
  );
}

updateTrackerFile(TRACKER_PATH, verifiedReleases, dryRun);
