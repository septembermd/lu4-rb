# Grey server cutover

## Server identity

The live successor to Black + White is represented by the canonical server ID `grey` and display name `Grey`. Gamma remains `gamma`.

## Implemented

- Database migration `014_grey_server.sql` registers Grey.
- `GET /api/servers` exposes the server catalogue to the connected workspace.
- The live workspace can select Gamma or Grey. Boss catalogue, observations, kill history and manual kill records are scoped to the selected server.
- Operator respawn-rule edits now target the selected server instead of being hard-coded to Gamma.
- The boss map automatically selects the B-W-C drop dataset for Grey.

## Data safety

- Existing Black/White observations, kill events and respawn rules are not relabelled as Grey.
- No old respawn intervals are copied into Grey without verification.
- Existing agent records and service grants remain attached to their original server IDs until their Grey configuration is explicitly checked.
- The shared boss/map/drop catalogue remains static; server-specific respawn rules and observations remain separate.

## Operational follow-up

1. Confirm the Grey world is open and validate the boss schedule against the live game.
2. Add/verify Grey respawn rules before enabling manual kill recording for those bosses.
3. Reconfigure each IKAR agent to Grey, then update its server binding and issue/verify credentials as required.
4. Review service grants for Grey; do not silently transfer expired or narrowly scoped grants.
5. Verify a Grey observation and manual kill round-trip in production.
6. Keep old Black/White records readable for historical reference; do not merge their event timelines into Grey.

This change only prepares code and schema. It does not apply the migration to production, reconfigure IKAR clients, or deploy the service.
