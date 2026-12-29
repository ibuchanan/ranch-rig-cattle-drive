/**
 * CI and continuous delivery for Cattle Drive itself. Like any consumer's `ci`
 * module, it holds only repository facts: the toolchain, the checks, and how
 * Cattle Drive should release this repository. Every Git and GitHub step is
 * Cattle Drive's, called through its generated client.
 */
import {
  type CattleDrive,
  cattleDrive,
  CattleDrivePackageMetadata,
} from "@dagger.io/cattle-drive";
import {
  type Container,
  dag,
  type Directory,
  type Secret,
  type Workspace,
} from "@dagger.io/core";
import { check, func, object } from "@dagger.io/module";

/** oven/bun 1.5.0 (Debian): git-cliff and Fallow ship glibc binaries. */
const BUN =
  "oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8";

/** Where the repository sits in every container, checks and releases alike. */
const SRC = "/src";

const INSTALL = ["bun", "install", "--frozen-lockfile"];
const FORMAT = ["bun", "run", "format"];
const GIT_CLIFF = "node_modules/.bin/git-cliff";

/** The package.json scripts a release must pass, the same ones `dagger check` runs. */
const VERIFY = ["lint", "test"];

@object()
export class Ci {
  /** Git remote that releases are cut from and pushed to. */
  @func()
  repository: string;

  /** package.json, bun.lock and bunfig.toml: all that `bun install` reads. */
  manifest: Directory;

  /** The repository as Git sees it, without local-only state. */
  source: Directory;

  constructor(
    ws: Workspace,
    repository = "https://github.com/ibuchanan/ranch-rig-cattle-drive.git",
  ) {
    this.repository = repository;
    this.manifest = ws.directory("/", {
      include: ["package.json", "bun.lock", "bunfig.toml"],
    });
    this.source = ws.directory("/", {
      gitignore: true,
      exclude: [".git", ".claude"],
    });
  }

  /** The workspace with locked dependencies installed, ready to run scripts. */
  @func()
  container(): Container {
    return (
      toolchain()
        // Install from the manifest alone so source edits reuse this layer.
        .withDirectory(SRC, this.manifest)
        .withExec(INSTALL)
        .withDirectory(SRC, this.source)
    );
  }

  /** bun lint, bun fmt --check, bun check and Fallow. */
  @func()
  @check()
  async lint(): Promise<void> {
    await run(this.container(), "lint");
  }

  /** The Bun unit tests. */
  @func()
  @check()
  async test(): Promise<void> {
    await run(this.container(), "test");
  }

  /**
   * Release everything on the remote main branch that is not released yet.
   * Cattle Drive prepares the version and changelog from the remote head; the
   * same checks as `dagger check` run on the prepared tree; and only then does
   * Cattle Drive commit, tag, push and publish.
   *
   * Safe to run on every push: when main has nothing releasable, or moves on
   * while a release is being prepared, it changes nothing and says so.
   */
  @func({ cache: "never" })
  async release(
    /** Token that can read the repository, push to main and tags, and create releases. */
    githubToken: Secret,
    /** Commit and tag in a container, and report them, without pushing. */
    dryRun = false,
  ): Promise<string> {
    const drive = this.cattleDrive(githubToken).prepare(toolchain(), INSTALL, {
      format: FORMAT,
      gitCliff: GIT_CLIFF,
    });
    if (!(await drive.releasable())) return drive.reason();
    await Promise.all(VERIFY.map((script) => run(drive.container(), script)));
    return drive.ship({ assets: [], dryRun });
  }

  /** Create, or complete, the GitHub Release for a tag that was already pushed. */
  @func({ cache: "never" })
  async publish(
    /** Token that can read the repository and create releases. */
    githubToken: Secret,
    /** The pushed tag, such as v0.1.0. */
    tag: string,
    /** Release notes, only for lightweight tags, which carry no message. */
    notes = "",
  ): Promise<string> {
    return this.cattleDrive(githubToken).publish(tag, { assets: [], notes });
  }

  private cattleDrive(githubToken: Secret): CattleDrive {
    return cattleDrive(this.repository, githubToken, {
      branch: "main",
      metadata: CattleDrivePackageMetadata.Bun,
      authorName: "github-actions[bot]",
      authorEmail: "41898282+github-actions[bot]@users.noreply.github.com",
      apiUrl: "https://api.github.com",
      uploadsUrl: "https://uploads.github.com",
    });
  }
}

/** Cattle Drive's toolchain: Bun, and nothing that touches Git or GitHub. */
function toolchain(): Container {
  return dag.container().from(BUN).withWorkdir(SRC);
}

async function run(container: Container, script: string): Promise<void> {
  await container.withExec(["bun", "run", script]).sync();
}
