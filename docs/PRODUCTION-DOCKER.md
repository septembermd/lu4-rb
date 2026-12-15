# Production deployment on the LU4 Market VPS

LU4 RB is deployed as a separate Compose project. It does not join, recreate, or migrate the LU4 Market containers or database.

## Production topology

- LU4 Market remains on its current project, PostgreSQL volume and port 3000.
- LU4 RB has its own PostgreSQL 17 volume, migration owner, restricted runtime role, API and static Nginx frontend.
- RB containers communicate on a private Docker network. PostgreSQL and API are not published to the host.
- Nginx listens on host loopback port 3002. Tailscale Serve publishes that port over HTTPS on port 8443, without changing Market's existing HTTPS port 443.
- RB Postgres/API/web containers have conservative memory and CPU limits.

Expected private URL: `https://vps.tail33283f.ts.net:8443`.

## Deployment

The LU4 Market repository contains the self-hosted runner registered on the production VPS. Its dedicated `Deploy LU4 RB` workflow checks out this public repository, runs `npm ci`, `npm test`, and `npm run build`, then deploys into `/opt/lu4-rb`. The workflow verifies the existing Market health endpoint before and after deployment and never runs a Market Compose command.

On first deployment, the workflow creates `/opt/lu4-rb/.env` with random URL-safe database passwords (file mode 0600), creates the separate PostgreSQL volume, runs migrations and imports the boss map, configures the restricted runtime role, builds the frontend/API images, and starts the services. It provisions one operator account once and writes its bearer token to `/opt/lu4-rb/.credentials/clan.json` (directory mode 0700, file mode 0600). The token is not written to Actions logs.

Each subsequent deployment creates a compressed PostgreSQL backup before applying migrations. The latest seven backups are retained. The named volume `lu4_rb_production_pgdata` is never removed by the workflow.

## Retrieve the first access key

Connect to the VPS over SSH and run:

```sh
sudo cat /opt/lu4-rb/.credentials/clan.json
```

Use the `sessionToken` value in the LU4 RB sign-in dialog. Do not paste it into GitHub, a commit, or a chat. Sessions expire after at most seven days; provision a new token when required.

## Manual operations

```sh
cd /opt/lu4-rb
docker compose -p lu4-rb -f docker-compose.production.yml --env-file .env ps
docker compose -p lu4-rb -f docker-compose.production.yml --env-file .env logs --tail=100 api web migrate
docker compose -p lu4-rb -f docker-compose.production.yml --env-file .env up -d --build
```

Do not use `down -v` or delete `lu4_rb_production_pgdata`. The local-development `docker-compose.yml` is not used on the VPS.

## Scope and limitations

This is a private technical pilot behind Tailscale HTTPS, not a public multi-tenant production launch. User registration, payments, a full subscription administration UI, and the complete real-game IKAR account-switching/scouting loop remain separate unfinished product work. Respawn intervals stay unset until verified values are entered by an operator.
