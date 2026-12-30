# Cattle Drive documentation

Cattle Drive is a Dagger module that releases a repository from continuous
delivery. It works out the next version from Conventional Commits, updates
`CHANGELOG.md` and the package version, then commits, tags and pushes to `main`
in one atomic push. Last, it publishes a GitHub Release with your build
artifacts attached. Your repository's `ci` module keeps everything only it
knows: its toolchain, its checks and its build.

The documentation follows [Diátaxis](https://diataxis.fr/).

## Tutorial

Start here if you've never used Cattle Drive.

- [Release your first package](tutorials/release-your-first-package.md):
  create a small npm package, wire it to Cattle Drive, rehearse a release, then
  ship v0.1.0 and v0.1.1 from GitHub Actions.

## How-to guides

Directions for a specific goal, once your repository already releases.

- [Rehearse a release](how-to/rehearse-a-release.md)
- [Release a Bun repository](how-to/release-a-bun-repository.md)
- [Attach build artifacts to a release](how-to/attach-build-artifacts.md)
- [Recover from a failed release](how-to/recover-from-a-failed-release.md)

## Reference

Exact descriptions of the machinery.

- [Module API](reference/module-api.md): `CattleDrive`, `Drive`,
  `PackageMetadata`, and the generated client's options.
- [Release behavior](reference/release-behavior.md): the procedure, version
  rules, files written, results and errors, and what your repository must
  provide.
- [Delivery workflow](reference/delivery-workflow.md): the reusable GitHub
  Actions workflow.

## Explanation

Background, design and trade-offs.

- [How a release works](explanation/how-a-release-works.md)
- [Why Cattle Drive is built this way](explanation/design-decisions.md)

For working on Cattle Drive itself, see [DEVELOPMENT.md](../DEVELOPMENT.md).
The design is specified in
[specs/00-cattle-drive-overview.md](../specs/00-cattle-drive-overview.md), and
what Forge apps need in
[specs/01-forge-app-delivery.md](../specs/01-forge-app-delivery.md).
