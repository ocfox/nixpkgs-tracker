import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REGISTRY_URL = "https://channels.nixos.org/flake-registry.json";
const NIXPKGS_REPO = "https://github.com/NixOS/nixpkgs.git";
const TRACKER_PATH = resolve(import.meta.dirname, "../src/tracker.ts");
const RELEASE_RE = /^nixos-(\d{2})\.(\d{2})$/;
const RELEASE_ENTRY_RE = /^nixos-\d{2}\.\d{2}(?:-small)?$/;

function compareReleaseBranches(a, b) {
  const ma = a.match(RELEASE_RE);
  const mb = b.match(RELEASE_RE);
  if (!ma || !mb) return a.localeCompare(b);
  return Number(ma[1]) * 100 + Number(ma[2]) - (Number(mb[1]) * 100 + Number(mb[2]));
}

async function fetchActiveRegistryBranches() {
  const res = await fetch(REGISTRY_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${REGISTRY_URL}: HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data?.flakes)) {
    throw new Error("Unexpected flake-registry.json schema: missing flakes array");
  }

  const releases = new Set();
  const smalls = new Set();
  for (const entry of data.flakes) {
    if (entry?.from?.id !== "nixpkgs") continue;
    const ref = entry?.from?.ref;
    if (typeof ref !== "string") continue;
    if (RELEASE_RE.test(ref)) releases.add(ref);
    else if (RELEASE_ENTRY_RE.test(ref)) smalls.add(ref);
  }

  return {
    releases: [...releases].sort(compareReleaseBranches),
    smalls,
  };
}

function fetchExistingBranches(branches) {
  if (branches.length === 0) return new Set();
  const refs = branches.map((b) => `refs/heads/${b}`);
  const out = execFileSync("git", ["ls-remote", "--heads", NIXPKGS_REPO, ...refs], {
    encoding: "utf8",
  });

  return new Set(
    out
      .split("\n")
      .map((line) => line.split("\t")[1]?.replace(/^refs\/heads\//, ""))
      .filter(Boolean),
  );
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
  const nonReleaseEntries = existingEntries.filter((b) => !RELEASE_ENTRY_RE.test(b));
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
const { releases: registryReleases, smalls: registrySmalls } =
  await fetchActiveRegistryBranches();
if (registryReleases.length === 0) {
  throw new Error("No active nixos-XX.YY branches found in flake-registry.json");
}

const latestCandidateSmall = `${registryReleases.at(-1)}-small`;
const toVerify = registrySmalls.has(latestCandidateSmall)
  ? [...registryReleases, latestCandidateSmall]
  : registryReleases;
const existing = fetchExistingBranches(toVerify);

const verifiedReleases = registryReleases.filter((b) => existing.has(b));
if (verifiedReleases.length === 0) {
  throw new Error(
    `None of the registry releases exist on ${NIXPKGS_REPO}: ${registryReleases.join(", ")}`,
  );
}

// Pair only the latest active release with its -small channel (mirrors nixos-unstable-small).
const latestRelease = verifiedReleases.at(-1);
const latestSmall = `${latestRelease}-small`;
const finalBranches = verifiedReleases.flatMap((b) =>
  b === latestRelease && registrySmalls.has(latestSmall) && existing.has(latestSmall)
    ? [latestSmall, b]
    : [b],
);

updateTrackerFile(TRACKER_PATH, finalBranches, dryRun);
