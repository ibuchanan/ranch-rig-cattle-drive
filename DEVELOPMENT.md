# Development

Cattle Drive is a TypeScript Dagger module at the repository root. See the
[specification](specs/00-cattle-drive-overview.md) for what it does and why.

Install dependencies with `bun install`. During iteration, run the unit tests;
before handing off, run every local check:

```sh
bun run test
bun run check
```

The end-to-end checks need the Dagger CLI and a container engine:

```sh
dagger check
```

`dagger check` runs every scenario in specification section 11 against a
disposable Git server and a fake GitHub API (`e2e`), this repository's own lint
and unit tests (`ci`), and a check that the generated files are current.
Nothing touches GitHub.

## Generated files

`entrypoint/` and `clients/`, in the root and in each module under
`.dagger/modules/`, are generated from `src/`. Regenerate them after changing a
public function's signature or its documentation, and commit what changes:

```sh
dagger generate -y
```

`package.json` pins each module's runtime under `"dagger"`. The SDK bakes the
runtime and image into `entrypoint/main.dang` when it generates, so regenerate
after changing either.

## Repository layout

- `src/index.ts`: the `CattleDrive` and `Drive` objects (specification section 7).
- `src/remote.ts`: Cattle Drive's own Git and curl containers. The token reaches
  them only as a secret variable.
- `src/publish.ts`: creating or completing a GitHub Release.
- `src/version.ts`, `src/metadata.ts`, `src/refs.ts`, `src/release.ts`: the
  decisions, as pure functions with unit tests in `tests/`.
- `.dagger/modules/e2e/`: the end-to-end checks, through the generated client.
- `.dagger/modules/ci/`: this repository's checks and its release, written as a
  consumer's `ci` module would be.
- `.github/workflows/delivery.yml`: the reusable delivery workflow consumers
  call; `main.yml` calls it for Cattle Drive itself.
- `docs/`: Diataxis guides, reference, explanations, and tutorials.
- `specs/`: specifications; excluded from `bun fmt`.

## Releasing

Every push to `main` that passes `dagger check` is released by CI, through
Cattle Drive itself. To rehearse a release without pushing anything:

```sh
dagger api call ci release --github-token=env://GITHUB_TOKEN --dry-run
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution process.
