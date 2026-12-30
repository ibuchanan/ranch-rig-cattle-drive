# Attach build artifacts to a release

Build from the prepared tree, then pass the files to `ship`. Cattle Drive
uploads each one to the GitHub Release under its file name. This guide uses an
npm tarball, but any `File` works.

## Build from the prepared tree

`drive.container()` is your toolchain with the prepared release at `/src`, as
your working directory. Its `package.json` already has the new version. Build
and pack there:

```ts
async function packTarball(prepared: Container): Promise<File> {
  const packed = prepared
    .withExec(["npm", "run", "build"])
    .withExec(["npm", "pack", "--pack-destination", "/dist"]);
  const [name] = await packed.directory("/dist").entries();
  return packed.file(`/dist/${name}`);
}
```

## Pass the files to `ship`

```ts
@func({ cache: "never" })
async release(githubToken: Secret, dryRun = false): Promise<string> {
  const drive = cattleDrive(this.repository, githubToken).prepare(
    toolchain(),
    INSTALL,
  );
  if (!(await drive.releasable())) return drive.reason();
  const prepared = drive.container();
  await prepared.withExec(["npm", "test"]).sync();
  const tarball = await packTarball(prepared);
  return drive.ship({ assets: [tarball], dryRun });
}
```

Build output, such as `dist/`, never reaches the release commit. Cattle Drive
commits from its own copy of the prepared tree, not from any container you
derived from it.

Each asset needs a unique file name. Cattle Drive refuses two assets with the
same name.

## Rebuild the artifacts for recovery

If publishing fails after the push, you'll need the same artifacts again,
built from the tag. Use `checkout` for that:

```ts
@func({ cache: "never" })
async publish(githubToken: Secret, tag: string, notes = ""): Promise<string> {
  const cattle = cattleDrive(this.repository, githubToken);
  const tarball = await packTarball(cattle.checkout(tag, toolchain(), INSTALL));
  return cattle.publish(tag, { assets: [tarball], notes });
}
```

`checkout` returns the toolchain with the repository at `tag` in `/src`, after
running your install command. Uploading is safe to repeat: assets that already
exist on the release are kept and reported, never replaced. See
[Recover from a failed release](recover-from-a-failed-release.md).
