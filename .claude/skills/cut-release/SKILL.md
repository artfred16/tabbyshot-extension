---
name: cut-release
description: Cut a new Tabbyshot release — bump the version, package the zip, tag, and publish a GitHub release with the zip attached. Use when the user wants to release or publish a new version to GitHub. Involves git push + gh release (outward-facing) — confirm before the push/publish steps.
---

# Cut a Tabbyshot release

Orchestrates a versioned release. The actual push and `gh release` are **outward-facing** —
confirm with the user before running steps 4–5.

## Steps

1. **Bump the version** in `manifest.json` (`"version"`). Use semver
   (patch = fixes, minor = features, major = breaking). This must match the zip filename.

2. **Package** the zip (see the `package-extension` skill):
   ```bash
   ./build.sh        # -> dist/tabbyshot-v<version>.zip
   ```
   Sanity-check the `unzip -l` output (manifest at root, no dev files, ~15 files).

3. **Commit** the version bump (and any shipped changes):
   ```bash
   git add manifest.json
   git commit -m "Release v<version>"
   ```

4. **Tag and push** (confirm first):
   ```bash
   git tag v<version>
   git push origin main
   git push origin v<version>
   ```
   `.gitattributes` `export-ignore` keeps the new tag's auto-generated "Source code"
   archives free of dev/build tooling.

5. **Publish the GitHub release** (confirm first):
   ```bash
   gh release create v<version> dist/tabbyshot-v<version>.zip \
     --title "Tabbyshot v<version>" \
     --notes "…release notes…"
   ```

## Notes

- `gh` is authenticated as `artfred16`. Verify with `gh auth status` if a command fails.
- The same zip attached to the GitHub release is the artifact uploaded to the Chrome Web
  Store — they don't need to differ.
- End commit messages with the required `Co-Authored-By` trailer.
- Don't release with a `version` that's already tagged; check `git tag` / `gh release list`
  first.
