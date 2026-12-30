# Release your first package

In this tutorial, you'll build a tiny npm package called `herd` and have
Cattle Drive release it from GitHub Actions. By the end, `herd` will have two
releases on GitHub, v0.1.0 and v0.1.1, each with a changelog entry, an
annotated tag and release notes. You won't write any Git or GitHub API code.

It takes about 30 minutes.

## Before you start

You need:

- a GitHub account, and the [GitHub CLI](https://cli.github.com/) signed in
  with `gh auth login`
- Node.js 24 and npm
- the [Dagger CLI](https://docs.dagger.io/) v1.0.0, with a container runtime
  running
- [SecretSpec](https://secretspec.dev/), with a default provider set up by
  `secretspec config global init`

## 1. Create the package

Make a directory for the package, and start a Git repository in it:

```sh
mkdir herd && cd herd
git init -b main
```

Create `package.json`:

```json
{
  "name": "herd",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "test": "node --test"
  }
}
```

Create `index.js`:

```js
export function count(herd) {
  return herd.length;
}
```

Create `test/herd.test.js`:

```js
import assert from "node:assert/strict";
import { test } from "node:test";

import { count } from "../index.js";

test("counts the herd", () => {
  assert.equal(count(["Bessie", "Daisy"]), 2);
});
```

Install git-cliff, which works out versions and writes the changelog, and
ignore `node_modules`:

```sh
npm install --save-dev git-cliff@2.14.2
echo node_modules/ > .gitignore
npm test
```

The test passes.

## 2. Configure the changelog

Create `cliff.toml`:

```toml
[changelog]
header = """
# Changelog
"""
body = """
{% if version %}## [{{ version | trim_start_matches(pat="v") }}]{% else %}## [unreleased]{% endif %}
{% for group, commits in commits | group_by(attribute="group") %}
### {{ group | upper_first }}
{% for commit in commits %}
- {% if commit.breaking %}[**breaking**] {% endif %}{{ commit.message | upper_first }}\
{% endfor %}
{% endfor %}
"""
trim = true

[git]
conventional_commits = true
filter_unconventional = true
commit_parsers = [
  { message = "^chore\\(release\\)", skip = true },
  { message = "^feat", group = "Features" },
  { message = "^fix", group = "Bug Fixes" },
  { message = ".*", group = "Other" },
]

[bump]
breaking_always_bump_major = false
```

Commit everything so far:

```sh
git add .
git commit -m "feat: Count the herd"
```

## 3. Add a `ci` module

Set up Dagger in the repository, and create a TypeScript module named `ci`:

```sh
dagger init
dagger module install github.com/dagger/typescript-sdk
dagger module init typescript --path .dagger/modules/ci --name ci --install -y
```

Add Cattle Drive to the `ci` module, as a client pinned to v0.1.1:

```sh
(cd .dagger/modules/ci && dagger module client add github.com/ibuchanan/ranch-rig-cattle-drive@v0.1.1 -y)
```

Replace `.dagger/modules/ci/src/index.ts` with the code below. Change `OWNER` to
your GitHub username.

```ts
import { cattleDrive } from "@dagger.io/cattle-drive";
import {
  type Container,
  dag,
  type Directory,
  type Secret,
  type Workspace,
} from "@dagger.io/core";
import { check, func, object } from "@dagger.io/module";

const NODE = "node:24-bookworm-slim";
const INSTALL = ["npm", "ci", "--no-audit", "--no-fund"];

@object()
export class Ci {
  repository: string;
  source: Directory;

  constructor(ws: Workspace, repository = "https://github.com/OWNER/herd.git") {
    this.repository = repository;
    this.source = ws.directory("/", { gitignore: true, exclude: [".git"] });
  }

  /** The unit tests. */
  @func()
  @check()
  async test(): Promise<void> {
    await toolchain()
      .withDirectory("/src", this.source)
      .withWorkdir("/src")
      .withExec(INSTALL)
      .withExec(["npm", "test"])
      .sync();
  }

  /** Release everything on main that isn't released yet. */
  @func({ cache: "never" })
  async release(githubToken: Secret, dryRun = false): Promise<string> {
    const drive = cattleDrive(this.repository, githubToken).prepare(
      toolchain(),
      INSTALL,
    );
    if (!(await drive.releasable())) return drive.reason();
    await drive.container().withExec(["npm", "test"]).sync();
    return drive.ship({ assets: [], dryRun });
  }
}

function toolchain(): Container {
  return dag.container().from(NODE);
}
```

Run the check:

```sh
dagger check
```

You'll see `Ci.test` pass.

Commit the module:

```sh
git add .
git commit -m "ci: Add the ci module"
```

## 4. Put the repository on GitHub

Create the repository and push `main`:

```sh
gh repo create herd --public --source . --push
```

Nothing is released yet, because there's no workflow.

## 5. Rehearse the release

Cattle Drive needs a GitHub token. Create `secretspec.toml`:

```toml
[project]
name = "herd"
revision = "1.0"

[profiles.default]
GITHUB_TOKEN = { description = "Token that can push to main and tags and create releases", required = true }
```

Store a token. Your GitHub CLI token is enough for a rehearsal:

```sh
gh auth token | secretspec set GITHUB_TOKEN
```

Now rehearse:

```sh
secretspec run --reason "Rehearse the herd release" -- dagger call ci release --github-token=env://GITHUB_TOKEN --dry-run
```

The output starts like this:

```text
Dry run: nothing was pushed.

commit 4c1d…
Author: github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>

    chore(release): v0.1.0

 CHANGELOG.md | … ++++++
```

It ends with the release notes for `v0.1.0`, which list "Count the herd" under
Features. Cattle Drive cloned `main` from GitHub, not your working directory,
and released the version in `package.json`. Nothing was pushed: check that
`git ls-remote --tags origin` prints nothing.

Commit `secretspec.toml`. It names the secret, not its value:

```sh
git add secretspec.toml
git commit -m "chore: Declare the release token"
```

## 6. Release from GitHub Actions

Create `.github/workflows/main.yml`:

```yaml
name: Main

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  delivery:
    uses: ibuchanan/ranch-rig-cattle-drive/.github/workflows/delivery.yml@v0.1.1
    permissions:
      contents: write
```

Commit it and push:

```sh
git add .github
git commit -m "ci: Release on every push to main"
git push
```

Watch the run:

```sh
gh run watch
```

The `check` job runs `dagger check`. Then the `release` job runs your `release`
function with the token that GitHub Actions provides. When it finishes, look at
the release:

```sh
gh release view v0.1.0
```

The release notes list "Count the herd". Bring the release commit into your
copy:

```sh
git pull
cat CHANGELOG.md
```

`CHANGELOG.md` now has a `## [0.1.0]` section.

## 7. Release a fix

Unnamed cattle shouldn't count. Change `index.js`:

```js
export function count(herd) {
  return herd.filter(Boolean).length;
}
```

Add a test to `test/herd.test.js`:

```js
test("ignores unnamed cattle", () => {
  assert.equal(count(["Bessie", ""]), 1);
});
```

Commit it as a fix, and push:

```sh
npm test
git commit -am "fix: Ignore unnamed cattle"
git push
gh run watch
```

A `fix:` commit bumps the patch version:

```sh
gh release view v0.1.1
git pull
```

`package.json` now says `0.1.1`, and `CHANGELOG.md` has a `## [0.1.1]` section
with "Ignore unnamed cattle" under Bug Fixes.

## What you've done

You've released a package twice without writing any release code. Your `ci`
module only says how to install and test `herd`. Cattle Drive did the rest:

- it chose the version from your commit messages
- it wrote the changelog and the package version
- it committed, tagged and pushed atomically
- it published the GitHub Release

Every push to `main` now releases whatever is new on it, or reports that there's
nothing to release.

Next steps:

- [Attach build artifacts to a release](../how-to/attach-build-artifacts.md),
  such as an npm tarball.
- [Recover from a failed release](../how-to/recover-from-a-failed-release.md).
- Read [How a release works](../explanation/how-a-release-works.md).
