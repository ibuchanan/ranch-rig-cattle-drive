/**
 * Cattle Drive: release a repository from continuous delivery.
 *
 * The consumer owns its toolchain, checks, builds and `cliff.toml`. Cattle
 * Drive owns everything that touches Git history, remote refs or the GitHub
 * API, and runs it in its own pinned containers.
 */
import {
  type Container,
  type Directory,
  type File,
  ReturnType as ExecResult,
  type Secret,
} from "@dagger.io/core";
import { func, object } from "@dagger.io/module";

import { firstHeading, lineOf, unreleasedSectionError } from "./changelog.ts";
import {
  CHANGELOG,
  declaredFiles,
  readPackageVersion,
  undeclaredChanges,
  writeLockfileVersion,
  writePackageVersion,
} from "./metadata.ts";
import { publishTag } from "./publish.ts";
import {
  afterFailedPush,
  isCommitSha,
  redact,
  remoteTagCommit,
  resolveRemoteRef,
} from "./refs.ts";
import {
  asAuthor,
  clone,
  gitContainer,
  live,
  readRemote,
  type RemoteConfig,
  SRC,
} from "./remote.ts";
import { decideVersion, type VersionDecision } from "./version.ts";

export enum PackageMetadata {
  /** package.json and package-lock.json */
  Npm = "npm",
  /** package.json only; bun.lock is left unchanged */
  Bun = "bun",
  /** No package manifest; tags and CHANGELOG.md only */
  None = "none",
}

function withCommand(
  container: Container,
  command: readonly string[],
): Container {
  return command.length > 0 ? container.withExec([...command]) : container;
}

/** The repository at a commit, installed in the toolchain at /src. */
function installedAt(
  toolchain: Container,
  repository: Directory,
  install: readonly string[],
): Container {
  return withCommand(
    toolchain.withDirectory(SRC, repository).withWorkdir(SRC),
    install,
  );
}

@object()
export class CattleDrive {
  repository: string;
  githubToken: Secret;
  branch: string;
  metadata: PackageMetadata;
  authorName: string;
  authorEmail: string;
  apiUrl: string;
  uploadsUrl: string;

  constructor(
    /** HTTPS clone URL of the repository to release. */
    repository: string,
    /** Token that can read the repository, push the branch and tags, and create releases. */
    githubToken: Secret,
    /** The branch to release from. */
    branch = "main",
    /** Which package metadata carries the version. */
    metadata: PackageMetadata = PackageMetadata.Npm,
    /** Author and committer of the release commit, and tagger of its tag. */
    authorName = "github-actions[bot]",
    /** Email of the release commit's author, committer and tagger. */
    authorEmail = "41898282+github-actions[bot]@users.noreply.github.com",
    /** GitHub REST base URL; overridden by tests and for GitHub Enterprise. */
    apiUrl = "https://api.github.com",
    /** GitHub uploads base URL; overridden by tests and for GitHub Enterprise. */
    uploadsUrl = "https://uploads.github.com",
  ) {
    this.repository = repository;
    this.githubToken = githubToken;
    this.branch = branch;
    this.metadata = metadata;
    this.authorName = authorName;
    this.authorEmail = authorEmail;
    this.apiUrl = apiUrl;
    this.uploadsUrl = uploadsUrl;
  }

  /**
   * The repository at a ref, with its full history, installed in the toolchain at /src.
   * Resolved once per session, so every use of the container sees the same commit.
   */
  @func({ cache: "session" })
  async checkout(
    /** A branch, a tag, or a full commit SHA. */
    ref: string,
    toolchain: Container,
    /** The install command, such as ["npm", "ci"]; empty for none. */
    install: string[],
  ): Promise<Container> {
    const { refs, tagsKey } = await readRemote(this);
    const commit = isCommitSha(ref) ? ref : resolveRemoteRef(refs, ref);
    if (!commit) {
      throw new Error(`${this.repository} has no branch or tag named ${ref}`);
    }
    return installedAt(toolchain, clone(this, commit, tagsKey), install);
  }

  /**
   * Prepare the next release from the remote branch head.
   *
   * Cached for the session: every call on the returned Drive (releasable,
   * container, ship) sees the same head, so what the consumer checks is what
   * ships. A new run is a new session, and reads the head again.
   */
  @func({ cache: "session" })
  async prepare(
    /** The consumer's image and tools; it needs no Git, curl or credentials. */
    toolchain: Container,
    /** The install command, such as ["npm", "ci", "--no-audit", "--no-fund"]. */
    install: string[],
    /** The format command, such as ["npm", "run", "format"]; empty for none. */
    format: string[] = [],
    /** git-cliff for the toolchain's platform, relative to /src. */
    gitCliff = "node_modules/.bin/git-cliff",
  ): Promise<Drive> {
    const { refs, tagsKey } = await readRemote(this);
    const commit = refs.get(`refs/heads/${this.branch}`);
    if (!commit) {
      throw new Error(`${this.repository} has no branch ${this.branch}`);
    }
    const repository = clone(this, commit, tagsKey);
    const installed = installedAt(toolchain, repository, install);
    const drive = Object.assign(new Drive(), this.remote(), {
      commit,
      tagsKey,
      prepared: installed,
    });

    const decision = await this.decide(installed, repository, refs, gitCliff);
    if (!decision.releasable) {
      return Object.assign(drive, { reason: decision.reason });
    }
    await this.requireNoUnreleasedSection(installed, repository, gitCliff);
    const version = decision.version;
    const tag = `v${version}`;
    const release = await this.prepareRelease(
      installed,
      repository,
      version,
      gitCliff,
    );
    const prepared = withCommand(release.prepared, format);
    await this.requireOnlyDeclaredChanges(prepared);

    return Object.assign(drive, {
      releasable: true,
      version,
      tag,
      notes: release.notes,
      files: release.files,
      prepared,
    });
  }

  /** Create, or complete, the GitHub Release for a pushed tag. */
  @func({ cache: "never" })
  async publish(
    /** The pushed tag, such as v1.2.3. */
    tag: string,
    /** Files to attach; one whose name is already attached is left in place. */
    assets: File[] = [],
    /** Release notes, only for lightweight tags, which carry no message. */
    notes = "",
  ): Promise<string> {
    return publishTag(this, tag, assets, notes);
  }

  private remote(): RemoteConfig {
    return {
      repository: this.repository,
      githubToken: this.githubToken,
      branch: this.branch,
      authorName: this.authorName,
      authorEmail: this.authorEmail,
      apiUrl: this.apiUrl,
      uploadsUrl: this.uploadsUrl,
    };
  }

  /** The candidate version from git-cliff, checked against the version rules. */
  private async decide(
    installed: Container,
    repository: Directory,
    refs: ReadonlyMap<string, string>,
    gitCliff: string,
  ): Promise<VersionDecision> {
    const candidate = await installed
      .withExec([gitCliff, "--offline", "--bumped-version"])
      .stdout();
    const packageVersion =
      this.metadata === PackageMetadata.None
        ? undefined
        : readPackageVersion(await repository.file("package.json").contents());
    return decideVersion({ candidate, tags: tagNames(refs), packageVersion });
  }

  /**
   * Fail when CHANGELOG.md already has an unreleased section: prepending the
   * release would leave it below. The heading is rendered by the consumer's
   * git-cliff without a version, so it's whatever their template writes.
   */
  private async requireNoUnreleasedSection(
    installed: Container,
    repository: Directory,
    gitCliff: string,
  ): Promise<void> {
    if (!(await repository.exists(CHANGELOG))) return;
    const heading = firstHeading(
      await installed
        .withExec([gitCliff, "--offline", "--unreleased", "--strip", "header"])
        .stdout(),
    );
    if (heading === undefined) return;
    const line = lineOf(await repository.file(CHANGELOG).contents(), heading);
    if (line !== undefined) {
      throw new Error(unreleasedSectionError(heading, line));
    }
  }

  /** Write the version and changelog, and render the release notes. */
  private async prepareRelease(
    installed: Container,
    repository: Directory,
    version: string,
    gitCliff: string,
  ): Promise<{ prepared: Container; notes: string; files: string[] }> {
    const tag = `v${version}`;
    const { container, files } = await this.writeMetadata(
      installed,
      repository,
      version,
    );
    const changelog = (await repository.exists(CHANGELOG))
      ? "--prepend"
      : "--output";
    const prepared = container.withExec([
      gitCliff,
      "--offline",
      "--tag",
      tag,
      "--unreleased",
      changelog,
      CHANGELOG,
    ]);
    const notes = await installed
      .withExec([
        gitCliff,
        "--offline",
        "--unreleased",
        "--tag",
        tag,
        "--strip",
        "header",
      ])
      .stdout();
    return { prepared, notes, files: [CHANGELOG, ...files] };
  }

  /** Write the version into package metadata, without calling a package manager. */
  private async writeMetadata(
    installed: Container,
    repository: Directory,
    version: string,
  ): Promise<{ container: Container; files: string[] }> {
    let container = installed;
    const files: string[] = [];
    const edits: Array<[string, (text: string, version: string) => string]> =
      [];
    if (this.metadata !== PackageMetadata.None) {
      edits.push(["package.json", writePackageVersion]);
    }
    if (
      this.metadata === PackageMetadata.Npm &&
      (await repository.exists("package-lock.json"))
    ) {
      edits.push(["package-lock.json", writeLockfileVersion]);
    }
    for (const [file, edit] of edits) {
      const text = await repository.file(file).contents();
      container = container.withNewFile(`${SRC}/${file}`, edit(text, version));
      files.push(file);
    }
    return { container, files };
  }

  /** Fail when install or format changed anything a release commit must not carry. */
  private async requireOnlyDeclaredChanges(prepared: Container): Promise<void> {
    const status = await gitContainer(this)
      .withDirectory(SRC, prepared.directory(SRC), {
        exclude: ["**/node_modules"],
      })
      .withWorkdir(SRC)
      .withExec([
        "git",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
      ])
      .stdout();
    const undeclared = undeclaredChanges(status, declaredFiles(this.metadata));
    if (undeclared.length > 0) {
      throw new Error(
        `Preparing the release changed files outside ${declaredFiles(this.metadata).join(", ")}: ${undeclared.join(", ")}. ${this.branch} is probably not formatted; format it and push again.`,
      );
    }
  }
}

function tagNames(refs: ReadonlyMap<string, string>): string[] {
  return [...refs.keys()]
    .filter((name) => name.startsWith("refs/tags/") && !name.endsWith("^{}"))
    .map((name) => name.slice("refs/tags/".length));
}

/** One prepared release: releasable, or carrying the reason it isn't. */
@object()
export class Drive {
  /** The remote branch head the release is cut from. */
  @func()
  commit = "";
  @func()
  releasable = false;
  /** Why not, when releasable is false. */
  @func()
  reason = "";
  /** The version, such as 1.2.3; empty when not releasable. */
  @func()
  version = "";
  /** The tag, such as v1.2.3; empty when not releasable. */
  @func()
  tag = "";

  repository = "";
  githubToken!: Secret;
  branch = "";
  authorName = "";
  authorEmail = "";
  apiUrl = "";
  uploadsUrl = "";
  tagsKey = "";
  notes = "";
  files: string[] = [];
  prepared!: Container;

  /** The prepared tree, for the consumer's checks and builds. */
  @func()
  container(): Container {
    return this.prepared;
  }

  /** Commit, tag, push and publish; with dryRun, return the commit and tag without pushing. */
  @func({ cache: "never" })
  async ship(
    /** Files built from the prepared tree to attach to the release. */
    assets: File[] = [],
    /** Commit and tag in a container, and report them, without pushing. */
    dryRun = false,
  ): Promise<string> {
    if (!this.releasable) {
      throw new Error(`Nothing to ship: ${this.reason}`);
    }
    const tagged = this.commitAndTag();
    const releaseCommit = (
      await tagged.withExec(["git", "rev-parse", "HEAD"]).stdout()
    ).trim();

    if (dryRun) {
      const stat = await tagged
        .withExec(["git", "show", "--stat", "HEAD"])
        .stdout();
      return `Dry run: nothing was pushed.\n\n${stat}\nTag ${this.tag}:\n\n${this.notes}`;
    }

    const stopped = await this.push(tagged, releaseCommit);
    if (stopped) return stopped;

    let report: string;
    try {
      report = await publishTag(this, this.tag, assets, "");
    } catch (error) {
      throw new Error(
        `${this.tag} was pushed at ${releaseCommit}, but publishing failed: ${message(error)}. Recover with publish --tag=${this.tag}.`,
        { cause: error },
      );
    }
    return `Released ${this.tag} at ${releaseCommit}, cut from ${this.commit}.\n${report}`;
  }

  /**
   * The release commit and its annotated tag, in Cattle Drive's Git container.
   * Only the declared files come from the prepared tree, so builds and other
   * check output can't reach the commit.
   */
  private commitAndTag(): Container {
    let container = gitContainer(this)
      .withDirectory(SRC, clone(this, this.commit, this.tagsKey))
      .withWorkdir(SRC);
    for (const file of this.files) {
      container = container.withFile(
        `${SRC}/${file}`,
        this.prepared.file(`${SRC}/${file}`),
      );
    }
    return asAuthor(container, this)
      .withNewFile(
        "/tmp/release-notes",
        this.notes.trim() === "" ? this.tag : this.notes,
      )
      .withExec(["git", "add", "--", ...this.files])
      .withExec([
        "git",
        "commit",
        "--quiet",
        "-m",
        `chore(release): ${this.tag}`,
      ])
      .withExec([
        "git",
        "tag",
        "--annotate",
        "--cleanup=verbatim",
        "--file=/tmp/release-notes",
        this.tag,
      ]);
  }

  /**
   * Push the branch and tag atomically. Returns a message when the release
   * stops without failing, and throws when it fails; undefined means pushed.
   */
  private async push(
    tagged: Container,
    releaseCommit: string,
  ): Promise<string | undefined> {
    const pushed = live(tagged).withExec(
      [
        "git",
        "-c",
        "push.followTags=false",
        "push",
        "--atomic",
        "origin",
        `HEAD:refs/heads/${this.branch}`,
        `refs/tags/${this.tag}`,
      ],
      { expect: ExecResult.Any },
    );
    if ((await pushed.exitCode()) === 0) return undefined;

    // Classify before deciding anything: the push may have landed anyway.
    const gitError = redact((await pushed.stderr()).trim());
    const { refs } = await readRemote(this);
    return afterFailedPush({
      branch: this.branch,
      tag: this.tag,
      driveCommit: this.commit,
      releaseCommit,
      branchHead: refs.get(`refs/heads/${this.branch}`),
      tagCommit: remoteTagCommit(refs, this.tag),
      gitError,
    });
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
