# Cattle Drive specification

Status: **proposed** (2026-12-29). This is a draft for the new
`ranch-rig-cattle-drive` repository, where it becomes `specs/00-cattle-drive-overview.md`.
Nothing described here is implemented as a shared module yet.

## 1. Purpose

`cattle-drive` is a Dagger module that releases a repository from continuous
delivery. It works out the next version from Conventional Commits,
updates package metadata and `CHANGELOG.md`, commits, tags,
pushes to `main` atomically, and publishes a GitHub Release with the
consumer's build artifacts attached.

It follows the lifecycle theme of the ranch rigs:
[Drop Calf](https://github.com/ibuchanan/ranch-rig-drop-calf) starts and maintains
a repository, and Cattle Drive drives each verified version to market.

The consuming repository keeps ownership of everything it alone knows:
its toolchain, its checks, how to build and pack its artifacts, and its
`cliff.toml` policy. Cattle Drive owns everything that touches Git history,
remote refs, or the GitHub API.

## 2. Evidence: two repositories, one release procedure

Two repositories already release on every passing push to `main`.
Each one has a TypeScript Dagger module at `.dagger/modules/ci`:

| Repository                    | Kind                      | Releases    | Toolchain                   | Build step      |
| ----------------------------- | ------------------------- | ----------- | --------------------------- | --------------- |
| `forge-ahead-errors`          | TypeScript library        | since 0.6.0 | `node:22-bookworm`          | `npm run build` |
| `tool-forge-prelint-ast-grep` | ast-grep rules (no build) | pending     | `node:24-bookworm` + yq, jq | none            |

Comparing them file by file on 2026-12-29:

- **Identical:** `.github/workflows/delivery.yml`, `cliff.toml`,
  `dagger.toml`, and the generated module scaffolding.
  `secretspec.toml` differs only in the project name.
- **Identical in `src/index.ts`:** every function that touches Git or GitHub:
  `release`, `publish`, `remote`, `checkout`, `git`, `publishRelease`,
  `packTarball`, and the `CREDENTIAL_HELPER` and `PUBLISH_RELEASE` constants.
  That's about 230 of each module's roughly 400 lines.
- **Different:** only repository facts.
  These are the base image, extra CLI tools, the list of checks (always
  `npm run <script>`), and whether to build before packing.

The shared code is release code, so that's the code to extract. The checks stay
in each repository because they're what makes each repository different.

## 3. Goals and non-goals

Goals:

- One implementation of releasing, consumed by pinned version from every
  library, tool and agent-skill repository.
- Each consumer's `ci` module keeps only repository facts. The diff between two
  consumers' modules contains no Git or GitHub code.
- Works with any toolchain image: npm or Bun, Node or not. Cattle Drive runs Git
  and HTTP in its own pinned container, not in the consumer's.
- Every failure leaves a state that can be explained and recovered, and recovery
  never moves a tag or rewrites history.
- The module tests itself against a disposable Git remote and a fake GitHub API,
  without touching real repositories.

Non-goals:

- **Running checks, building, or packing.** The consumer does these between
  preparing and shipping (section 6).
- **Publishing to the npm registry, deploying Forge apps, or announcing on public
  channels.** Forge apps version themselves.
- **Owning `cliff.toml`.** Drop Calf seeds it and the repository owner maintains it.
  Cattle Drive requires two rules in it (section 9).
- **Releasing from a laptop.** Releases come from CI, against the remote branch.
  Locally you can only rehearse with `dryRun`.
- **Monorepos, release trains, prereleases, or overriding the version by hand.**

## 4. Relationship to Drop Calf specification 07

[Drop Calf `specs/07-project-release.md`](https://github.com/ibuchanan/ranch-rig-drop-calf/blob/main/specs/07-project-release.md)
specifies a local `release` script (section 3) and a future tool named
`ranch-rig-release` (section 4). Cattle Drive replaces that future tool.

**Kept from specification 07:**

- the stages: preflight, generate, commit, tag, push, announce
- Conventional Commits and git-cliff as the only source of the version
- the consumer's installed `git-cliff`, so `changelog` stays the only owner of its pin
- canonical `vX.Y.Z` tags, with historical unprefixed tags checked for collisions
- the first-release rule, and the rule that the candidate version must exceed the last release
- staging only the declared files, and the Bun lockfile bytes unchanged
- an atomic push, and querying the remote refs before retrying after a transport error
- announcing only after the remote refs are confirmed

**Changed from specification 07, needing an amendment there:**

| Specification 07                                                       | Cattle Drive                                                                       | Why                                                                                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The tool is a devDependency, "never … a Dagger module requirement"     | A Dagger module, pinned by tag in the consumer's `ci` module                       | The two working pipelines are Dagger modules, and the shared code needs Dagger containers and secrets.                  |
| A repository releases "without calling Drop Calf or Dagger"            | A repository releases from CI through Dagger; locally you only rehearse (`dryRun`) | A release cut from the remote branch can't release unpushed or unchecked local work, and needs no clean-worktree audit. |
| `bun run release` checks for a checked-out `main` and a clean worktree | Clones the remote branch at its current head                                       | The working tree never comes into it.                                                                                   |
| A failed check exits nonzero with the files left in place              | A failed check fails the CI job, and nothing is written outside the containers     | Preparing happens in containers.                                                                                        |

Drop Calf's local `scripts/release.sh` (section 3) can stay as the fallback for
repositories without CI. Drop Calf would then add a `delivery` capability that
wires a consumer `ci` module to Cattle Drive (section 12). That's decision 1 in
section 14.

## 5. Terms

| Term          | Meaning                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Toolchain** | The consumer's `Container`: the image and tools its checks and builds need. Cattle Drive puts the repository at `/src` inside it and runs only the commands the consumer names. |
| **Drive**     | One prepared release: the remote commit it's cut from, the candidate version, and the prepared tree in the toolchain. It's either releasable, or it carries a reason it isn't.  |
| **Ship**      | Commit the prepared tree, tag it, push atomically, and publish.                                                                                                                 |
| **Publish**   | Create or complete the GitHub Release for a pushed tag. Safe to repeat.                                                                                                         |
| **Asset**     | A `File` the consumer built from the prepared tree and asked to attach, such as an npm tarball.                                                                                 |

## 6. Division of responsibility

| Concern                                         | Owner                      | Notes                                                                                  |
| ----------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| Clone, version, changelog, metadata             | Cattle Drive               | Runs the consumer's install, format and `git-cliff` commands in the toolchain.         |
| Checks on the prepared tree                     | Consumer                   | Its `verify(drive.container())`, the same scripts as `dagger check`.                   |
| Build and pack assets                           | Consumer                   | From `drive.container()`. Build output never reaches the release commit (section 8.3). |
| Commit, tag, push, classify push failures       | Cattle Drive               | In its own Git container.                                                              |
| GitHub Release and asset upload                 | Cattle Drive               | In its own HTTP container. Notes come from the annotated tag.                          |
| Token                                           | Consumer passes a `Secret` | From `env://GITHUB_TOKEN` in CI. Locally from SecretSpec.                              |
| When to run (workflow, concurrency, loop guard) | Consumer workflow          | Optionally Cattle Drive's reusable workflow (section 10.3).                            |
| Commit parsing and the skip rules               | Consumer `cliff.toml`      | It must include two rules (section 9).                                                 |

## 7. Module API

This sketch is in TypeScript. Names are final; signatures may change in review.

```ts
enum PackageMetadata {
  Npm = "npm", // package.json and package-lock.json
  Bun = "bun", // package.json only; bun.lock is left unchanged
  None = "none", // no package manifest; tags and CHANGELOG.md only
}

@object()
export class CattleDrive {
  constructor(
    /** HTTPS clone URL of the repository to release. */
    repository: string,
    /** Token that can read the repository, push the branch and tags, and create releases. */
    githubToken: Secret,
    branch = "main",
    metadata: PackageMetadata = PackageMetadata.Npm,
    authorName = "github-actions[bot]",
    authorEmail = "41898282+github-actions[bot]@users.noreply.github.com",
    /** GitHub REST base URL; overridden by tests and for GitHub Enterprise. */
    apiUrl = "https://api.github.com",
    uploadsUrl = "https://uploads.github.com",
  ) {}

  /** The repository at a ref, with its full history, installed in the toolchain at /src. */
  @func({ cache: "session" })
  checkout(ref: string, toolchain: Container, install: string[]): Container;

  /** Prepare the next release from the remote branch head. */
  @func({ cache: "session" })
  prepare(
    toolchain: Container,
    install: string[], // e.g. ["npm", "ci", "--no-audit", "--no-fund"]
    format: string[] = [], // e.g. ["npm", "run", "format"]
    gitCliff = "node_modules/.bin/git-cliff",
  ): Promise<Drive>;

  /** Create, or complete, the GitHub Release for a pushed tag. */
  @func({ cache: "never" })
  publish(
    tag: string,
    assets: File[] = [],
    notes = "", // only for lightweight tags, which carry no message
  ): Promise<string>;
}

@object()
export class Drive {
  @func() commit: string; // remote branch head the release is cut from
  @func() releasable: boolean;
  @func() reason: string; // why not, when releasable is false
  @func() version: string; // "1.2.3"; empty when not releasable
  @func() tag: string; // "v1.2.3"; empty when not releasable
  /** The prepared tree, for the consumer's checks and builds. */
  @func() container(): Container;
  /** Commit, tag, push and publish; with dryRun, return the commit and tag without pushing. */
  @func({ cache: "never" })
  ship(assets: File[] = [], dryRun = false): Promise<string>;
}
```

`prepare` and `checkout` are cached for the session, not `"never"`. A Dagger
client sends the whole call chain again for every call. With `"never"`, each of
`releasable()`, `container()` and `ship()` would rerun `prepare` and could see a
newer head. With `"session"`, a `Drive` is one snapshot for the whole run, and a
new run reads the remote again. `publish` and `ship` have side effects, so they
stay `"never"`.

## 8. Release procedure

### 8.1 Prepare

1. Read the head of `branch` with `git ls-remote`, using the token.
   This is `Drive.commit`.
2. In Cattle Drive's Git container, do a full clone with tags, then
   `git checkout --detach <commit>`. Key the clone on the commit and a hash of
   the remote's tag refs, so the cache can't serve an old head or an old set of
   tags. A tag pushed or deleted without a new commit changes the version
   decision.
3. Mount the clone, including `.git`, at `/src` in the toolchain, then run `install`.
4. Find the candidate with `<gitCliff> --offline --bumped-version`, and strip any `v` prefix.
5. Decide whether the candidate is releasable (section 8.2).
   If it isn't, return a `Drive` with `releasable: false` and a reason. Nothing has failed.
6. Fail if `CHANGELOG.md` already has an unreleased section: the heading that
   `<gitCliff> --offline --unreleased --strip header` renders first, as a whole
   line. Prepending would leave it below the new release
   ([specification 01](01-forge-app-delivery.md), section 10.1).
7. Write the version to package metadata (section 8.4).
8. Run `<gitCliff> --offline --tag v<version> --unreleased --prepend CHANGELOG.md`,
   creating `CHANGELOG.md` if it's missing.
9. Render the release notes with
   `<gitCliff> --offline --unreleased --tag v<version> --strip header`,
   and keep them in the `Drive`.
10. Run `format`, if the consumer gave one.
11. Fail if anything changed outside the declared files:
    `CHANGELOG.md` and the metadata files.
    If formatting touches other files, `main` wasn't formatted, and the consumer's checks would fail anyway.

### 8.2 Version rules

- **Nothing to release:** `v<candidate>` or `<candidate>` already exists as a tag.
  git-cliff returns the latest version when no commit since it counts.
  This is a normal outcome, not a failure.
- **First release:** if no release tag exists, use the version in `package.json`,
  so a seeded `0.1.0` is releasable. With `None` metadata, use git-cliff's candidate.
- **Monotonic:** otherwise, the candidate must be greater than the highest existing
  release tag, and at least the `package.json` version. If it isn't, fail with
  both versions. This catches a version edited by hand or a misconfigured `cliff.toml`.
- Tags are `vMAJOR.MINOR.PATCH`. Historical unprefixed tags count as existing versions.

### 8.3 Ship

1. Take `/src` from the prepared toolchain container that Cattle Drive itself made,
   never from a container the consumer derived from it.
   Builds and other check output can't reach the commit.
2. In the Git container, stage only the declared files, then commit
   `chore(release): v<version>` as the configured author and committer.
3. Create an **annotated** tag `v<version>` whose message is the release notes
   from section 8.1 step 9. Publishing later then needs only Git (section 8.5).
   Create it with `--cleanup=verbatim`. Git's default cleanup drops lines that
   start with `#`, which would remove the notes' Markdown headings.
4. If `dryRun` is set, return `git show --stat HEAD` and the tag message, and stop.
5. Push with
   `git -c push.followTags=false push --atomic origin HEAD:refs/heads/<branch> refs/tags/v<version>`.
   The token reaches Git only through a credential helper reading a secret variable.
   It never appears in arguments, URLs, configuration or logs.
6. If the push fails, classify it (section 8.6) before deciding anything else.
7. Publish (section 8.5) with the consumer's assets.

### 8.4 Package metadata

Cattle Drive edits the JSON itself, preserving key order, and then lets `format`
normalize the whitespace. It doesn't call a package manager. So the toolchain
needs no particular npm or Bun version, and lockfile resolution can't change.

| Metadata | Files written                       | Fields                                                         |
| -------- | ----------------------------------- | -------------------------------------------------------------- |
| `npm`    | `package.json`, `package-lock.json` | `version`; the lockfile's `version` and `packages[""].version` |
| `bun`    | `package.json`                      | `version`. `bun.lock` bytes are unchanged.                     |
| `none`   | none                                | none                                                           |

### 8.5 Publish

Publishing runs in Cattle Drive's HTTP container, from the tag alone:

1. Read the annotated tag's message from the remote (`git fetch` the tag, then `git tag -l --format`).
   A lightweight tag has no message: use `notes`, and fail with guidance if it's empty.
2. `GET {apiUrl}/repos/{slug}/releases/tags/{tag}`. If the release doesn't exist,
   create it with `tag_name`, `name` and `body` set to the tag message.
3. For each asset, upload it if no asset with that name exists yet.
   If one does, leave it in place and report it. Never delete or replace assets.
4. Return the release URL.

Publishing is safe to repeat, and it's the recovery path:
`CattleDrive.publish(tag, assets)` completes a release whose creation or upload failed.
The consumer rebuilds the assets with `checkout(tag, …)`.

### 8.6 Failure and recovery

| Failure                                                           | State                                     | Result                                                                | Recovery                                               |
| ----------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| Any step of prepare, or the consumer's checks or build            | Nothing outside containers                | The job fails                                                         | Fix it and push again                                  |
| Push rejected; remote branch ≠ `Drive.commit`; tag absent         | Branch moved during preparation           | Success: "Not released: main moved to …"                              | None. The run queued for the newer push releases both. |
| Push failed; remote branch = release commit and tag = release tag | Pushed; the error came after success      | Continue to publish                                                   | None                                                   |
| Push failed; neither ref changed and the branch hasn't moved      | Unknown cause (token or protection)       | The job fails, with the observed refs                                 | Fix it, then rerun the workflow                        |
| Push failed; refs disagree (one updated)                          | Shouldn't happen with an atomic push      | The job fails, with both refs                                         | A person resolves it; never move a tag                 |
| Publish failed after the push                                     | Tag pushed; release missing or incomplete | The job fails: "v… was pushed, but publishing failed", with the cause | The consumer's `publish --tag=v…`                      |

Errors keep the original error as `cause`.
Each result names the stage, the commit and the tag.

## 9. Consumer requirements

`cliff.toml` must:

1. Parse Conventional Commits: `conventional_commits = true`.
2. Skip release commits: `{ message = "^chore\\(release\\)", skip = true }`.
   Then a release commit never counts toward the next version.

`cliff.toml` should render `BREAKING CHANGE:` footers, as the template already
shared by both consumers does. Drop Calf's `changelog` capability seeds all three.

The toolchain must:

- run the `install` command, and give `gitCliff` a git-cliff for its own platform.
  Installing `git-cliff` from npm does that.
- run `format`, if one is given.

The toolchain doesn't need Git, curl or credentials.

## 10. Consumer integration

### 10.1 The `ci` module

From `.dagger/modules/ci`:

```sh
dagger module client add typescript github.com/ibuchanan/ranch-rig-cattle-drive@v0.1.0
```

Then the consumer's `release` shrinks to repository facts:

```ts
import { cattleDrive } from "@dagger.io/cattle-drive";

@func({ cache: "never" })
async release(githubToken: Secret, dryRun = false): Promise<string> {
  const drive = cattleDrive(this.repository, githubToken).prepare(
    this.base(), NPM_CI, {
      format: ["npm", "run", "format"],
      gitCliff: "node_modules/.bin/git-cliff",
    },
  );
  if (!(await drive.releasable())) return drive.reason();
  const prepared = drive.container();
  await this.verify(prepared);
  const asset = await this.packTarball(prepared.withExec(["npm", "run", "build"]));
  return drive.ship({ assets: [asset], dryRun });
}
```

`publish` (recovery) becomes `checkout`, pack, then
`cattleDrive(…).publish(tag, { assets: [asset], notes: "" })`.
The consumer deletes `remote`, `checkout`, `git`, `publishRelease`,
`CREDENTIAL_HELPER` and `PUBLISH_RELEASE`.

The generated client (TypeScript SDK v1.10.0) puts every parameter with a
default into one optional options object per call. You can leave the object
out, but once you pass it, every option whose default is a scalar is a required
field. Options whose default is an array, such as `format` and `assets`, stay
optional. So a consumer that sets `metadata` on `cattleDrive(…)` passes
`branch`, the author and both API URLs too, and a consumer that sets `format` on
`prepare` passes `gitCliff`.

### 10.2 Secrets

Consumers keep their own `secretspec.toml`, declaring `GITHUB_TOKEN`.
`dagger check` needs no secret.

### 10.3 Workflow

Phase 1: consumers keep their copy of `delivery.yml`. The current copies are
identical, and the `run:` line doesn't change.

Phase 2: Cattle Drive publishes a reusable workflow, and consumers replace theirs with:

```yaml
jobs:
  delivery:
    uses: ibuchanan/ranch-rig-cattle-drive/.github/workflows/delivery.yml@v0.2.0
    permissions:
      contents: write
```

It keeps the current loop guard: skip head commits starting `chore(release):`,
queue runs with concurrency instead of cancelling them, and run release only on
the branch after `check` passes.
Check how permissions narrow per job in a called workflow before adopting it.

## 11. Repository layout and its own delivery

Follow Drop Calf's layout. The module is at the repository root:
`dagger.toml` with scope `"."` and `is-module = true`, plus `dagger-module.toml`,
`entrypoint/`, `clients/` and `src/`. Development tooling is Bun, including
`bun fmt` and `bun lint`, and Lefthook.

Cattle Drive releases itself with its own `CattleDrive` class. Its `ci` module,
in `.dagger/modules/ci`, calls Cattle Drive through the generated client and
exposes `release` and `publish` the same way a consumer does. Its workflow is
the reusable workflow called locally. Every Cattle Drive release is a test of
Cattle Drive.

Its pinned images (Git, and an HTTP client) are referenced by digest, with the
tag in a comment. They're its only runtime dependencies.

### Testing

- **Unit tests (`bun test`):** version rules, metadata edits (key order kept,
  `bun.lock` untouched, both npm lockfile fields), push-failure
  classification, idempotent asset reconciliation, and redacting the token from errors.
- **End-to-end Dagger checks:** a disposable bare repository served over
  smart HTTP from a service container, and a fake GitHub API service that records
  requests and can be told to fail. Scenarios:
  - first release
  - patch, minor, and breaking on 0.x
  - nothing to release
  - main moved during preparation
  - a transport error after a successful push
  - publish failing after the push, then recovered with `publish`
  - an existing asset with the same name
  - unprefixed historical tags
  - each `PackageMetadata` value

  The checks live in an `e2e` module in `.dagger/modules/e2e`. They pass
  Cattle Drive each service's IP address, not its hostname. A service hostname
  resolves only inside the module that starts it, and Cattle Drive's containers
  run in a different module. Because `prepare` is cached for the session, a
  scenario that has to read the remote again in the same run changes an
  argument, such as `format`.
- **No test touches GitHub.** Real releases are Cattle Drive's own.

## 12. Migration

1. **`forge-ahead-errors`:** it has a build step and npm, and is already releasing,
   so it's the baseline. Replace its release code with the client.
   Then compare one dry run before and after: the same files staged and the same
   commit message. The release notes now come from the tag message.
2. **`tool-forge-prelint-ast-grep`:** no build step, and extra tools in the toolchain.
   It proves that Cattle Drive doesn't care what the toolchain contains.
3. **Drop Calf:** amend specification 07 (decision 1). Add a `delivery` capability
   for `library`, `tool` and `agent-skill` that generates the `ci` module,
   `delivery.yml` and `secretspec.toml`.
   That module would use `PackageMetadata.Bun` for Bun repositories and `None` for skills repositories.
4. **Tags:** both consumers' existing tags are lightweight; they stay as they are,
   and new tags are annotated. Recovering an old lightweight tag needs `notes`:
   the consumer renders them with `git-cliff --current` from `checkout(tag, …)`.

## 13. Acceptance criteria

1. Both consumers release through Cattle Drive v0.1.0 with no Git or GitHub code
   left in their `ci` modules. `diff` of their `src/index.ts` shows only repository facts.
2. A Bun repository releases with `bun.lock` byte-for-byte unchanged.
3. Every scenario in section 11's end-to-end list passes in `dagger check`.
4. The token never appears in Dagger traces, command arguments, Git configuration or
   error messages. A test searches the trace for a canary token value.
5. A dry run pushes nothing, and returns the commit stat and the tag message.
6. Repeating `publish` for a complete release changes nothing, and reports the existing URL.
7. Releasing Cattle Drive itself produces its tag and GitHub Release from its own workflow.

## 14. Open decisions

1. **Specification 07 amendment.** Replace section 4's devDependency tool
   with Cattle Drive, and keep section 3's local script only for repositories without CI?
   Recommended: yes.
2. **Bot identity.** `GITHUB_TOKEN` can't push to a protected `main`.
   If branch protection or rulesets arrive, move to a GitHub App token.
   The `Secret` parameter doesn't change, but the workflow does.
3. **Reusable workflow timing.** Phase 2 in section 10.3, or straight away?
   Recommended: after both consumers are on v0.1.0.
4. **Tag message as the source of release notes.** It makes recovery independent
   of the toolchain, but GitHub shows the tag's message too.
   Confirm that the duplication is acceptable.
