export const ALL_BRANCHES = [
  "staging",
  "staging-next",
  "master",
  "nixos-unstable-small",
  "nixpkgs-unstable",
  "nixos-unstable",
  "nixos-26.05",
  "nixos-26.11-small",
  "nixpkgs-26.11",
  "nixos-26.11",
] as const;

export const DEFAULT_BRANCHES = ["nixos-unstable"] as const;
export const API_BASE = "https://api.github.com/repos/NixOS/nixpkgs";

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Accept bare numbers (with optional leading #) or GitHub PR URLs. */
export function parsePrInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;

  const fromUrl = value.match(/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/i);
  if (fromUrl) return fromUrl[1];

  const bare = value.match(/^#?(\d+)$/);
  if (bare) return bare[1];

  return null;
}

/**
 * Filter persisted branch names against ALL_BRANCHES, falling back to
 * DEFAULT_BRANCHES when the value is invalid or yields an empty set.
 */
export function parseSavedBranches(raw: string | null): Set<string> {
  if (!raw) return new Set(DEFAULT_BRANCHES);
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set(DEFAULT_BRANCHES);

    const valid = parsed.filter(
      (b): b is string =>
        typeof b === "string" &&
        (ALL_BRANCHES as readonly string[]).includes(b),
    );
    return valid.length > 0 ? new Set(valid) : new Set(DEFAULT_BRANCHES);
  } catch {
    return new Set(DEFAULT_BRANCHES);
  }
}

/**
 * For PRs targeting a release pipeline branch (release-XX.YY, staging-next-XX.YY,
 * or staging-XX.YY), return the ordered downstream release/channel branches to check.
 * Returns null for non-release PRs.
 */
export function getReleaseBranches(base: string): string[] | null {
  const match = base.match(/^(release|staging-next|staging)-(\d+\.\d+)$/);
  if (match) {
    const [, stage, ver] = match;
    const channels = [`nixos-${ver}-small`];
    const nixpkgsBranch = `nixpkgs-${ver}`;
    if ((ALL_BRANCHES as readonly string[]).includes(nixpkgsBranch)) {
      channels.push(nixpkgsBranch);
    }
    channels.push(`nixos-${ver}`);

    const stages = [`staging-${ver}`, `staging-next-${ver}`, `release-${ver}`];
    const start = stage === "staging" ? 0 : stage === "staging-next" ? 1 : 2;
    return [...stages.slice(start), ...channels];
  }

  if (base.startsWith("release-")) {
    return [base];
  }

  return null;
}

/**
 * Resolve the ordered list of branches to check for a PR given its base branch
 * and the user's selected branches, keeping strict propagation order.
 */
export function resolveBranches(base: string, selected: Set<string>): string[] {
  const releaseBranches = getReleaseBranches(base);
  if (releaseBranches) return releaseBranches;

  const forced = new Set<string>();
  if (base === "staging") {
    forced.add("staging");
    forced.add("staging-next");
    forced.add("master");
  } else if (base === "staging-next") {
    forced.add("staging-next");
    forced.add("master");
  }

  return ALL_BRANCHES.filter((b) => forced.has(b) || selected.has(b));
}

/**
 * Build a GitHub compare URL with per_page=1&page=2 so GitHub omits the `files`
 * array (only included on page 1) and caps `commits` to at most one entry while
 * still returning top-level `status`.
 */
export function buildCompareUrl(branch: string, commitSha: string): string {
  return `${API_BASE}/compare/${encodeURIComponent(branch)}...${encodeURIComponent(commitSha)}?per_page=1&page=2`;
}

export function errorMessage(err: unknown): string {
  if (err instanceof HttpError) {
    if (err.status === 403 || err.status === 429) {
      return "API rate limit exceeded — set a GitHub token to increase the limit";
    }
    if (err.status === 404) return "PR not found";
    if (err.status === 401) return "Invalid GitHub token";
    if (err.status === 0) return "Network error — check your connection";
    return `Request failed (HTTP ${err.status})`;
  }
  if (err instanceof DOMException && err.name === "AbortError") {
    return "";
  }
  return "Request failed — check the PR number or network";
}
