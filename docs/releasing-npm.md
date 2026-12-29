# Releasing the npm packages

A tag `sdk@<version>` or `agent@<version>` on `main` starts the [release workflow](../.github/workflows/release-npm.yml). It builds and tests the package, waits for the maintainer's approval, publishes it to npm and creates a GitHub release.

| Tag | Package | Folder |
|-----|---------|--------|
| `sdk@<version>` | `@kobaru/paperwall-sdk` | `packages/sdk` |
| `agent@<version>` | `@kobaru/paperwall` | `packages/agent` |

---

## Release a version

1. In a pull request, set the new version in the package's `package.json`, then run `npm install --package-lock-only`.
2. Merge it, then tag the merge commit. Release tags are signed, so they need a message:

   ```bash
   git fetch origin
   git tag -m "SDK 0.3.0" sdk@0.3.0 origin/main
   git push origin sdk@0.3.0
   ```

3. When the **Build** job passes, approve the `npm` deployment in the workflow run.

**A new SDK version reaches live sites by itself.** The guides tell publishers to load the SDK from jsDelivr without a version, so it must keep working with the script tags they already have. jsDelivr can serve the old file for some days. To refresh it, open:

```text
https://purge.jsdelivr.net/npm/@kobaru/paperwall-sdk/dist/index.iife.js
https://purge.jsdelivr.net/npm/@kobaru/paperwall-sdk@latest/dist/index.iife.js
```

---

## One-time setup

### GitHub environment

Create the environment `npm` with a required reviewer and a deployment rule that allows only the tags `sdk@*` and `agent@*`. GitHub creates a missing environment on first use, with no protection, so do this first.

### npm

npm accepts the package because it trusts this workflow, so there is no token to store. For each package, open its page on npmjs.com, then **Settings > Trusted publishing > GitHub Actions**, and fill in:

| Field | Value |
|-------|-------|
| Organization or user | `kobaru-io` |
| Repository | `paperwall` |
| Workflow filename | `release-npm.yml` |
| Environment name | `npm` |
| Allowed actions | `npm publish` |

npm deletes this setup when no version is published within two days, so do it right before a release. It also does not check the values: a mistake only shows when the publish job fails.

After the first release works, go to **Settings > Publishing access** and choose **Require two-factor authentication and disallow tokens**.
