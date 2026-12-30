# Cattle Drive

[![Atlassian license][license-badge]](LICENSE)
[![GitHub release][release-badge]][releases]
[![Build status][build-badge]][build]
[![PRs Welcome][prs-badge]](CONTRIBUTING.md)

Cattle Drive is a [Dagger](https://dagger.io/) module that releases a
repository from continuous delivery. Push to `main`, and every change that
passes your checks ships as a versioned GitHub Release. Nobody runs a release
script, picks a version number or writes the changelog by hand.

Release code is the same in every repository, and it's easy to get subtly
wrong. Cattle Drive does it once, and your repository's `ci` module keeps only
what's specific to it: its toolchain, its checks and its build.

On each run, Cattle Drive:

- works out the next version from
  [Conventional Commits](https://www.conventionalcommits.org/) with your
  [git-cliff](https://git-cliff.org/) configuration
- updates `CHANGELOG.md` and the package version, for npm, Bun or no package
  manifest at all
- hands you the prepared tree to check and build, so you verify exactly what
  ships
- commits, creates an annotated tag carrying the release notes, and pushes
  both atomically
- publishes the GitHub Release, with your build artifacts attached

Every failure leaves a state you can explain and finish. Cattle Drive never
moves a tag or rewrites history. If `main` moves during a release, it pushes
nothing and the next run releases both.

Cattle Drive is a ranch rig. [Drop Calf](https://github.com/ibuchanan/ranch-rig-drop-calf)
starts and maintains a repository, and Cattle Drive drives each verified
version to market.

## Usage

In your repository's Dagger `ci` module, a complete `release` function looks
like this:

```ts
import { cattleDrive } from "@dagger.io/cattle-drive";

@func({ cache: "never" })
async release(githubToken: Secret, dryRun = false): Promise<string> {
  const drive = cattleDrive(this.repository, githubToken).prepare(
    toolchain(),
    ["npm", "ci"],
  );
  if (!(await drive.releasable())) return drive.reason();
  await drive.container().withExec(["npm", "test"]).sync();
  return drive.ship({ assets: [], dryRun });
}
```

The reusable workflow runs it after every push to `main` that passes
`dagger check`:

```yaml
jobs:
  delivery:
    uses: ibuchanan/ranch-rig-cattle-drive/.github/workflows/delivery.yml@v0.1.1
    permissions:
      contents: write
```

Rehearse locally without pushing anything:

```sh
secretspec run --reason "Rehearse the next release" -- dagger call ci release --github-token=env://GITHUB_TOKEN --dry-run
```

## Installation

From your `ci` module's directory, add Cattle Drive as a client, pinned to a
release:

```sh
dagger module client add github.com/ibuchanan/ranch-rig-cattle-drive@v0.1.1
```

Your `cliff.toml` needs two settings:

```toml
[git]
conventional_commits = true
commit_parsers = [
  { message = "^chore\\(release\\)", skip = true },
  # …your other parsers
]
```

Your toolchain needs to install your dependencies and provide git-cliff, such
as the `git-cliff` npm package. It doesn't need Git, curl or credentials:
Cattle Drive runs those in its own pinned containers.

New to Cattle Drive? The tutorial
[Release your first package](docs/tutorials/release-your-first-package.md)
walks through all of this, from an empty directory to two releases.

## Documentation

The [documentation](docs/README.md) follows [Diátaxis](https://diataxis.fr/):

- **Tutorial:**
  [Release your first package](docs/tutorials/release-your-first-package.md)
- **How-to guides:** [rehearse a release](docs/how-to/rehearse-a-release.md),
  [release a Bun repository](docs/how-to/release-a-bun-repository.md),
  [attach build artifacts](docs/how-to/attach-build-artifacts.md), and
  [recover from a failed release](docs/how-to/recover-from-a-failed-release.md)
- **Reference:** the [module API](docs/reference/module-api.md),
  [release behavior](docs/reference/release-behavior.md), and the
  [delivery workflow](docs/reference/delivery-workflow.md)
- **Explanation:** [how a release works](docs/explanation/how-a-release-works.md)
  and [why Cattle Drive is built this way](docs/explanation/design-decisions.md)

The design is specified in
[specs/00-cattle-drive-overview.md](specs/00-cattle-drive-overview.md), and
what Forge apps need in
[specs/01-forge-app-delivery.md](specs/01-forge-app-delivery.md).

## Tests

The unit tests cover the version rules, metadata edits, push-failure
classification, asset reconciliation and token redaction:

```sh
bun install
bun run test
```

The end-to-end checks run whole releases of disposable repositories against a
Git server and a fake GitHub API, all in containers. They never touch GitHub:

```sh
dagger check
```

Cattle Drive releases itself with its own module, so every Cattle Drive
release is a test of Cattle Drive. See [DEVELOPMENT.md](DEVELOPMENT.md) for the
development loop.

## Contributions

Contributions to Cattle Drive are welcome! Please see
[CONTRIBUTING.md](CONTRIBUTING.md) for details.

## License

Copyright (c) 2026 Atlassian US., Inc.
Apache 2.0 licensed, see [LICENSE](LICENSE) file.

[![With ❤️ from Atlassian](https://raw.githubusercontent.com/atlassian-internal/oss-assets/master/banner-cheers.png)](https://www.atlassian.com)

[license-badge]: https://img.shields.io/badge/license-Apache%202.0-blue.svg?style=flat-square
[release-badge]: https://img.shields.io/github/v/release/ibuchanan/ranch-rig-cattle-drive?style=flat-square
[releases]: https://github.com/ibuchanan/ranch-rig-cattle-drive/releases
[build-badge]: https://img.shields.io/github/actions/workflow/status/ibuchanan/ranch-rig-cattle-drive/main.yml?branch=main&style=flat-square
[build]: https://github.com/ibuchanan/ranch-rig-cattle-drive/actions/workflows/main.yml
[prs-badge]: https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square
