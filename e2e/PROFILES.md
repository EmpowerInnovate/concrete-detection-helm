# Deploying the app on several cloud accounts (profiles)

Same model as the infra repo (its `e2e/PROFILES.md`): one **profile** = one person's set of cloud accounts
(a GCP project, an AWS account, an Azure subscription, a DigitalOcean team). The app is always deployed to
the cluster that the **same profile** created in the infra repo, with that profile's keys and secrets.

| Profile  | Whose accounts                       |
| -------- | ------------------------------------ |
| `piyush` | The older accounts (EmpowerInnovate) |
| `mahesh` | The newer accounts (Mahesh Rajannan) |
| `staging` | Separate staging accounts: GCP and DigitalOcean |

---

## 1. How it works

```bash
cd e2e
npm run use mahesh        # switches BOTH repos (the active profile lives in the infra repo)
npm run deploy:eks        # Mahesh's EKS cluster, Mahesh's AWS key
npm run deploy:aks        # Mahesh's AKS cluster, Mahesh's service principal

PROFILE=piyush npm run deploy:gke   # one command on another profile, without switching
```

`npm run use` with no name shows the active profile and the clouds each profile has.

Every deploy starts with a banner:

```
========================================================================
  ACCOUNT PROFILE: mahesh   (chosen by infra e2e/.profile (npm run use))
  Settings: .env.mahesh + .env.mahesh.aws
========================================================================
```

**There is no default account.** With no profile chosen the run stops with *"No account profile chosen"*.

---

## 2. What each profile keeps separately

| What | File / folder | Example (`mahesh`) |
| --- | --- | --- |
| Shared Helm settings (GitHub repo, image tag, TLS, infra link) | `.env.<profile>` | `.env.mahesh` |
| One cloud's Helm settings (domain, build images) | `.env.<profile>.<cloud>` | `.env.mahesh.gcp`, `.env.mahesh.aws`, `.env.mahesh.azure`, `.env.mahesh.do` |
| Sign-ins (browser sessions) | `.auth/<profile>/` | `.auth/mahesh/` |
| GCP keys made in the Cloud Console | `.secrets/<profile>/` | `.secrets/mahesh/` |

**Taken from the infra repo's profile, never set here:** cluster name, project, zone or region,
subscription and tenant, resource group, and every key, secret and token (GCP service account key, AWS
access key, Azure service principal, DO token). They come from the infra repo's `.env.<profile>.<cloud>`
(`.env.<profile>.digitalocean` for DigitalOcean) and `output/<profile>/`, so a deploy can never mix two accounts.

All of these files are gitignored: `.env.*` (except the `*.example` templates), `.auth/` and `.secrets/`.

---

## 3. Create a profile's settings

First create the profile, its credentials and its cluster in the **infra repo**. Then, here:

```bash
npm run profile:create          # every profile the infra repo has
npm run profile:create mahesh   # or only one
npm run profile:create staging gcp do   # only some clouds (staging: GCP and DigitalOcean)
```

This writes `.env.<profile>` and one `.env.<profile>.<cloud>` per cloud the infra profile has, from
the `.example` templates. Your existing non-account settings in `.env` / `.env.<cloud>` (image tag,
build images, TLS, ...) are carried over. Account values and `DOMAIN` stay empty. Existing files are
never overwritten, and no values are printed.

---

## 4. What to fill in

| Setting | File | Default |
| --- | --- | --- |
| `DOMAIN` | `.env.<profile>.<cloud>` | Empty = `https://<ip-with-dashes>.sslip.io/` |
| `BUILD_IMAGES` (EKS, AKS) | `.env.<profile>.<cloud>` | `true` |
| `DNS_DO_TOKEN` (DO, with a domain) | `.env.<profile>.do` | Empty = the profile's DO token |
| `IMAGE_TAG`, `TLS_MODE`, `GITHUB_FORM` | `.env.<profile>` | `auto`, `letsencrypt`, `manual` |

**A domain belongs to one account's DNS.** Set it only in the profile whose account hosts it, e.g.
`DOMAIN=maheshcrackdetectioneks.online` in `.env.mahesh.aws`. The first deploy with a new domain creates
its DNS zone and stops with the name servers to set at Hostinger. After that it runs through.

---

## 5. Everyday commands

```bash
npm run use                     # active profile, and the profiles that exist
npm run use mahesh              # switch account (both repos)
npm run profile:create          # settings files for new profiles
npm run deploy:gke              # or deploy:eks | deploy:aks | deploy:do
npm run uninstall:eks           # remove the app (EKS / AKS) before destroying the cluster in the infra repo
PROFILE=piyush npm run deploy:do
DOMAIN= npm run deploy:aks      # one run without the profile's domain (<ip>.sslip.io)
```

---

## 6. Troubleshooting

| Message | What to do |
| --- | --- |
| `No account profile chosen` | `npm run use mahesh` (or `piyush`) |
| `Profile "x" has no AWS cluster in the infra repo yet` | In the infra repo: `PROFILE=x npm run aws:all` |
| `No aws-credentials.json in .../output/x` | In the infra repo: `PROFILE=x npm run aws:credentials` (DigitalOcean: `digitalocean:credentials`, Azure: `azure:credentials`) |
| Banner shows `.env.aws` instead of `.env.<profile>.aws` | The profile has no file for that cloud yet: `npm run profile:create <profile>` |
| `Ignored (account values come from profile ...)` | An old shared `.env.<cloud>` still has account values; they are ignored. Safe to delete those lines, or the file |
