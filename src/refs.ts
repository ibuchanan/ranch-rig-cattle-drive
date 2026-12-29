/** Remote refs: parsing ls-remote and classifying a failed push (specification section 8.6). */

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function isCommitSha(ref: string): boolean {
  return SHA.test(ref);
}

/** `git ls-remote` output as a map from ref name to object name. */
export function parseLsRemote(output: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const line of output.split("\n")) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha && name && isCommitSha(sha)) refs.set(name, sha);
  }
  return refs;
}

/**
 * The commit a ref name resolves to on the remote: a branch, a tag (peeled
 * when annotated), or a full ref name. Undefined when the remote has none.
 */
export function resolveRemoteRef(
  refs: ReadonlyMap<string, string>,
  ref: string,
): string | undefined {
  const candidates = ref.startsWith("refs/")
    ? [`${ref}^{}`, ref]
    : [`refs/tags/${ref}^{}`, `refs/tags/${ref}`, `refs/heads/${ref}`];
  for (const name of candidates) {
    const sha = refs.get(name);
    if (sha) return sha;
  }
  return undefined;
}

/** The commit a tag points to on the remote, peeled when annotated. */
export function remoteTagCommit(
  refs: ReadonlyMap<string, string>,
  tag: string,
): string | undefined {
  return refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`);
}

type PushOutcome =
  /** The push landed and the error came afterwards: continue to publish. */
  | { kind: "pushed" }
  /** The branch moved during preparation: a normal, successful outcome. */
  | { kind: "moved"; branchHead: string }
  /** Neither ref changed and the branch hasn't moved: token or protection. */
  | { kind: "rejected" }
  /** The refs disagree, which an atomic push should never leave. */
  | { kind: "inconsistent" };

interface PushObservation {
  /** The remote branch head the release was cut from. */
  driveCommit: string;
  /** The release commit that was pushed. */
  releaseCommit: string;
  /** The remote branch head after the failed push, if the branch exists. */
  branchHead: string | undefined;
  /** The commit the release tag points to on the remote, if it exists. */
  tagCommit: string | undefined;
}

export function classifyPush(observed: PushObservation): PushOutcome {
  const { driveCommit, releaseCommit, branchHead, tagCommit } = observed;
  if (branchHead === releaseCommit && tagCommit === releaseCommit) {
    return { kind: "pushed" };
  }
  if (tagCommit === undefined) {
    if (branchHead === driveCommit) return { kind: "rejected" };
    if (branchHead !== undefined && branchHead !== releaseCommit) {
      return { kind: "moved", branchHead };
    }
  }
  return { kind: "inconsistent" };
}

export class PushError extends Error {
  override name = "PushError";
}

interface FailedPush extends PushObservation {
  branch: string;
  tag: string;
  /** Git's stderr from the failed push, already redacted. */
  gitError: string;
}

/**
 * What a failed push means for the run, once the remote refs are observed:
 * undefined to continue to publish, a message to stop without failing, or a
 * PushError that names the commit, the tag and both refs.
 */
export function afterFailedPush(failed: FailedPush): string | undefined {
  const { branch, tag, releaseCommit, branchHead, tagCommit } = failed;
  const outcome = classifyPush(failed);
  if (outcome.kind === "pushed") return undefined;
  if (outcome.kind === "moved") {
    return `Not released: ${branch} moved to ${outcome.branchHead} while ${tag} was being prepared from ${failed.driveCommit}. The run for the newer push releases both.`;
  }
  const observed = `${branch} is at ${branchHead ?? "(missing)"} and ${tag} is at ${tagCommit ?? "(missing)"}`;
  const problem =
    outcome.kind === "rejected"
      ? `was rejected and no ref changed: ${observed}. Check the token's permissions and branch protection, then rerun.`
      : `failed and the remote refs disagree: ${observed}. A person must resolve this; never move a tag.`;
  throw new PushError(
    `Push of ${tag} (${releaseCommit}) ${problem} Git said: ${failed.gitError}`,
  );
}

/** `owner/name` from a clone URL: its last two path segments, without `.git`. */
export function repositorySlug(repository: string): string {
  let path: string;
  try {
    path = new URL(repository).pathname;
  } catch (error) {
    throw new Error(`Repository "${repository}" is not a URL`, {
      cause: error,
    });
  }
  const segments = path
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (segments.length < 2) {
    throw new Error(`Repository "${repository}" has no owner/name path`);
  }
  return segments.slice(-2).join("/");
}

const CREDENTIALS = [
  // Credentials embedded in a URL.
  /(?<=[a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+(?::[^/@\s]*)?(?=@)/gi,
  // Authorization headers.
  /(?<=authorization:\s*(?:bearer|token|basic)\s+)\S+/gi,
  // GitHub token formats.
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
];

/**
 * Remove anything shaped like a credential from text bound for an error.
 * Defense in depth: Dagger already scrubs secret values from exec output.
 */
export function redact(text: string): string {
  return CREDENTIALS.reduce(
    (result, pattern) => result.replace(pattern, "***"),
    text,
  );
}
