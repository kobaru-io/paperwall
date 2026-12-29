# Releasing the browser extension

A tag `extension@<version>` on `main` starts the [release workflow](../.github/workflows/release-extension.yml). It builds and checks the extension, waits for the maintainer's approval, submits the version to the Chrome Web Store and Firefox Add-ons, and creates a GitHub release with the packages.

The workflow does not submit to Microsoft Edge Add-ons. Edge users can install from the Chrome Web Store.

---

## Release a version

1. In a pull request, set the new version in `packages/extension/manifest.json` and `packages/extension/package.json`, then run `npm install --package-lock-only`. The version must be higher than the one in each store. A unit test fails when the two files differ.
2. If the release changes what the extension does, update [the store listing](store-listing.md) in that pull request and paste the new text in both stores. In Chrome, save it as a draft: the workflow submits it with the package.
3. Merge the pull request, then tag the merge commit:

   ```bash
   git fetch origin
   git tag extension@0.6.0 origin/main
   git push origin extension@0.6.0
   ```

4. When the **Build** job passes, approve the `extension-stores` deployment in the workflow run. One approval covers both stores.
5. Follow the reviews in the [Chrome developer dashboard](https://chrome.google.com/webstore/devconsole) and the [Firefox developer hub](https://addons.mozilla.org/developers/). Each store publishes the version on its own when its review passes.

To replace a version that still waits for approval, reject its deployment first: the next tag queues behind it.

To try a build before a release, download the `extension` artifact from a CI run of `main` or of a pull request you reviewed, unzip `paperwall-chrome.zip` and load the folder in `chrome://extensions`. Use a separate browser profile and a test wallet.

### When a store job fails

Use **Re-run failed jobs** in the workflow run, so the store that worked is not submitted again.

| Failure | What to do |
|---------|------------|
| Chrome: another version is waiting | Wait for that review or cancel it in the dashboard, then re-run |
| Chrome: HTTP 400 on publish | Read the response in the log. The dashboard often needs an answer first, such as the reason for a new permission |
| Firefox: the version was created but the job failed after that | A re-run fails because the version exists. Upload `paperwall-source.zip` to that version in the developer hub, then create the GitHub release by hand (below) |

```bash
gh run download <run-id> --name extension --dir release
gh release create extension@0.6.0 release/paperwall-chrome.zip release/paperwall-source.zip \
  --verify-tag --title "Extension 0.6.0" --generate-notes \
  --notes-start-tag extension@0.5.0
```

---

## One-time setup

Each store job is skipped until its variable exists, so the stores can be set up one at a time.

### GitHub environment

Create the environment `extension-stores` with a required reviewer and a deployment rule that allows only `extension@*` tags. Do this before setting any variable below: GitHub creates a missing environment on first use, with no protection.

### Chrome Web Store

The workflow signs in to Google with Workload Identity Federation, so there is no key to store or rotate. The Google Cloud project needs no billing or other resources.

```bash
PROJECT_ID=<your-project>
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
REPO_ID=1157466737   # gh api repos/kobaru-io/paperwall --jq .id

gcloud config set project "$PROJECT_ID"
gcloud services enable chromewebstore.googleapis.com iamcredentials.googleapis.com sts.googleapis.com

gcloud iam service-accounts create chrome-web-store

gcloud iam workload-identity-pools create paperwall-release --location=global

gcloud iam workload-identity-pools providers create-oidc github \
  --location=global \
  --workload-identity-pool=paperwall-release \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="assertion.repository_id == '$REPO_ID' && assertion.environment == 'extension-stores' && assertion.ref.startsWith('refs/tags/extension@')"

gcloud iam service-accounts add-iam-policy-binding \
  "chrome-web-store@$PROJECT_ID.iam.gserviceaccount.com" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/paperwall-release/attribute.repository_id/$REPO_ID"
```

The attribute condition is what keeps other workflows out: only a job of this repository that passed the `extension-stores` approval, on an `extension@*` tag, gets a token. The `release tags` ruleset lets only administrators create those tags.

Then, in the Chrome developer dashboard, open **Account**, add the service account email and copy the publisher ID. A publisher accepts one service account.

Set the repository variables, with `CWS_PUBLISHER_ID` last because it turns the job on:

```bash
gh variable set CWS_WORKLOAD_IDENTITY_PROVIDER --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/paperwall-release/providers/github"
gh variable set CWS_SERVICE_ACCOUNT --body "chrome-web-store@$PROJECT_ID.iam.gserviceaccount.com"
gh variable set CWS_PUBLISHER_ID --body "<publisher-id>"
```

### Firefox Add-ons

Create API credentials at <https://addons.mozilla.org/developers/addon/api/key/> with the account that owns the add-on. They act for the whole account, so the secret stays in the environment:

```bash
gh secret set AMO_API_SECRET --env extension-stores   # "JWT secret"; prompts for the value
gh variable set AMO_API_KEY --body "<JWT issuer>"     # turns the job on
```
