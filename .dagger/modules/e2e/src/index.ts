/**
 * End-to-end checks for Cattle Drive (specification section 11): each releases
 * from a disposable Git server to a fake GitHub API, through the generated
 * client, exactly as a consumer's `ci` module would.
 */
import { CattleDrivePackageMetadata as Metadata } from "@dagger.io/cattle-drive";
import { check, func, object } from "@dagger.io/module";

import {
  baseFiles,
  CANARY,
  type Commit,
  tarball,
  World,
  type WorldOptions,
} from "./fixtures.ts";

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, what: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${what}: expected ${e}, got ${a}`);
}

function assertIncludes(text: string, part: string, what: string): void {
  assert(
    text.includes(part),
    `${what}: expected to include ${JSON.stringify(part)}, got:\n${text}`,
  );
}

function assertNoCanary(text: string, what: string): void {
  assert(!text.includes(CANARY), `${what} contains the token`);
}

/** The error a call throws, or a failure if it doesn't throw. */
async function failure(call: Promise<unknown>, what: string): Promise<string> {
  try {
    await call;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${what}: expected a failure, but it succeeded`);
}

/** A tagged 0.1.0 release, then the given commits. */
function released(metadata: Metadata, ...commits: Commit[]): Commit[] {
  return [
    {
      message: "feat: initial herd",
      files: baseFiles(metadata),
      tag: "v0.1.0",
      annotated: true,
    },
    ...commits,
  ];
}

function scenario(
  name: string,
  commits: readonly Commit[],
  run: (world: World) => Promise<void>,
  options: WorldOptions = {},
): Promise<void> {
  return new World(name, commits, options).run(run);
}

/** A changelog as a 0.1.0 release left it: seven lines, no unreleased section. */
const CHANGELOG_0_1_0 =
  "# Changelog\n\n## [0.1.0]\n\n### Features\n\n- Initial herd\n";

/** Changed files in the release commit, one per line. */
const RELEASE_FILES = "git show --format= --name-only HEAD";

@object()
export class E2E {
  /** First release: the seeded package.json version, an annotated tag, a release with its asset. */
  @func()
  @check()
  async firstRelease(): Promise<void> {
    await scenario(
      "first",
      [{ message: "feat: initial herd", files: baseFiles(Metadata.Npm) }],
      async (world) => {
        const drive = world.prepare();
        assertEqual(await drive.releasable(), true, "releasable");
        assertEqual(await drive.version(), "0.1.0", "version");
        const shipped = await drive.ship({
          assets: [tarball("herd-0.1.0.tgz")],
          dryRun: false,
        });
        assertIncludes(shipped, "Released v0.1.0", "ship result");
        assertNoCanary(shipped, "ship result");

        assertEqual(
          await world.inRemote("git log -1 --format=%s"),
          "chore(release): v0.1.0\n",
          "release commit",
        );
        assertEqual(
          await world.inRemote("git cat-file -t v0.1.0"),
          "tag\n",
          "tag type",
        );
        // package.json and its lockfile already say 0.1.0, so only the changelog changes.
        assertEqual(
          await world.inRemote(RELEASE_FILES),
          "CHANGELOG.md\n",
          "release commit files",
        );
        assertIncludes(
          await world.inRemote("cat CHANGELOG.md"),
          "## [0.1.0]",
          "changelog",
        );
        const lock = JSON.parse(await world.inRemote("cat package-lock.json"));
        assertEqual(
          [lock.version, lock.packages[""].version],
          ["0.1.0", "0.1.0"],
          "lockfile versions",
        );

        const [release] = await world.releases();
        assert(release !== undefined, "no release was created");
        assertEqual(release.tag_name, "v0.1.0", "release tag");
        assertIncludes(
          release.body,
          "Initial herd",
          "release notes from the tag message",
        );
        assertEqual(
          release.assets.map((a) => a.name),
          ["herd-0.1.0.tgz"],
          "assets",
        );
        assert(
          (await world.requests()).every((r) => r.authorized),
          "a request lacked the token",
        );

        // The release commit doesn't count toward the next version. prepare is
        // cached for the session, so ask with different arguments to read again.
        const again = world.prepare(["true"]);
        assertEqual(
          await again.releasable(),
          false,
          "releasable after releasing",
        );
        assertIncludes(await again.reason(), "v0.1.0 already exists", "reason");

        // checkout leaves no credentials in the tree it hands the consumer.
        const tree = world
          .cattleDrive()
          .checkout("v0.1.0", world.toolchain(), []);
        assertNoCanary(
          await tree
            .withExec(["sh", "-c", "cat .git/config; git-cliff --version"])
            .stdout(),
          "checkout",
        );
      },
    );
  }

  /** A fix bumps the patch version. */
  @func()
  @check()
  async patchRelease(): Promise<void> {
    await scenario(
      "patch",
      released(Metadata.Npm, { message: "fix: mend the fence" }),
      async (world) => {
        assertEqual(await world.prepare().version(), "0.1.1", "version");
      },
    );
  }

  /** A feature bumps the minor version. */
  @func()
  @check()
  async minorRelease(): Promise<void> {
    await scenario(
      "minor",
      released(Metadata.Npm, { message: "feat: add a corral" }),
      async (world) => {
        assertEqual(await world.prepare().version(), "0.2.0", "version");
      },
    );
  }

  /** A breaking change on 0.x bumps the minor version, as cliff.toml asks. */
  @func()
  @check()
  async breakingOnZero(): Promise<void> {
    await scenario(
      "breaking",
      released(Metadata.Npm, { message: "feat!: rename the herd" }),
      async (world) => {
        assertEqual(await world.prepare().version(), "0.2.0", "version");
      },
    );
  }

  /** Nothing since the last tag is a normal outcome, not a failure. */
  @func()
  @check()
  async nothingToRelease(): Promise<void> {
    await scenario("nothing", released(Metadata.Npm), async (world) => {
      const drive = world.prepare();
      assertEqual(await drive.releasable(), false, "releasable");
      assertEqual(
        await drive.reason(),
        "Nothing to release: v0.1.0 already exists",
        "reason",
      );
      assertEqual(await drive.tag(), "", "tag");
      assertIncludes(
        await failure(drive.ship({ dryRun: false }), "ship"),
        "Nothing to ship",
        "ship error",
      );
    });
  }

  /** Historical unprefixed lightweight tags count as releases. */
  @func()
  @check()
  async unprefixedTags(): Promise<void> {
    await scenario(
      "unprefixed",
      [
        {
          message: "feat: initial herd",
          files: baseFiles(Metadata.Npm),
          tag: "0.1.0",
        },
        { message: "feat: add a corral" },
      ],
      async (world) => {
        const drive = world.prepare();
        assertEqual(await drive.version(), "0.2.0", "version");
        assertEqual(await drive.tag(), "v0.2.0", "canonical tag");
      },
    );
  }

  /** A dry run commits and tags in a container, reports both, and pushes nothing. */
  @func()
  @check()
  async dryRun(): Promise<void> {
    await scenario(
      "dryrun",
      released(Metadata.Npm, { message: "feat: add a corral" }),
      async (world) => {
        const before = await world.inRemote("git rev-parse HEAD");
        const report = await world.prepare().ship({ dryRun: true });
        assertIncludes(report, "Dry run: nothing was pushed.", "report");
        assertIncludes(report, "chore(release): v0.2.0", "report commit");
        assertIncludes(report, "Add a corral", "report tag message");
        assertEqual(
          await world.inRemote("git rev-parse HEAD"),
          before,
          "remote main",
        );
        assertEqual(
          await world.inRemote("git tag --list v0.2.0"),
          "",
          "remote tag",
        );
        assertEqual(await world.releases(), [], "releases");
      },
    );
  }

  /** Main moving during preparation stops the release without failing. */
  @func()
  @check()
  async mainMoved(): Promise<void> {
    await scenario(
      "moved",
      released(Metadata.Npm, { message: "feat: add a corral" }),
      async (world) => {
        const drive = world.prepare();
        assertEqual(await drive.version(), "0.2.0", "version");
        await world.pushConcurrentCommit();
        const result = await drive.ship({
          assets: [tarball("herd.tgz")],
          dryRun: false,
        });
        assertIncludes(result, "Not released: main moved to", "ship result");
        assertEqual(
          await world.inRemote("git tag --list v0.2.0"),
          "",
          "remote tag",
        );
        assertEqual(
          await world.inRemote("git log -1 --format=%s"),
          "feat: concurrent change\n",
          "remote main",
        );
        assertEqual(await world.releases(), [], "releases");
      },
    );
  }

  /** A transport error after the push landed: classified as pushed, then published. */
  @func()
  @check()
  async errorAfterPush(): Promise<void> {
    await scenario(
      "transport",
      released(Metadata.Npm, { message: "fix: mend the fence" }),
      async (world) => {
        const drive = world.prepare();
        assertEqual(await drive.version(), "0.1.1", "version");
        await world.control("git", "fail-after-receive");
        const result = await drive.ship({
          assets: [tarball("herd.tgz")],
          dryRun: false,
        });
        assertIncludes(result, "Released v0.1.1", "ship result");
        assertEqual(
          await world.inRemote("git cat-file -t v0.1.1"),
          "tag\n",
          "remote tag",
        );
        assertEqual(
          (await world.releases()).map((r) => r.tag_name),
          ["v0.1.1"],
          "releases",
        );
      },
    );
  }

  /** Publishing fails after the push; publish completes it, and repeating changes nothing. */
  @func()
  @check()
  async publishRecovery(): Promise<void> {
    await scenario(
      "recovery",
      released(Metadata.Npm, { message: "feat: add a corral" }),
      async (world) => {
        await world.control("github", "fail", {
          method: "POST",
          path: "^/repos/.+/releases$",
          status: 500,
          times: 1,
        });
        const error = await failure(
          world
            .prepare()
            .ship({ assets: [tarball("herd.tgz")], dryRun: false }),
          "ship",
        );
        assertIncludes(error, "v0.2.0 was pushed at", "ship error");
        assertIncludes(error, "but publishing failed", "ship error");
        assertIncludes(error, "publish --tag=v0.2.0", "ship error");
        assertNoCanary(error, "ship error");
        assertEqual(
          await world.inRemote("git cat-file -t v0.2.0"),
          "tag\n",
          "remote tag",
        );
        assertEqual(await world.releases(), [], "releases before recovery");

        const published = await world
          .cattleDrive()
          .publish("v0.2.0", { assets: [tarball("herd.tgz")], notes: "" });
        const [release] = await world.releases();
        assert(release !== undefined, "publish created no release");
        assertEqual(published, release.html_url, "publish result");
        assertIncludes(
          release.body,
          "Add a corral",
          "release notes from the tag message",
        );
        assertEqual(
          release.assets.map((a) => a.name),
          ["herd.tgz"],
          "assets",
        );

        const before = (await world.requests()).length;
        const repeated = await world
          .cattleDrive()
          .publish("v0.2.0", { assets: [tarball("herd.tgz")], notes: "" });
        assertEqual(
          repeated,
          `${release.html_url}\nKept existing asset herd.tgz`,
          "repeated publish",
        );
        const after = (await world.requests()).slice(before);
        assertEqual(
          after.map((r) => r.method),
          ["GET"],
          "requests from the repeated publish",
        );
        assertEqual(
          (await world.releases())[0]?.assets.length,
          1,
          "assets after repeating",
        );
      },
    );
  }

  /** An asset already attached under the same name is kept, never replaced. */
  @func()
  @check()
  async existingAsset(): Promise<void> {
    await scenario(
      "asset",
      released(Metadata.Npm, { message: "fix: mend the fence" }),
      async (world) => {
        await world
          .prepare()
          .ship({ assets: [tarball("herd.tgz")], dryRun: false });
        const report = await world.cattleDrive().publish("v0.1.1", {
          assets: [tarball("herd.tgz"), tarball("herd.sbom.json")],
          notes: "",
        });
        assertIncludes(report, "Kept existing asset herd.tgz", "report");
        const [release] = await world.releases();
        assertEqual(
          release?.assets.map((a) => a.name),
          ["herd.tgz", "herd.sbom.json"],
          "assets",
        );
      },
    );
  }

  /** Bun metadata writes package.json only, and leaves bun.lock byte for byte. */
  @func()
  @check()
  async bunMetadata(): Promise<void> {
    await scenario(
      "bun",
      released(Metadata.Bun, { message: "feat: add a corral" }),
      async (world) => {
        const before = await world.inRemote("sha256sum bun.lock");
        await world.prepare().ship({ dryRun: false });
        assertEqual(
          await world.inRemote(RELEASE_FILES),
          "CHANGELOG.md\npackage.json\n",
          "release commit files",
        );
        assertEqual(
          await world.inRemote("sha256sum bun.lock"),
          before,
          "bun.lock",
        );
        const pkg = JSON.parse(await world.inRemote("cat package.json"));
        assertEqual(pkg.version, "0.2.0", "package.json version");
      },
      { metadata: Metadata.Bun },
    );
  }

  /** No package manifest: git-cliff decides the first version, and only the changelog changes. */
  @func()
  @check()
  async noMetadata(): Promise<void> {
    await scenario(
      "none",
      [{ message: "feat: initial herd", files: baseFiles(Metadata.None) }],
      async (world) => {
        const drive = world.prepare();
        const version = await drive.version();
        assert(
          /^0\.\d+\.\d+$/.test(version),
          `version: expected 0.x, got ${version}`,
        );
        await drive.ship({ dryRun: false });
        assertEqual(
          await world.inRemote(RELEASE_FILES),
          "CHANGELOG.md\n",
          "release commit files",
        );
        assertEqual(
          await world.inRemote(`git cat-file -t v${version}`),
          "tag\n",
          "remote tag",
        );
      },
      { metadata: Metadata.None },
    );
  }

  /** An unreleased section in CHANGELOG.md fails preparation, before anything is written. */
  @func()
  @check()
  async unreleasedSection(): Promise<void> {
    await scenario(
      "unreleased",
      released(Metadata.Npm, {
        message: "feat: add a corral",
        files: {
          "CHANGELOG.md": `${CHANGELOG_0_1_0}\n## [unreleased]\n\n- Hand-written note\n`,
        },
      }),
      async (world) => {
        const error = await failure(world.prepare().releasable(), "prepare");
        assertIncludes(
          error,
          'CHANGELOG.md has an unreleased section, "## [unreleased]", at line 9.',
          "prepare error",
        );
        assertIncludes(error, "Remove the section", "prepare error");
      },
    );
  }

  /** Without an unreleased section, the new release goes above the old ones. */
  @func()
  @check()
  async existingChangelog(): Promise<void> {
    await scenario(
      "changelog",
      released(Metadata.Npm, {
        message: "feat: add a corral",
        files: { "CHANGELOG.md": CHANGELOG_0_1_0 },
      }),
      async (world) => {
        await world.prepare().ship({ dryRun: false });
        const changelog = await world.inRemote("cat CHANGELOG.md");
        const added = changelog.indexOf("## [0.2.0]");
        const kept = changelog.indexOf("## [0.1.0]");
        assert(
          added !== -1 && kept !== -1 && added < kept,
          `changelog: expected 0.2.0 above 0.1.0, got:\n${changelog}`,
        );
        assertIncludes(changelog, "- Initial herd", "changelog keeps 0.1.0");
      },
    );
  }

  /** Formatting that touches undeclared files fails preparation: main wasn't formatted. */
  @func()
  @check()
  async undeclaredChanges(): Promise<void> {
    await scenario(
      "undeclared",
      released(Metadata.Npm, { message: "feat: add a corral" }),
      async (world) => {
        const drive = world.prepare([
          "sh",
          "-c",
          "echo unformatted >> README.md",
        ]);
        const error = await failure(drive.releasable(), "prepare");
        assertIncludes(
          error,
          "outside CHANGELOG.md, package.json, package-lock.json: README.md",
          "prepare error",
        );
      },
    );
  }
}
