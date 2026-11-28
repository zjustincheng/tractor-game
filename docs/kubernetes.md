# Kubernetes deployment

Tractor deploys with Helmfile to context `default`, namespace/release `tractor-game`. The cluster is on the LAN at `192.168.2.56`, rather than on the Docker build machine. Its bootstrap, shared PostgreSQL, registry, external-dns, and Cloudflare Tunnel are managed by [local-k8s-setup](../../../local-k8s-setup/README.md).

Migration completed on 2026-11-28 UTC (2026-11-27 Chicago time), using backend/frontend image tag `6144347f686d` from branch `feature/kubernetes-helm-migration`. The public endpoint reports PostgreSQL persistence, both containers are ready, and the two original solo snapshots were verified byte-for-byte after restore and application startup. A private archive remains at `data/k8s-migration-20261128T032850Z/compose-data.tar.gz` on the build machine, alongside desktop/mobile smoke screenshots. This ignored directory contains private game data and must not be committed or published.

The old Compose containers and local tunnel credentials were removed. Cloudflare tunnel `game-tractor` (`cf9a6ac1-7135-4bba-a76e-6b848c782ca1`) was deleted after cutover; the original Docker volume `tractor-game_match-data` was retained. The CNAME and external-dns ownership TXT now point to/identify the cluster deployment. Existing `main`, `v1.0.0`, and `docker-compose-final` references remain unchanged by this feature branch.

## Application and storage

`charts/tractor-game` deploys one pod containing the existing backend and nginx frontend images. nginx proxies `/api/` to `127.0.0.1:4000` within the pod. Traefik routes `tractor.culater.cc` to its ClusterIP service. The ingress annotation targets the shared `k3s-local` tunnel, `4c05ccd5-59ed-4bb7-9460-599af41922f2.cfargotunnel.com`; the application does not install cloudflared or PostgreSQL.

The backend uses a dedicated `tractor_game` database and login on `postgres.database.svc.cluster.local:5432`. A SOPS-encrypted `secrets.enc.yaml` supplies its connection URL to a Helm-managed Kubernetes Secret. The PostgreSQL superuser is not an application credential. `.sops.yaml` uses the same public age recipient as the reference deployments; the matching private key and helm-secrets plugin must be available to the operator. Do not print decrypted values or commit plaintext secrets. `make k8s-template` renders public chart defaults without decrypting secrets; `make k8s-diff` suppresses secret values.

Solo snapshots remain JSON files under `/app/data/matches` on PVC `tractor-game-data`. The chart enforces one replica and `Recreate` updates; deployments cause a short interruption rather than starting two owners of the save directory. The PVC is retained on Helm uninstall. Local-path storage is tied to the cluster node and is not a substitute for backups or a highly available storage system.

Multiplayer rooms implement `RoomRepository` through a single configuration factory:

| Configuration                                                   | Room storage                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                  | PostgreSQL, selected by the production chart                                       |
| `ROOM_SQLITE_PATH`                                              | SQLite with transactional snapshots/events and WAL; do not also set `DATABASE_URL` |
| `BOT_MATCH_DIR` without a database setting                      | Existing single-instance JSON room snapshots                                       |
| No database or save-directory option in the application factory | In-memory rooms for tests                                                          |

The Helm alternative is `database.driver=sqlite`, with the database at `/app/data/rooms.sqlite` on the same PVC. The PostgreSQL secret is then not injected. Node.js 24's built-in SQLite module is used, so no native npm dependency is required. SQLite connections use `BEGIN IMMEDIATE`, foreign keys, and a busy timeout; this is still a one-replica deployment because solo files require one owner. Changing drivers does not migrate room data automatically. Room expiry, authorization, stale revisions, duplicate-request handling, and private projections stay in the shared route layer.

## Build and release

Requires Node.js 24/npm, Docker, GNU Make, kubectl, Helm, Helmfile, helm-secrets, SOPS, and the configured age key. Commands target the `default` cluster; the chart uses the existing `local-path` storage class and Traefik ingress class.

```sh
make check
make k8s-validate
make deploy
make k8s-status
make k8s-check
```

`make deploy` (also `make k8s-release` or `./infrastructure/deploy.sh`) runs chart validation, image publishing, and deployment in sequence. The publishing script requires a clean Git checkout: `IMAGE_TAG` defaults to the current 12-character Git revision. To redeploy an already published revision, use `make k8s-deploy IMAGE_TAG=<revision>`. Preserve that tag during rollbacks; redeploying a different Git checkout without matching images is not a source rollback.

`make k8s-validate` checks Helm lint, PostgreSQL and SQLite renders, and rejection of multiple solo-file owners or unsupported database drivers. It uses only public chart defaults and requires neither a running cluster nor SOPS credentials. GitHub Actions installs the same Helm 3.22.1 version used for local verification and runs these checks. CI validates and builds images but does not decrypt production secrets, publish images, or deploy to the LAN cluster.

`scripts/push-k8s-images.sh` forwards the cluster's `kube-system/service/local-registry` to `127.0.0.1:15000`, builds both images, and pushes them through that forward. Override `REGISTRY_PORT` if occupied. Kubernetes pulls the same repositories as `localhost:5000/tractor-game-backend:<tag>` and `localhost:5000/tractor-game-frontend:<tag>`, following the cluster's existing registry configuration. This avoids assuming that the registry is running on the build machine.

Helmfile pins context `default`, waits for startup, and uses atomic upgrades. Backend readiness runs after room schema initialization, and nginx readiness verifies its API proxy. These probes do not continuously test PostgreSQL queries. `make k8s-restart`, `make k8s-logs`, and `make k8s-status` operate on this release. `INGRESS_ENABLED=false make k8s-deploy` stages the workload without publishing an ingress or changing DNS.

## Migration and DNS cutover

1. Create the dedicated application database/login and encrypt its URL with SOPS. Never reuse the PostgreSQL superuser in the app.
2. Build/publish immutable image tags and deploy with `INGRESS_ENABLED=false` while the existing Compose site continues serving traffic.
3. Verify the service with a port-forward. Quiesce mutations by stopping the old backend, archive its named save volume privately, stop the new backend, and restore the files onto its PVC with a temporary helper pod. Compare snapshot counts and SHA-256 checksums without exposing session IDs or hands. Restart the deployment and verify restored files and room persistence before the public cutover.
4. Enable the Traefik ingress, verify `http://192.168.2.56/api/health` with `Host: tractor.culater.cc`, and move the existing proxied CNAME to the shared tunnel. Let external-dns manage the accompanying `cname-tractor.culater.cc` TXT ownership record (`owner=default`, resource `ingress/tractor-game/tractor-game`). Confirm the target through the Cloudflare API as well as public HTTPS; a proxied DNS lookup hides the tunnel target.
5. After public checks pass, stop/remove only the old Tractor Compose containers and delete the `game-tractor` tunnel. Remove stale Tractor tunnel credentials from the local `.env`. Retain the old Docker save volume and private migration backup until recovery is verified. Do not delete other Cloudflare tunnels, shared cluster services, or unrelated DNS records.

The migration starts from two solo snapshots and no JSON room snapshots. Consequently no live room-token import is required for this cutover. Future migrations with existing file-backed rooms need an explicit room import before switching to PostgreSQL; the backend does not silently abandon/import them.

For a tar archive created with `tar -C /source .`, extract with `tar -xzf - --strip-components=1 -C /app/data` in the helper pod. Stripping the leading `./` skips restoration of the Kubernetes-owned PVC mount-root metadata while restoring its contents. Otherwise a non-root helper can copy files but fail when attempting to change that root directory's permissions/timestamps. If transfer or verification fails before DNS cutover, restart the old backend and keep traffic on the old origin while resolving the issue.

## Backups and rollback

```sh
make k8s-backup BACKUP_FILE=/secure/backups/tractor.dump
make k8s-data-backup BACKUP_FILE=/secure/backups/tractor-data.tar.gz
```

`k8s-backup` exports the `tractor_game` database in PostgreSQL custom format. `k8s-data-backup` requests an online snapshot from the backend's event loop, archives that immutable capture, validates tar readability, and then publishes it to the requested filename. This captures solo saves without pausing the game; PostgreSQL rooms remain covered by the separate database dump. `make backup-check` validates the tar.gz archive, not the PostgreSQL custom-format dump.

The cluster's existing PostgreSQL backup CronJob discovers all non-template databases. A manual run on 2026-11-28 completed and logged a verified `tractor_game.dump` in its off-cluster SSH archive. The app Helm release also enables a daily 03:30 America/Chicago solo backup: the backend takes an online event-loop snapshot, the job age-encrypts it to the cluster's recipient, verifies its checksum after SSH transfer, and stores it off-cluster. The remote retention is 14 days and leaves at least one completed archive. `make k8s-backup-now` runs that CronJob immediately and waits for completion. Check job status and logs after scheduled runs; neither an archive checksum nor tar readability replaces an isolated restore drill.

## Recovery drills and retired migration data

Restore drills must use an isolated namespace, fresh PVC, and a separate PostgreSQL database owned by the Tractor application role. Never restore a drill over the production PVC or `tractor_game`. Verify a private multiplayer room can be read after PostgreSQL restore and verify a solo match can resume after restoring the encrypted file archive. Exercise a Helm rollback in the isolated namespace and confirm both stores remain readable. Keep test room IDs, tokens, hands, and decrypted snapshots private; do not put them in logs, source control, or screenshots.

The pre-migration Docker volume `tractor-game_match-data` and private archives in `data/k8s-migration-*` have a 30-day retention period from cutover (through 2026-12-28; eligible starting 2026-12-29 UTC). The isolated PostgreSQL and solo-file restore drills, backup checks, and Helm rollback passed on 2026-11-28. A private, secret-free receipt is stored at `data/operations/restore-drill.json`; the cleanup tool requires that receipt and rechecks that no container references the old Docker volume. Review the dry run with `make k8s-migration-cleanup`. Only after the retention date, run `make k8s-migration-cleanup ARGS=--apply`. Preserve at least one verified off-cluster backup independently of these migration copies. Cleanup refuses early execution and does not run automatically.

For an application rollback, select a previously published `IMAGE_TAG` and run Helmfile with that tag. Do not roll out multiple backend replicas against the same solo PVC. If moving service back to Compose, quiesce the cluster writer and copy current solo files back first; multiplayer rooms still need access to the configured PostgreSQL database. After the old tunnel has been deleted, a Compose rollback also requires a new tunnel or another route through the shared cluster tunnel. The `docker-compose-final` Git tag preserves the pre-migration deployment configuration, not a live tunnel or a current copy of game data.
