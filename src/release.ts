/** GitHub Release responses and asset reconciliation (specification section 8.5). */

export interface Release {
  id: number;
  htmlUrl: string;
  assetNames: string[];
}

export class ReleaseError extends Error {
  override name = "ReleaseError";
}

/** The fields Cattle Drive uses from a GitHub release response. */
export function parseRelease(body: string): Release {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw new ReleaseError("GitHub returned a release that is not JSON", {
      cause: error,
    });
  }
  const release = value as {
    id?: unknown;
    html_url?: unknown;
    assets?: unknown;
  };
  if (typeof release.id !== "number" || typeof release.html_url !== "string") {
    throw new ReleaseError("GitHub returned a release without id or html_url");
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  return {
    id: release.id,
    htmlUrl: release.html_url,
    assetNames: assets.flatMap((asset) => {
      const name = (asset as { name?: unknown }).name;
      return typeof name === "string" ? [name] : [];
    }),
  };
}

interface AssetPlan {
  upload: string[];
  keep: string[];
}

/**
 * Which assets to upload. One that already exists by name is kept as it is,
 * never deleted or replaced, so publishing is safe to repeat.
 */
export function planAssets(
  existing: readonly string[],
  requested: readonly string[],
): AssetPlan {
  const seen = new Set<string>();
  for (const name of requested) {
    if (seen.has(name)) {
      throw new ReleaseError(`Two assets are named ${name}`);
    }
    seen.add(name);
  }
  const present = new Set(existing);
  return {
    upload: requested.filter((name) => !present.has(name)),
    keep: requested.filter((name) => present.has(name)),
  };
}

/** The request body that creates a release from a tag and its notes. */
export function createReleaseBody(tag: string, notes: string): string {
  return JSON.stringify({ tag_name: tag, name: tag, body: notes });
}

/** True when GitHub refused a create or upload because the thing already exists. */
export function isAlreadyExists(status: number, body: string): boolean {
  if (status !== 422) return false;
  try {
    const errors = (JSON.parse(body) as { errors?: unknown }).errors;
    return (
      Array.isArray(errors) &&
      errors.some(
        (error) => (error as { code?: unknown }).code === "already_exists",
      )
    );
  } catch {
    return false;
  }
}

/** What publishing returns: the release URL, then any assets it left in place. */
export function publishReport(url: string, kept: readonly string[]): string {
  return [url, ...kept.map((name) => `Kept existing asset ${name}`)].join("\n");
}
