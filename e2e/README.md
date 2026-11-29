# Playwright: deploy and check the crack-detection app

Everything in this folder runs through `npm run ...`:

- **Deploy:** starts the GitHub deploy workflow for the cluster you created (GKE, EKS, AKS or DigitalOcean). It follows the run, then checks the live app.
- **Check:** runs the app checks against an app that's already deployed.

The cluster itself comes from the infra repo. This folder only deploys the app onto it.

---

## 1. One-time setup

```bash
cd e2e
npm ci                   # install Playwright + dependencies
npm run browsers         # download the Chromium build Playwright uses
cp .env.example .env     # then edit .env (see section 4)
npm run auth             # sign in to GitHub once (a Chrome window opens)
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
| `npm run deploy:gke` | Deploy to the **GKE** cluster (`MAHESH_DEPLOY-SSL-GKE.yaml`) |
| `npm run deploy:eks` | Deploy to the **EKS** cluster (`MAHESH_DEPLOY-EKS.yaml`) |
| `npm run deploy:aks` | Deploy to the **AKS** cluster (`MAHESH_DEPLOY-AKS.yaml`) |
| `npm run deploy:do` | Deploy to the **DigitalOcean** cluster (`MAHESH_DEPLOY-SSL-DO.yaml`) |

Every deploy command runs these steps in order:

1. **setup:** checks the GitHub sign-in (and the Google Cloud sign-in for GKE with `GCP_SA_ID`), and asks you to sign in if needed.
2. **gcp-key (GKE only, when `GCP_SA_ID` is set):** looks for the app service account in the Cloud Console and gets its JSON key there, base64-encoded (section 4).
3. **deploy:** fills in "Run workflow" from `.env` and starts the run, then follows it until it finishes. It reads the app URL from the run summary and waits until the app answers there.
4. **app:** runs all the app checks (section 3) against that URL.

### Remove the app (cluster stays)

| Command | What it does |
| --- | --- |
| `npm run uninstall` | Uninstall from the cloud in `DEPLOY_PROVIDER` |
| `npm run uninstall:eks` | Remove the app, ingress controller (and its NLB) and cert-manager from **EKS** |
| `npm run uninstall:aks` | Remove the app, ingress controller and cert-manager from **AKS** |

GKE and DigitalOcean workflows have no uninstall. To remove the app there, destroy the cluster from the infra repo.

### Check an app that's already deployed

| Command | What it checks |
| --- | --- |
| `npm test` | Every cloud with a domain (`*_DOMAIN` from `.env`; EKS, AKS and DO fall back to their default domains) |
| `npm run test:gke` | `https://$GKE_DOMAIN` |
| `npm run test:eks` | `https://$EKS_DOMAIN` |
| `npm run test:aks` | `https://$AKS_DOMAIN` |
| `npm run test:do` | `https://$DO_DOMAIN` |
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

## 4. Settings (`.env`)

Every deployment value lives in `.env`, and the test code has nothing cluster-specific hard-coded. `.env.example` has a **common** block and one block per cloud. Fill in the common block and the block for your cloud, and keep the cluster name, project, zone and region the same as in the infra repo.

If something is missing, the deploy stops before touching GitHub and lists it:

```
Missing in e2e/.env for DEPLOY_PROVIDER=gke:
  GCP_PROJECT_ID
  GCP_SA_ID (app service account to create a key for in the console) or GCP_SA_KEY_FILE
```

| Block | Variables |
| --- | --- |
| Common | `DEPLOY_PROVIDER` (gke / eks / aks / do), `DEPLOY_ACTION`, `GITHUB_REPO`, `CLUSTER_NAME`, `IMAGE_TAG`, `TLS_MODE`, `WAIT_FOR_DEPLOY`, `DEPLOY_TIMEOUT_MIN`, `APP_WAIT_MIN` |
| GKE | `GKE_WORKFLOW_FILE`, `GCP_PROJECT_ID`, `GCP_CLUSTER_ZONE`, `GCP_SA_ID` and/or `GCP_SA_KEY_FILE`, `GKE_DOMAIN`, optional `GKE_CLUSTER_NAME` |
| EKS | `EKS_WORKFLOW_FILE`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `EKS_BUILD_IMAGES`, `EKS_DOMAIN`, optional `EKS_CLUSTER_NAME` |
| AKS | `AKS_WORKFLOW_FILE`, `AZURE_SUBSCRIPTION_ID`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AKS_RESOURCE_GROUP`, `AKS_DNS_LABEL`, `AKS_BUILD_IMAGES`, `AKS_DOMAIN`, optional `AKS_CLUSTER_NAME` |
| DigitalOcean | `DO_WORKFLOW_FILE`, `DO_TOKEN`, `DO_DOMAIN`, optional `DO_CLUSTER_NAME` |

Details:

- **Cluster name:** `<CLOUD>_CLUSTER_NAME` overrides `CLUSTER_NAME` for that cloud only.
- **Domain:**
  - An empty `<CLOUD>_DOMAIN=` serves the app on `<ip>.sslip.io` (on AKS, `<label>.<region>.cloudapp.azure.com`).
  - Leaving the line out counts as missing.
- **Credentials:**
  - They're only ever logged as a length.
  - GKE gets its key in one of two ways (see below).
  - On EKS and AKS, the keys can stay empty, and the workflow then uses the repository secrets.
- **Never commit:** `.env` and `.auth/` are git-ignored. Never commit them.

### GKE: where the service account key comes from

GKE has two ways to get the key, tried in this order:

1. **`GCP_SA_ID` is set** (the app service account, e.g. `crack-detection-1`, or its full email):
   - The **gcp-key** step signs in to the Cloud Console and opens *IAM & Admin → Service accounts* in `GCP_PROJECT_ID`.
   - **If the account is listed there:** the step opens its *Keys* tab, creates a JSON key (*Add key → Create new key → JSON*) and saves it in `.secrets/` (git-ignored, readable only by you). It also saves a single-line base64 copy, the same as `base64 -w 0 key.json`, and the deploy sends that copy as `gcp_sa_key_base64`.
   - **Key reuse:** on later runs, the saved key is reused as long as the *Keys* tab still shows it as active. Otherwise a new key is created, so keys don't pile up (an account can have at most 10). `GCP_NEW_KEY=1` forces a new key.
   - **If the account isn't listed:** the step falls back to `GCP_SA_KEY_FILE`.
2. **`GCP_SA_KEY_FILE` only:** the deploy uses that file as it is (`.json` or `.b64`), with no console step.

If the console says key creation is disabled, the organization policy `iam.disableServiceAccountKeyCreation` is on for the project. Allow it, or use `GCP_SA_KEY_FILE`.

The app service account needs enough rights for the deploy: `roles/container.admin`, `roles/dns.admin` and `roles/compute.networkAdmin` (or Owner).

### Override any setting for one run

Variables set on the command line win over `.env`:

```bash
IMAGE_TAG=1.0.7 npm run deploy:gke                  # deploy a specific image tag
GKE_DOMAIN= npm run deploy:gke                      # serve on <ip>.sslip.io instead of the domain
TLS_MODE=letsencrypt-staging npm run deploy:do      # test certificate issuance without rate limits
EKS_BUILD_IMAGES=false npm run deploy:eks           # deploy IMAGE_TAG instead of building new images
WAIT_FOR_DEPLOY=false npm run deploy:aks            # only start the workflow, don't wait or check
E2E_UPLOAD=1 npm run deploy:gke                     # also upload a test image after the deploy
GCP_NEW_KEY=1 npm run deploy:gke                    # create a fresh key for GCP_SA_ID in the console
CLUSTER_NAME=crack-detection-2 npm run deploy:gke   # another cluster
```

Settings that affect the app checks:

- **`TLS_MODE=letsencrypt-staging` or `mkcert`:** the app checks accept the untrusted certificate.
- **`TLS_MODE=none`:** the app checks are skipped, because they test HTTPS.
- **`ALLOW_UNTRUSTED_TLS=1 npm test`:** accepts untrusted certificates when checking a staging or mkcert deployment without deploying.

---

## 5. Typical flows

**First deploy on a cluster the infra repo just created (GKE):**
```bash
# in the infra repo: create the service account, its key and the cluster
# in this folder:
#   .env: DEPLOY_PROVIDER=gke, GCP_PROJECT_ID, GCP_CLUSTER_ZONE, CLUSTER_NAME, GCP_SA_ID
npm run deploy:gke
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

**Tear down (EKS / AKS):**
```bash
npm run uninstall:eks    # removes the load balancer cleanly
# then destroy the cluster from the infra repo
```

---

## 6. Run the app checks in GitHub Actions

Actions → **Mahesh-E2E Playwright crack detection** → Run workflow, then pick a `target` (`all`, `eks`, `aks` or `do`) or a `base_url`. The HTML report is attached to the run as the `playwright-report` artifact. CI has no `.env`, so it uses the default domains.

---

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Missing in e2e/.env ...` | Add the listed variables (copy the block from `.env.example`). |
| `GitHub session expired or missing` | Run `npm run auth` and sign in. |
| `Service account ... is not visible` | Check `GCP_SA_ID` / `GCP_PROJECT_ID`, and that your Google account can see the account. Or set `GCP_SA_KEY_FILE`. |
| `Google session expired or missing` | Run `npm run auth` and sign in to Google Cloud. |
| `GCP key file not found` | Point `GCP_SA_KEY_FILE` at an existing key (`.json` or `.b64`). |
| Key creation blocked by policy | The org policy `iam.disableServiceAccountKeyCreation` is on. Allow it, or use `GCP_SA_KEY_FILE`. |
| `Workflow input "..." not found` | The workflow's inputs changed. Check `<CLOUD>_WORKFLOW_FILE` and the input ids in `lib/config.ts`. |
| Deploy run fails | Open the run URL printed in the terminal and read the failing step's log. |
| App checks fail on HTTPS | The certificate may still be issuing. Rerun with `npm run test:<cloud>` in a few minutes. |

The GitHub page selectors are in `lib/github.ts`, the Cloud Console ones are in `lib/gcp-console.ts`, and the workflow inputs are in `lib/config.ts`.
