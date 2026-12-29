import { describe, expect, test } from "bun:test";

import {
  afterFailedPush,
  classifyPush,
  isCommitSha,
  parseLsRemote,
  PushError,
  redact,
  remoteTagCommit,
  repositorySlug,
  resolveRemoteRef,
} from "../src/refs.ts";

const sha = (c: string) => c.repeat(40);
const DRIVE = sha("a");
const RELEASE = sha("b");
const OTHER = sha("c");

describe("ls-remote", () => {
  const refs = parseLsRemote(
    [
      `${sha("1")}\trefs/heads/main`,
      `${sha("2")}\trefs/tags/v1.0.0`,
      `${sha("3")}\trefs/tags/v1.0.0^{}`,
      `${sha("4")}\trefs/tags/0.9.0`,
      "warning: not a ref line",
      "",
    ].join("\n"),
  );

  test("parses ref lines and skips everything else", () => {
    expect(refs.size).toBe(4);
    expect(refs.get("refs/heads/main")).toBe(sha("1"));
  });

  test("peels annotated tags and keeps lightweight ones", () => {
    expect(remoteTagCommit(refs, "v1.0.0")).toBe(sha("3"));
    expect(remoteTagCommit(refs, "0.9.0")).toBe(sha("4"));
    expect(remoteTagCommit(refs, "v2.0.0")).toBeUndefined();
  });

  test("resolves branches, tags and full ref names", () => {
    expect(resolveRemoteRef(refs, "main")).toBe(sha("1"));
    expect(resolveRemoteRef(refs, "v1.0.0")).toBe(sha("3"));
    expect(resolveRemoteRef(refs, "refs/tags/v1.0.0")).toBe(sha("3"));
    expect(resolveRemoteRef(refs, "missing")).toBeUndefined();
  });

  test("recognizes full SHA-1 and SHA-256 object names only", () => {
    expect(isCommitSha(sha("a"))).toBe(true);
    expect(isCommitSha("a".repeat(64))).toBe(true);
    expect(isCommitSha("abc1234")).toBe(false);
    expect(isCommitSha("main")).toBe(false);
  });
});

describe("classifyPush", () => {
  const observe = (
    branchHead: string | undefined,
    tagCommit: string | undefined,
  ) =>
    classifyPush({
      driveCommit: DRIVE,
      releaseCommit: RELEASE,
      branchHead,
      tagCommit,
    }).kind;

  test("both refs at the release: pushed, and the error came after", () => {
    expect(observe(RELEASE, RELEASE)).toBe("pushed");
  });

  test("branch moved and no tag: not released, not a failure", () => {
    expect(
      classifyPush({
        driveCommit: DRIVE,
        releaseCommit: RELEASE,
        branchHead: OTHER,
        tagCommit: undefined,
      }),
    ).toEqual({
      kind: "moved",
      branchHead: OTHER,
    });
  });

  test("nothing changed: rejected for an unknown reason", () => {
    expect(observe(DRIVE, undefined)).toBe("rejected");
  });

  test("one ref updated without the other: inconsistent", () => {
    expect(observe(RELEASE, undefined)).toBe("inconsistent");
    expect(observe(DRIVE, RELEASE)).toBe("inconsistent");
    expect(observe(OTHER, OTHER)).toBe("inconsistent");
    expect(observe(undefined, undefined)).toBe("inconsistent");
  });
});

describe("repositorySlug", () => {
  test("takes the last two path segments", () => {
    expect(
      repositorySlug("https://github.com/ibuchanan/forge-ahead-errors.git"),
    ).toBe("ibuchanan/forge-ahead-errors");
    expect(repositorySlug("http://git:8080/git/owner/repo")).toBe("owner/repo");
  });

  test("rejects non-URLs and URLs without owner/name", () => {
    expect(() => repositorySlug("git@github.com:o/r.git")).toThrow(
      "is not a URL",
    );
    expect(() => repositorySlug("https://github.com/o")).toThrow(
      "no owner/name",
    );
  });
});

describe("redact", () => {
  const canary = "ghp_canaryCanaryCanaryCanary0123456789";

  test("removes GitHub tokens", () => {
    expect(redact(`token ${canary} leaked`)).toBe("token *** leaked");
    expect(redact("github_pat_11ABCDEFG0123456789_abcdefghijklmnop")).toBe(
      "***",
    );
  });

  test("removes URL credentials", () => {
    expect(
      redact("fatal: https://x-access-token:secret@github.com/o/r.git"),
    ).toBe("fatal: https://***@github.com/o/r.git");
  });

  test("removes authorization header values", () => {
    expect(redact("Authorization: Bearer abc.def")).toBe(
      "Authorization: Bearer ***",
    );
  });

  test("leaves ordinary text alone", () => {
    const text = "! [rejected] HEAD -> main (fetch first)";
    expect(redact(text)).toBe(text);
  });
});

describe("afterFailedPush", () => {
  const failed = (
    branchHead: string | undefined,
    tagCommit: string | undefined,
  ) => ({
    branch: "main",
    tag: "v1.2.0",
    driveCommit: DRIVE,
    releaseCommit: RELEASE,
    branchHead,
    tagCommit,
    gitError: "! [rejected]",
  });

  test("continues when the push landed anyway", () => {
    expect(afterFailedPush(failed(RELEASE, RELEASE))).toBeUndefined();
  });

  test("stops without failing when the branch moved", () => {
    expect(afterFailedPush(failed(OTHER, undefined))).toBe(
      `Not released: main moved to ${OTHER} while v1.2.0 was being prepared from ${DRIVE}. The run for the newer push releases both.`,
    );
  });

  test("fails with the observed refs when rejected", () => {
    expect(() => afterFailedPush(failed(DRIVE, undefined))).toThrow(
      new PushError(
        `Push of v1.2.0 (${RELEASE}) was rejected and no ref changed: main is at ${DRIVE} and v1.2.0 is at (missing). Check the token's permissions and branch protection, then rerun. Git said: ! [rejected]`,
      ),
    );
  });

  test("fails and says never to move a tag when the refs disagree", () => {
    expect(() => afterFailedPush(failed(RELEASE, undefined))).toThrow(
      "never move a tag",
    );
  });
});
