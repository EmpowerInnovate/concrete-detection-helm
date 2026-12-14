# Deployment & Domain Guide: one chart, four clouds (GKE, EKS, AKS, DOKS)

How the crack-detection app is exposed on each cloud, where its domain lives, and how HTTPS works.
For running the deploys see [e2e/README.md](e2e/README.md); the clusters come from the infra repo (`concrete-detection-infra`).

---

## 1. Overview

- **One Helm chart** (`masterChart/`) for every cloud. Cloud differences are only in `masterChart/values-<cloud>.yaml` (`gcp`, `aws`, `azure`, `digitalocean`) and in the deploy workflow.
- **One Ingress** (`concrete-gallery-ingress`, ingress class `nginx`): every deploy workflow installs an **ingress-nginx** controller and **cert-manager** on the cluster.
- **No domain is written in the chart.** Each workflow has a `domain` input and sets `global.ingress.hosts` from it:
  - **Domain set:** the workflow finds or creates that domain's DNS zone in the cloud's DNS service, points the domain's A record at the ingress address, then requests the certificate.
  - **Domain empty (default):** the app is served on `https://<ip-with-dashes>.sslip.io/`. sslip.io resolves that name to the IP, so no DNS setup is needed and Let's Encrypt can still issue a real certificate (it doesn't issue normal certificates for a bare IP).
- **The bare IP keeps serving HTTP**: the workflows add an empty host as a catch-all rule next to the domain.

| Cloud | Workflow | Ingress address | DNS service for a domain |
| --- | --- | --- | --- |
| GKE | **Deploy crack-detection to GKE** (`deploy-gke.yaml`) | Reserved regional static IP `concrete-detection-nginx-ip` (survives redeploys) | Cloud DNS zone that contains the domain (created on the first run) |
| EKS | **Deploy crack-detection to EKS** (`deploy-eks.yaml`) | AWS Network Load Balancer (its IPs stay for the load balancer's life) | Route 53 public hosted zone (created on the first run), alias A record |
| AKS | **Deploy crack-detection to AKS** (`deploy-aks.yaml`) | Public IP of the controller | Azure DNS zone in resource group `crack-detection-dns-rg`, kept apart from the cluster so its name servers survive cluster rebuilds |
| DOKS | **Deploy crack-detection to DigitalOcean** (`deploy-do.yaml`) | DigitalOcean load balancer IP | DigitalOcean DNS in one fixed account, the **DNS home** (`dns_do_token`); only its A record is changed |

---

## 2. Request flow

```mermaid
graph TD
    R["Registrar (Hostinger)<br/>name servers -> the cloud's DNS zone"] --> Z
    Z["DNS zone<br/>A record: &lt;domain&gt; -> ingress address"] --> LB
    S["No domain:<br/>&lt;ip-with-dashes&gt;.sslip.io -> same address"] --> LB
    LB["Cloud load balancer / static IP"] --> N["ingress-nginx controller"]
    CM["cert-manager<br/>ClusterIssuer letsencrypt-prod"] -->|"TLS secret concrete-gallery-tls"| N
    N --> I["Ingress concrete-gallery-ingress"]
    I -->|"/"| G["concrete-image-gallery-svc-lb:8082"]
    I -->|"/upload, /uploaded"| U["image-upload-svc-lb:8080"]
```

The paths are the same on every cloud and for every host:

| Path | Service |
| --- | --- |
| `/` | `concrete-image-gallery-svc-lb:8082` (gallery) |
| `/upload`, `/uploaded` | `image-upload-svc-lb:8080` (upload form and upload handler) |

---

## 3. Domains and DNS

- **A domain belongs to one account's DNS.** With account profiles, set `DOMAIN` only in the profile whose account hosts it (e.g. `.env.mahesh.aws`). For another account, move the name servers or deploy without a domain.
- **First deploy with a new domain:** the workflow creates the zone and stops, printing the name servers to set at Hostinger. After you set them, the next run goes through.
- **DigitalOcean:** a domain can be in only one DigitalOcean account worldwide. The DNS home account (`dns_do_token`, `DNS_DO_TOKEN` in e2e) keeps the domain; the cluster can be in any account. `action=remove-dns-record` (`npm run dns:remove:do`) deletes only the A record, e.g. before destroying the cluster.
- **Rights needed with a domain:**
  - EKS: Route 53 `ListHostedZonesByName`, `CreateHostedZone`, `GetHostedZone`, `ChangeResourceRecordSets`, `GetChange`.
  - AKS: rights to create the DNS resource group and zone (e.g. Contributor on the subscription).
  - GKE: DNS Administrator (the infra repo's `crack-detection-deployer` has it).

---

## 4. HTTPS (`tls_mode`)

| `tls_mode` | Certificate |
| --- | --- |
| `letsencrypt` (default) | cert-manager + Let's Encrypt, trusted by all browsers, renewed automatically |
| `letsencrypt-staging` | Same, against Let's Encrypt's staging CA: untrusted, but no rate limits. Use it to test issuance |
| `mkcert` | A locally generated certificate from the repository secrets `<CLOUD>_TLS_CERT` / `<CLOUD>_TLS_KEY` (PEM; `GKE_`, `EKS_`, `AKS_`, `DO_`). Trusted only where the mkcert root CA is installed |
| `none` | HTTP only |

The optional repository secret `LETSENCRYPT_EMAIL` registers the ACME account with an email.

---

## 5. Verification

```bash
# Render the chart as a workflow would (example: GKE with a domain)
helm template master-chart ./masterChart -f ./masterChart/values-gcp.yaml \
  --set "global.ingress.hosts[0]=my-domain.com" --set "global.ingress.hosts[1]="

# On the cluster
kubectl get ingress concrete-gallery-ingress -n default
kubectl get svc ingress-nginx-controller -n ingress-nginx      # the ingress address
kubectl get certificate -A                                      # cert-manager: READY should be True
kubectl describe certificate concrete-gallery-tls -n default    # if it isn't

# DNS (with a domain): must return the ingress address
nslookup my-domain.com
```

Then open `https://<domain or ip-with-dashes.sslip.io>/` and `/upload`, or run `npm run test:<cloud>` in `e2e/`.

---

## 6. Legacy: GKE built-in ingress with a Google-managed certificate

Before ingress-nginx, GKE used the built-in GCE ingress: a global static IP (`concrete-detection-ip`) and a **Google-managed certificate** (`concrete-gallery-cert`) listing every domain as a SAN. It was used to serve two domains (one with name servers in GCP Cloud DNS, one in AWS Route 53) on one IP.

The chart can still render that setup. It is not what the workflows deploy:

```bash
helm template master-chart ./masterChart -f ./masterChart/values-gcp.yaml \
  --set global.ingress.className=gce \
  --set "global.ingress.hosts={domain-one.com,domain-two.com}"
```

- `className: gce` adds the `kubernetes.io/ingress.class: gce`, `networking.gke.io/managed-certificates` and `kubernetes.io/ingress.global-static-ip-name` annotations (names from `global.certName` and `global.staticIpName`).
- `managedcertificate.yaml` is rendered only for `provider: gcp` with `className: gce`, and needs at least one domain (`global.ingress.hosts`, else `global.domains`).
- Each domain's A record must point at the global static IP. The certificate becomes `Active` only after that; `FailedNotVisible` means DNS doesn't point there yet (`kubectl describe managedcertificate concrete-gallery-cert`).
