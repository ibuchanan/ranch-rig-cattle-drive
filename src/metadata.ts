/** Package metadata edits and the declared release files (specification section 8.4). */

type MetadataKind = "npm" | "bun" | "none";

export const CHANGELOG = "CHANGELOG.md";

/** The metadata files a release writes for each kind. */
function metadataFiles(kind: MetadataKind): string[] {
  switch (kind) {
    case "npm":
      return ["package.json", "package-lock.json"];
    case "bun":
      // bun.lock carries no root version; its bytes stay unchanged.
      return ["package.json"];
    case "none":
      return [];
  }
}

/** Every file a release commit may change. */
export function declaredFiles(kind: MetadataKind): string[] {
  return [CHANGELOG, ...metadataFiles(kind)];
}

export class MetadataError extends Error {
  override name = "MetadataError";
}

type JsonObject = Record<string, unknown>;

function parseObject(file: string, text: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new MetadataError(`${file} is not valid JSON`, { cause: error });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MetadataError(`${file} is not a JSON object`);
  }
  return value as JsonObject;
}

/** The indentation of the first indented line, so a rewrite keeps the file's style. */
function detectIndent(text: string): string | number {
  const match = /^[ \t]+(?=\S)/m.exec(text);
  return match ? match[0] : 2;
}

function serialize(original: string, value: JsonObject): string {
  const newline = original.endsWith("\n") ? "\n" : "";
  return JSON.stringify(value, null, detectIndent(original)) + newline;
}

/** The `version` field of a package.json, if it has one. */
export function readPackageVersion(text: string): string | undefined {
  const version = parseObject("package.json", text)["version"];
  if (version === undefined) return undefined;
  if (typeof version !== "string") {
    throw new MetadataError("package.json version is not a string");
  }
  return version;
}

/**
 * Set `version` in package.json. JSON.parse keeps insertion order for
 * non-numeric keys, so key order survives; `format` normalizes whitespace.
 */
export function writePackageVersion(text: string, version: string): string {
  const pkg = parseObject("package.json", text);
  pkg["version"] = version;
  return serialize(text, pkg);
}

/** Set the lockfile's `version` and, when present, `packages[""].version`. */
export function writeLockfileVersion(text: string, version: string): string {
  const lock = parseObject("package-lock.json", text);
  lock["version"] = version;
  const packages = lock["packages"];
  if (typeof packages === "object" && packages !== null) {
    const root = (packages as JsonObject)[""];
    if (typeof root === "object" && root !== null) {
      (root as JsonObject)["version"] = version;
    }
  }
  return serialize(text, lock);
}

/**
 * Paths from `git status --porcelain=v1 -z --untracked-files=all`.
 * A rename or copy reports both its new and its original path.
 */
export function porcelainPaths(output: string): string[] {
  const fields = output.split("\0").filter((field) => field !== "");
  const paths: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] as string;
    const status = field.slice(0, 2);
    paths.push(field.slice(3));
    if (status.includes("R") || status.includes("C")) {
      const original = fields[++i];
      if (original !== undefined) paths.push(original);
    }
  }
  return paths;
}

/** Changed paths outside the declared files, sorted and unique. */
export function undeclaredChanges(
  output: string,
  declared: readonly string[],
): string[] {
  const allowed = new Set(declared);
  return [...new Set(porcelainPaths(output))]
    .filter((path) => !allowed.has(path))
    .sort();
}
