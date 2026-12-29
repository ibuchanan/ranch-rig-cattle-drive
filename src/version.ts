/** Version rules for a release candidate (specification section 8.2). */

type Version = readonly [major: number, minor: number, patch: number];

const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Parse `X.Y.Z` or `vX.Y.Z`; anything else, including prereleases, is undefined. */
export function parseVersion(text: string): Version | undefined {
  const match = VERSION.exec(text.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function formatVersion(version: Version): string {
  return version.join(".");
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Release versions among tag names: `vX.Y.Z` and historical unprefixed `X.Y.Z`. */
function releaseVersions(tags: readonly string[]): Version[] {
  return tags.flatMap((tag) => {
    const version = parseVersion(tag);
    return version ? [version] : [];
  });
}

export class VersionError extends Error {
  override name = "VersionError";
}

export type VersionDecision =
  { releasable: true; version: string } | { releasable: false; reason: string };

interface VersionInputs {
  /** git-cliff's `--bumped-version`, with or without a `v` prefix. */
  candidate: string;
  /** Every tag name in the repository. */
  tags: readonly string[];
  /** The `package.json` version, or undefined with `none` metadata. */
  packageVersion?: string | undefined;
}

/**
 * Decide whether the candidate is releasable.
 *
 * Nothing to release is a normal outcome. A candidate that would move
 * versions backwards is an error, because it means a hand-edited version
 * or a misconfigured `cliff.toml`.
 */
export function decideVersion(inputs: VersionInputs): VersionDecision {
  const candidate = parseVersion(inputs.candidate);
  if (!candidate) {
    throw new VersionError(
      `git-cliff returned "${inputs.candidate.trim()}", which is not a vMAJOR.MINOR.PATCH version`,
    );
  }
  const packageVersion = parsePackageVersion(inputs.packageVersion);
  const existing = releaseVersions(inputs.tags);

  if (existing.length === 0) {
    // First release: a seeded package.json version such as 0.1.0 is releasable.
    return {
      releasable: true,
      version: formatVersion(packageVersion ?? candidate),
    };
  }

  if (existing.some((version) => compareVersions(version, candidate) === 0)) {
    return {
      releasable: false,
      reason: `Nothing to release: v${formatVersion(candidate)} already exists`,
    };
  }

  const highest = existing.reduce((a, b) =>
    compareVersions(a, b) >= 0 ? a : b,
  );
  if (compareVersions(candidate, highest) <= 0) {
    throw new VersionError(
      `Candidate ${formatVersion(candidate)} is not greater than the highest release tag ${formatVersion(highest)}`,
    );
  }
  if (packageVersion && compareVersions(candidate, packageVersion) < 0) {
    throw new VersionError(
      `Candidate ${formatVersion(candidate)} is less than the package.json version ${formatVersion(packageVersion)}`,
    );
  }
  return { releasable: true, version: formatVersion(candidate) };
}

function parsePackageVersion(text: string | undefined): Version | undefined {
  if (text === undefined) return undefined;
  const version = parseVersion(text);
  if (!version || text.trim().startsWith("v")) {
    throw new VersionError(
      `package.json version "${text}" is not a MAJOR.MINOR.PATCH version`,
    );
  }
  return version;
}
