# Playwright: deploy and check the crack-detection app

Everything in this folder runs through `npm run ...`:

- **Deploy:** starts the GitHub deploy workflow for the cluster you created (GKE, EKS, AKS or DigitalOcean). It follows the run, then checks the live app.
- **Check:** runs the app checks against an app that's already deployed.

The cluster itself comes from the infra repo (`concrete-detection-infra`). This folder only deploys the app onto it. With the **infra link** (section 4), it takes the cluster name, project, zone, region and credentials straight from that repo's settings and `output/`, so you don't copy anything by hand.

---

## 1. One-time setup

```bash
cd e2e
npm ci                   # install Playwright + dependencies
npm run browsers         # download the Chromium build Playwright uses
npm run use                     # the active account profile, shared with the infra repo (section 4)
npm run auth                    # sign in to GitHub once (a Chrome window opens)
```

Requirements: Node.js 20+ and Google Chrome, which is used for the GitHub sign-in.

You never put a password in a file. `npm run auth` opens Chrome, and you sign in by hand. Google Cloud is only needed for GKE deploys with `GCP_SA_ID` set (section 4). The sessions are saved to `.auth/` (git-ignored) and reused. When one expires, any deploy command asks you to sign in again:

```
========================================================================
  ACTION NEEDED: sign in to GitHub
  Sign in in the Chrome window with an account that can run workflows ...
========================================================================
```

---

## 2. Commands

### Deploy the app

| Command | What it does |
| --- | --- |
| `npm run deploy` | Deploy to the cloud set in `DEPLOY_PROVIDER` in `.env` |
| `npm run deploy:gke` | Deploy to the **GKE** cluster (`deploy-gke.yaml`) |
| `npm run deploy:eks` | Deploy to the **EKS** cluster (`deploy-eks.yaml`) |
| `npm run deploy:aks` | Deploy to the **AKS** cluster (`deploy-aks.yaml`) |
| `npm run deploy:do` | Deploy to the **DigitalOcean** cluster (`deploy-do.yaml`) |

Every deploy command runs these steps in order:

1. **setup:** checks the GitHub sign-in (and the Google Cloud sign-in for GKE with `GCP_SA_ID`), and asks you to sign in if needed.
2. **gcp-key (GKE only, when `GCP_SA_ID` is set):** looks for the app service account in the Cloud Console and gets its JSON key there, base64-encoded (section 4).
3. **deploy:** opens the workflow's "Run workflow" form and fills it in from the settings files.
   - **`GITHUB_FORM=manual`** (default, same as the infra repo): it pre-fills the form, then the terminal shows **"ACTION NEEDED: check the Run workflow form … and click Run workflow"**. Check the values in Chrome and click the button yourself. The secret input is also put on your clipboard, in case GitHub didn't keep it.
   - **`GITHUB_FORM=auto`:** it submits the form by itself.

   Either way it then follows the run until it finishes, reads the app URL from the run summary, and waits until the app answers there.
4. **app:** runs all the app checks (section 3) against that URL.

### Remove the app (cluster stays)

| Command | What it does |
| --- | --- |
| `npm run uninstall` | Uninstall from the cloud in `DEPLOY_PROVIDER` |
| `npm run uninstall:eks` | Remove the app, ingress controller (and its NLB) and cert-manager from **EKS** |
| `npm run uninstall:aks` | Remove the app, ingress controller and cert-manager from **AKS** |

GKE and DigitalOcean workflows have no uninstall. To remove the app there, destroy the cluster from the infra repo.

| Command | What it does |
| --- | --- |
| `npm run dns:remove:do` | DigitalOcean with a domain: only delete the domain's A record in the DNS home account (`DNS_DO_TOKEN`), e.g. before destroying the cluster. The domain itself stays for the next deploy |

### Check an app that's already deployed

| Command | What it checks |
| --- | --- |
| `npm test` | Every cloud with a `DOMAIN` in its file (`.env.gcp`, `.env.aws`, …) |
| `npm run test:gke` | `https://<DOMAIN from .env.gcp>` |
| `npm run test:eks` | `https://<DOMAIN from .env.aws>` |
| `npm run test:aks` | `https://<DOMAIN from .env.azure>` |
| `npm run test:do` | `https://<DOMAIN from .env.do>` |
| `BASE_URL=https://<host> npm test` | Any other URL, e.g. `https://34-56-78-90.sslip.io` |

### Other

| Command | What it does |
| --- | --- |
| `npm run auth` | Sign in again (forces a fresh sign-in to GitHub, and to Google Cloud for GKE with `GCP_SA_ID`) |
| `npm run report` | Open the HTML report of the last run (failures include a trace and a screenshot) |
| `npm run browsers` | (Re)install the Chromium build Playwright uses |
| `npm run typecheck` | Type-check the test code |

---

## 3. What the app checks cover

- the HTTPS certificate is trusted and issued for the domain;
- plain HTTP redirects to HTTPS;
- the gallery (`/`) loads, and every image on it loads from `/static`;
- the upload form (`/upload`) is shown;
- optional (`E2E_UPLOAD=1`): a test image posted to `/uploaded` gets processed and shows up in the gallery. The image stays in the live gallery.

---

## 4. Settings (`.env` + one file per cloud)

The layout is the same as the infra repo's `e2e/`. The variable names here are this repo's own (`CLUSTER_NAME`, `AZ_…`, `DO_…`); the infra repo uses full cloud names (`GCP_CLUSTER_NAME`, `AZURE_…`, `DIGITALOCEAN_…`), and the infra link (below) maps one to the other.

| File | Read by | Holds |
| --- | --- | --- |
| `.env` | every command | `HEADLESS`, `DEPLOY_PROVIDER`, `GITHUB_REPO`, `GITHUB_FORM`, `GITHUB_FORM_WAIT_MIN`, `IMAGE_TAG`, `TLS_MODE`, `WAIT_FOR_DEPLOY`, `DEPLOY_TIMEOUT_MIN`, `APP_WAIT_MIN`, and the infra link: `INFRA_E2E_DIR`, `INFRA_PROFILE` |
| `.env.gcp` | `deploy:gke`, `test:gke` | `DEPLOY_WORKFLOW_FILE`, `GCP_PROJECT_ID`, `CLUSTER_NAME`, `GCP_CLUSTER_ZONE`, `GCP_SA_ID`, `GCP_SA_KEY_FILE`, `DOMAIN` |
| `.env.aws` | `deploy:eks`, `uninstall:eks`, `test:eks` | `DEPLOY_WORKFLOW_FILE`, `AWS_CLUSTER_NAME`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `BUILD_IMAGES`, `DOMAIN` |
| `.env.azure` | `deploy:aks`, `uninstall:aks`, `test:aks` | `DEPLOY_WORKFLOW_FILE`, `AZ_CLUSTER_NAME`, `AZ_SUBSCRIPTION_ID`, `AZ_TENANT_ID`, `AZ_CLIENT_ID`, `AZ_CLIENT_SECRET`, `AZ_RESOURCE_GROUP`, `BUILD_IMAGES`, `DOMAIN` |
| `.env.do` | `deploy:do`, `dns:remove:do`, `test:do` | `DEPLOY_WORKFLOW_FILE`, `DO_CLUSTER_NAME`, `DO_TOKEN`, `DNS_DO_TOKEN`, `DOMAIN` |

How the files combine:

- **Precedence:** shell or npm command > cloud file > `.env`. A cloud file can override a shared setting (e.g. `TLS_MODE`) for that cloud only.
- **Missing values:** the deploy stops before touching GitHub and lists every missing value with the file it belongs in:
  ```
  Missing settings for gke:
    GCP_PROJECT_ID  (.env.gcp)
    GCP_SA_ID or GCP_SA_KEY_FILE, or INFRA_E2E_DIR in .env  (.env.gcp)
  ```
- **`DOMAIN`:** optional on every cloud. Empty or left out = the app is served on `https://<ip-with-dashes>.sslip.io/` (sslip.io resolves that name to the load balancer IP, so no DNS setup, zone or cloud-specific name is needed) with a real Let's Encrypt certificate. A domain belongs to one account's DNS, so with profiles set it in `.env.<profile>.<cloud>` (e.g. `.env.mahesh.azure`); `DOMAIN` in a plain `.env.<cloud>` is ignored while a profile is active.
- **Credentials:** only ever logged as `(hidden)` or a length. `.env`, `.env.*` (except the `.example` templates), `.auth/` and `.secrets/` are git-ignored. Never commit them.
- **`DEPLOY` and `PROFILE`:** the npm commands set these. A file that sets either one stops the run.

### Link to the infra repo (`INFRA_E2E_DIR`)

Set `INFRA_E2E_DIR` in `.env` to the infra repo's `e2e` folder (it's in `.env.example` already). Then every value you leave **empty** in `.env.<cloud>` is taken from the infra repo, from the cluster that repo created:

| Cloud | From the infra repo's settings (full names; older short names still read) | From the infra repo's `output/` |
| --- | --- | --- |
| GKE | `GCP_PROJECT_ID`, `GCP_CLUSTER_NAME`, `GCP_CLUSTER_ZONE`, `GCP_SERVICE_ACCOUNT_ID` | `<service account>-key.json.b64` (e.g. `crack-detection-deployer`, from `npm run gcp:credentials`) → `GCP_SA_KEY_FILE` |
| EKS | `AWS_CLUSTER_NAME`, `AWS_REGION` | `aws-credentials.json` → `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (the IAM user that created the cluster) |
| AKS | `AZURE_CLUSTER_NAME`, `AZURE_SUBSCRIPTION_ID`, `AZURE_TENANT_ID`, `AZURE_RESOURCE_GROUP` (default `<cluster>-rg`) | `azure-credentials.json` → `AZ_CLIENT_ID`, `AZ_CLIENT_SECRET` |
| DOKS | `DIGITALOCEAN_CLUSTER_NAME` (in `.env.<profile>.digitalocean`) | `digitalocean-credentials.json` → `DO_TOKEN` |

- **Your values win:** a value you set in this repo is never replaced. The run logs where each value came from:
  ```
  Infra repo: /home/piyush/.../concrete-detection-infra/e2e  (profile piyush: .env.piyush.*, output/piyush/)
    GCP_PROJECT_ID = concrete-detection-8   <- infra .env.piyush.gcp
    CLUSTER_NAME: set in this repo's settings (infra value not used)
    GCP_SA_KEY_FILE = .../output/piyush/crack-detection-deployer-ei-key.json.b64   <- infra output/piyush/ (service account crack-detection-deployer-ei)
  ```
- **`INFRA_PROFILE`:** the `PROFILE` you used in the infra repo. It reads `.env.<profile>.<cloud>` and `output/<profile>/` there.
- **GKE key:** the infra repo's single cluster service account (`GCP_SERVICE_ACCOUNT_ID`, e.g. `crack-detection-deployer`). Its roles (Kubernetes Engine Admin, Compute Admin, Service Account User, Storage Admin, DNS Administrator) cover the app deploy as well. With `GCP_NEW_KEY=true` there, every `npm run gcp:credentials` writes a fresh key, and this repo always reads the current one.
- **Credentials don't exist yet:** create them in the infra repo first (`npm run gcp:credentials`, `aws:credentials`, `azure:credentials` or `digitalocean:credentials`). The deploy stops and tells you which command to run.

### Accounts (profiles), shared with the infra repo

The account works exactly as in the infra repo (see its `e2e/PROFILES.md`): one **profile** = one set of cloud accounts (`piyush`, `mahesh`, …). Both repos use the **same active profile**, so the app is always deployed to the cluster that profile's infra run created, with that profile's keys and secrets.

```bash
npm run use               # show the active profile and which clouds each profile has
npm run use mahesh        # switch - in this repo or the infra repo, it switches both
npm run deploy:aks        # Mahesh's AKS cluster, Mahesh's service principal
PROFILE=piyush npm run deploy:eks   # one command on another account, without switching
```

Each profile has its own settings files, the same layout as the infra repo (details: [PROFILES.md](PROFILES.md)):

| File | What |
| --- | --- |
| `.env.<profile>` | Shared Helm settings (GitHub repo, image tag, TLS, infra link) |
| `.env.<profile>.<cloud>` | One cloud's Helm settings, e.g. `.env.mahesh.aws`: `DOMAIN`, `BUILD_IMAGES` |

Create them once, for every profile the infra repo has (existing files are kept):

```bash
npm run profile:create          # all profiles: .env.mahesh, .env.mahesh.gcp|aws|azure|do, .env.piyush, ...
npm run profile:create mahesh   # or one profile
```

A typical new account, start to finish:

```bash
# infra repo (e2e/): settings files for the new profile, then credentials + cluster
npm run use mahesh
npm run azure:all

# this repo (e2e/): the profile's settings files (once), then deploy
npm run profile:create mahesh
npm run deploy:aks
```

Every deploy starts with a banner showing the account and the files used:

```
========================================================================
  ACCOUNT PROFILE: mahesh   (chosen by infra e2e/.profile (npm run use))
  Settings: .env.mahesh + .env.mahesh.azure
========================================================================
Infra repo: …/concrete-detection-infra/e2e  (profile mahesh: .env.mahesh.*, output/mahesh/)
  AZ_CLUSTER_NAME = crack-detection-cluster   <- infra .env.mahesh.azure
  AZ_CLIENT_ID = (hidden)   <- infra output/mahesh/azure-credentials.json (crack-detection-aks-sp, subscription …)
```

- **No guessing:** with no profile chosen, or a profile that has no cluster or credentials for that cloud in the infra repo, the run stops before touching GitHub and prints the exact infra command to run (e.g. `PROFILE=mahesh npm run aws:all`).
- **Nothing to rename per account:** without a domain every cloud serves on `<ip>.sslip.io`, so there are no globally unique names to clash (the old Azure `cloudapp.azure.com` label is not used any more). The infra repo derives its state bucket and storage account names from the account.
- **Account values are never in these files:** cluster, region, project, subscription, keys and tokens come from the infra repo's profile. Leave them empty; anything you do set in `.env.<profile>.<cloud>` wins over the infra value.
- **Fallback:** without profile files the shared `.env` / `.env.<cloud>` (account values ignored) and then the `.example` templates are used.
- **A domain can point to one account at a time.** That's DNS itself, not these tests. With `DOMAIN` set, the account you deploy to creates its own DNS zone, and the domain only works once the registrar (Hostinger) points to that zone. For another account either move the nameservers or deploy without a domain (served on `<ip>.sslip.io`, with a valid certificate).
- **Teardown per account:** `npm run uninstall:aks` (or `uninstall:eks`) here, then `npm run azure:cluster:destroy` (or `aws:cluster:destroy`) in the infra repo, with the same active profile.

### GKE: where the service account key comes from

GKE gets the key in one of three ways, tried in this order:

1. **`GCP_SA_ID` is set** (the app service account, e.g. `crack-detection-1`, or its full email):
   - The **gcp-key** step signs in to the Cloud Console and opens *IAM & Admin → Service accounts* in `GCP_PROJECT_ID`.
   - **If the account is listed there:** the step opens its *Keys* tab, creates a JSON key (*Add key → Create new key → JSON*) and saves it in `.secrets/` (git-ignored, readable only by you). It also saves a single-line base64 copy, the same as `base64 -w 0 key.json`, and the deploy sends that copy as `gcp_sa_key_base64`.
   - **Key reuse:** on later runs, the saved key is reused as long as the *Keys* tab still shows it as active. Otherwise a new key is created, so keys don't pile up (an account can have at most 10). `GCP_NEW_KEY=1` forces a new key.
   - **If the account isn't listed:** the step falls back to `GCP_SA_KEY_FILE`.
2. **`GCP_SA_KEY_FILE`:** the deploy uses that file as it is (`.json` or `.b64`), with no console step.
3. **Infra link:** with `GCP_SA_KEY_FILE` empty and `INFRA_E2E_DIR` set, the key is the infra repo's cluster service account key (`output/<profile>/<GCP_SERVICE_ACCOUNT_ID>-key.json.b64`).

If the console says key creation is disabled, the organization policy `iam.disableServiceAccountKeyCreation` is on for the project. Allow it, or use `GCP_SA_KEY_FILE`.

The account you deploy with needs enough rights: `roles/container.admin`, `roles/dns.admin` and `roles/compute.networkAdmin` (or broader). The infra repo's `crack-detection-deployer` has them.

### Override any setting for one run

Variables set on the command line win over the settings files:

```bash
IMAGE_TAG=1.0.7 npm run deploy:gke                  # deploy a specific image tag
DOMAIN= npm run deploy:gke                          # serve on <ip>.sslip.io instead of the domain
TLS_MODE=letsencrypt-staging npm run deploy:do      # test certificate issuance without rate limits
BUILD_IMAGES=false npm run deploy:eks               # deploy IMAGE_TAG instead of building new images
WAIT_FOR_DEPLOY=false npm run deploy:aks            # only start the workflow, don't wait or check
GITHUB_FORM=auto npm run deploy:do                  # submit the "Run workflow" form without waiting for your click
E2E_UPLOAD=1 npm run deploy:gke                     # also upload a test image after the deploy
GCP_NEW_KEY=1 npm run deploy:gke                    # create a fresh key for GCP_SA_ID in the console
CLUSTER_NAME=crack-detection-2 npm run deploy:gke   # another cluster
PROFILE=mahesh npm run deploy:do                    # another account (.env.mahesh + .env.mahesh.do)
```

Settings that affect the app checks:

- **`TLS_MODE=letsencrypt-staging` or `mkcert`:** the app checks accept the untrusted certificate.
- **`TLS_MODE=none`:** the app checks are skipped, because they test HTTPS.
- **`ALLOW_UNTRUSTED_TLS=1 npm test`:** accepts untrusted certificates when checking a staging or mkcert deployment without deploying.

---

## 5. Typical flows

**Deploy on the cluster the infra repo just created (any cloud):**
```bash
# infra repo (e2e/): credentials + cluster
npm run gcp:all          # GKE   (or: aws:all | azure:all | digitalocean:all)

# this folder: .env has INFRA_E2E_DIR; leave the cluster values in .env.<cloud> empty
npm run deploy:gke       # (or: deploy:eks | deploy:aks | deploy:do)
npm run report           # if something failed
```

**Redeploy after new images were built:**
```bash
npm run deploy:gke       # IMAGE_TAG=auto picks the newest tag
```

**Check the live app without deploying:**
```bash
npm run test:gke
```

**Tear down:**
```bash
npm run uninstall:eks    # EKS / AKS: remove the app (and its load balancer) first
npm run dns:remove:do    # DigitalOcean with a domain: remove its A record first
# then in the infra repo: npm run gcp:cluster:destroy | aws:cluster:destroy | azure:cluster:destroy | digitalocean:cluster:destroy
```

---

## 6. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Missing settings for <cloud>: ...` | Add the listed variables to the file named next to each one (copy from its `.example`), or set `INFRA_E2E_DIR` in `.env`. |
| `No account profile chosen` | `npm run use <profile>` (here or in the infra repo), or `PROFILE=<name> npm run ...`. |
| `The infra repo has no profile ...` / `has no AWS cluster ...` / `No ...-credentials.json` | Run the infra command the message prints, with the same profile. |
| `No key for <account> in .../output` (infra link) | Create the key in the infra repo first: `npm run gcp:credentials`. |
| `GCP_SERVICE_ACCOUNT_ID is empty in .env.<profile>.gcp` | Set it in the infra repo's `.env.<profile>.gcp` (e.g. `crack-detection-deployer`) and run `npm run gcp:credentials` there. |
| Infra values not picked up after the infra rename | Nothing to do here: the link reads the infra repo's full names (`GCP_…`, `AZURE_…`, `DIGITALOCEAN_…`, `.env.<profile>.digitalocean`, `digitalocean-credentials.json`) and still falls back to the old short ones. If the infra repo itself complains, run `npm run rename-to-full-names` there. |
| `.env... sets DEPLOY` / `PROFILE` | Remove that line: the npm commands set it. |
| `GitHub session expired or missing` | Run `npm run auth` and sign in. |
| `Service account ... is not visible` | Check `GCP_SA_ID` / `GCP_PROJECT_ID`, and that your Google account can see the account. Or set `GCP_SA_KEY_FILE`. |
| `Google session expired or missing` | Run `npm run auth` and sign in to Google Cloud. |
| `GCP key file not found` | Point `GCP_SA_KEY_FILE` at an existing key (`.json` or `.b64`). |
| Key creation blocked by policy | The org policy `iam.disableServiceAccountKeyCreation` is on. Allow it, or use `GCP_SA_KEY_FILE`. |
| `<workflow>.yaml: input "..." does not exist` / `not an option` | The workflow file changed. The inputs are checked against `.github/workflows/<file>` before GitHub is opened, so update the input ids in `lib/config.ts`. |
| `No new run ... was started within the waiting time` | In manual mode, click "Run workflow" in the Chrome form within `GITHUB_FORM_WAIT_MIN`, or use `GITHUB_FORM=auto`. |
| `Workflow input "..." not found` | The workflow's inputs changed. Check `DEPLOY_WORKFLOW_FILE` in `.env.<cloud>` and the input ids in `lib/config.ts`. |
| Deploy run fails | Open the run URL printed in the terminal and read the failing step's log. |
| App checks fail on HTTPS | The certificate may still be issuing. Rerun with `npm run test:<cloud>` in a few minutes. |

The GitHub page selectors are in `lib/github.ts`, the Cloud Console ones in `lib/gcp-console.ts`, the workflow inputs in `lib/config.ts`, the settings files in `lib/env.ts`, and the infra link in `lib/infra.ts`.
