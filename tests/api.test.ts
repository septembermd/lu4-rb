import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createApi, hash } from "../server/api.ts";
import type { Database } from "../server/db.ts";
const pg = new PGlite();
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const token = "userA".repeat(8),
  tokenB = "userB".repeat(8),
  agentToken = "agentA".repeat(8),
  serviceToken = "service".repeat(8);
const a = id(1),
  b = id(2),
  u = id(3),
  v = id(4),
  agent = id(5),
  service = id(6);
const api = createApi({
  transaction: (run) => pg.transaction((tx) => run(tx as Database)),
});
async function call(
  path: string,
  method = "GET",
  payload?: unknown,
  bearer: string | null = token,
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearer !== null) headers.authorization = `Bearer ${bearer}`;
  const res = await api(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }),
  );
  return { status: res.status, body: await res.json() };
}
const path = `/api/clans/${a}`;
const iso = (delta = 0) => new Date(Date.now() + delta).toISOString();
let killId: string;
before(async () => {
  for (const file of [
    "001_initial.sql",
    "002_api.sql",
    "003_scout_registry.sql",
    "004_lease_results.sql",
    "009_boss_map_points.sql",
    "010_operator_respawn_rules.sql",
    "013_public_catalog_read.sql",
    "014_grey_server.sql",
    "011_access_mode.sql",
    "012_repair_public_workspace.sql",
  ])
    await pg.exec(
      await readFile(new URL(`../db/${file}`, import.meta.url), "utf8"),
    );
  // Private-clan API tests run in key-only mode; the dedicated open-mode
  // test below explicitly enables the shared public workspace.
  await pg.query("UPDATE app_settings SET value='key' WHERE key='access_mode'");
  await pg.query("INSERT INTO clans(id,name) VALUES($1,$2),($3,$4)", [
    a,
    "Alpha",
    b,
    "Beta",
  ]);
  await pg.query("INSERT INTO users VALUES($1,$2,$3),($4,$5,$6)", [
    u,
    "test-a",
    "A",
    v,
    "test-b",
    "B",
  ]);
  await pg.query(
    "INSERT INTO memberships VALUES($1,$2,true,'{view,record_kill}'),($3,$4,true,'{view,record_kill}')",
    [a, u, b, v],
  );
  await pg.query(
    "INSERT INTO subscriptions(clan_id,site_until,own_agents) VALUES($1,now()+interval '1 day',true),($2,now()+interval '1 day',true)",
    [a, b],
  );
  await pg.query("INSERT INTO operators(user_id) VALUES($1)", [u]);
  await pg.query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '1 day',NULL),($3,$4,now()+interval '1 day',NULL)",
    [hash(token), u, hash(tokenB), v],
  );
  await pg.query(
    "INSERT INTO bosses(id,name,level,location,source_url,verified_at) VALUES(1,'Test',60,'Fixture','https://example.org',now()),(2,'Other',65,'Fixture','https://example.org',now())",
  );
  await pg.query(
    "INSERT INTO boss_rules VALUES('gamma',1,600,840,'https://example.org',now())",
  );
  await pg.query(
    "INSERT INTO agents(id,owner_clan_id,name,token_hash,server_id) VALUES($1,$2,'Own',$3,'gamma'),($4,NULL,'Service',$5,'gamma')",
    [agent, a, hash(agentToken), service, hash(serviceToken)],
  );
  await pg.query("INSERT INTO agent_targets VALUES($1,1),($2,1)", [
    agent,
    service,
  ]);
});
after(() => pg.close());
test("server catalogue includes Grey without relabelling Gamma", async () => {
  const response = await call("/api/servers");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items, [
    { id: "gamma", name: "Gamma" },
    { id: "grey", name: "Grey" },
  ]);
  await pg.query(
    "INSERT INTO boss_rules VALUES('grey',1,600,840,'https://example.org/grey',now())",
  );
  const updated = await call("/api/operator/bosses/1/respawn", "PATCH", {
    serverId: "grey",
    minMinutes: 620,
    maxMinutes: 860,
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.min_minutes, 620);
  assert.equal(
    (await pg.query<{ min_minutes: number }>("SELECT min_minutes FROM boss_rules WHERE server_id='gamma' AND boss_id=1")).rows[0].min_minutes,
    600,
    "updating Grey rules must not mutate Gamma",
  );
});

test("unauthenticated access and crossing clan boundary denied", async () => {
  assert.equal(
    (await call(`${path}/kills`, "GET", undefined, "wrong")).status,
    401,
  );
  assert.equal((await call(`/api/clans/${b}/kills`)).status, 403);
  assert.equal(
    (await call(`${path}/kills`, "GET", undefined, agentToken)).status,
    401,
  );
});
test("create, versioned correction, audit and logical cancellation persist", async () => {
  const created = await call(`${path}/kills`, "POST", {
    bossId: 1,
    serverId: "gamma",
    killedAt: iso(-3600_000),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  killId = created.body.id;
  assert.equal(created.body.author_id, u);
  const modified = await call(`${path}/kills/${killId}`, "PATCH", {
    expectedVersion: 1,
    killedAt: iso(-1800_000),
  });
  assert.equal(modified.status, 200);
  assert.equal(modified.body.version, 2);
  assert.equal(
    (
      await call(`${path}/kills/${killId}`, "PATCH", {
        expectedVersion: 1,
        killedAt: iso(-1000),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        `/api/clans/${b}/kills/${killId}`,
        "PATCH",
        { expectedVersion: 2, killedAt: iso(-1000) },
        tokenB,
      )
    ).status,
    404,
  );
  const cancelled = await call(`${path}/kills/${killId}`, "DELETE", {
    expectedVersion: 2,
  });
  assert.equal(cancelled.status, 200);
  assert.ok(cancelled.body.voided_at);
  assert.equal(
    (await pg.query("SELECT * FROM kill_revisions WHERE kill_id=$1", [killId]))
      .rows.length,
    2,
  );
  assert.equal((await call(`${path}/kills`)).body.items.length, 1);
});
test("future dates and identity injection rejected", async () => {
  for (const payload of [
    { bossId: 1, serverId: "gamma", killedAt: iso(3600_000) },
    { bossId: 1, serverId: "gamma", killedAt: iso(-1000), clanId: b },
  ])
    assert.equal((await call(`${path}/kills`, "POST", payload)).status, 400);
});
let eventId = id(10),
  event: any;
test("agent ingestion requires valid evidence and assigned boss; derives ownership", async () => {
  event = {
    clientEventId: eventId,
    bossId: 1,
    observedAt: iso(-1000),
    result: "not_found",
    evidence: {
      worldLoaded: true,
      characterAlive: true,
      atExpectedLocation: true,
      spawnCoverageComplete: true,
    },
  };
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, evidence: { ...event.evidence, worldLoaded: false } },
        agentToken,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, bossId: 2 },
        agentToken,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, ownerClanId: b },
        agentToken,
      )
    ).status,
    400,
  );
  const response = await call(
    "/api/agent/v1/observations",
    "POST",
    event,
    agentToken,
  );
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(
    (await call("/api/agent/v1/observations", "POST", event, agentToken)).body
      .replayed,
    true,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, result: "alive" },
        agentToken,
      )
    ).status,
    409,
  );
  const observations = (await call(`${path}/observations`)).body.items;
  assert.equal(observations.length, 1);
  assert.equal(observations[0].owner_clan_id, a);
  assert.equal(
    (await call(`/api/clans/${b}/observations`, "GET", undefined, tokenB)).body
      .items.length,
    0,
  );
  assert.equal(
    (await pg.query("SELECT * FROM kill_events")).rows.length,
    1,
    "observations must not create kills",
  );
});
test("service results require active matching grants, expiry takes effect immediately", async () => {
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, clientEventId: id(11), result: "alive" },
        serviceToken,
      )
    ).status,
    201,
  );
  assert.equal((await call(`${path}/observations`)).body.items.length, 1);
  await pg.query(
    "INSERT INTO service_grants VALUES($1,$2,'gamma',ARRAY[1],ARRAY[$3::uuid],now()-interval '1 hour',now()+interval '1 hour')",
    [id(12), a, service],
  );
  assert.equal((await call(`${path}/observations`)).body.items.length, 2);
  await pg.query("UPDATE service_grants SET boss_ids=ARRAY[2] WHERE id=$1", [
    id(12),
  ]);
  assert.equal((await call(`${path}/observations`)).body.items.length, 1);
  await pg.query(
    "UPDATE service_grants SET boss_ids=ARRAY[1],until_at=now()-interval '1 minute' WHERE id=$1",
    [id(12)],
  );
  assert.equal((await call(`${path}/observations`)).body.items.length, 1);
});
test("dead scouts remain valid and service failures are hidden from subscribers", async () => {
  const dead = {
    ...event,
    clientEventId: id(30),
    evidence: { ...event.evidence, characterAlive: false },
  };
  assert.equal(
    (await call("/api/agent/v1/observations", "POST", dead, agentToken)).status,
    201,
  );
  await pg.query(
    "UPDATE service_grants SET boss_ids=ARRAY[1],until_at=now()+interval '1 hour' WHERE id=$1",
    [id(12)],
  );
  const failed = {
    ...event,
    clientEventId: id(31),
    result: "failed",
    failureCode: "login_failed",
  };
  assert.equal(
    (await call("/api/agent/v1/observations", "POST", failed, serviceToken))
      .status,
    201,
  );
  const rows = (await call(`${path}/observations`)).body.items;
  assert.ok(
    rows.some((r: any) => r.owner_clan_id === null && r.result === "alive"),
  );
  assert.ok(
    !rows.some((r: any) => r.owner_clan_id === null && r.result === "failed"),
  );
});
test("RLS filters rows even if SQL forgets explicit clan filter", async () => {
  await pg.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE lu4_api");
    await tx.query(
      "SELECT set_config('app.user_id',$1,true),set_config('app.clan_id',$2,true)",
      [v, b],
    );
    assert.equal((await tx.query("SELECT * FROM kill_events")).rows.length, 0);
    assert.equal(
      (await tx.query("SELECT * FROM kill_revisions")).rows.length,
      0,
    );
    assert.equal((await tx.query("SELECT * FROM observations")).rows.length, 0);
  });
});
test("scout inventory, private management, leases and respawn scheduling", async () => {
  const endpoint = "/api/agent/v1/scouts/";
  const report = {
    accounts: [
      {
        key: "account-one",
        label: "Account one",
        characters: [{ slot: 0, name: "Scout" }],
      },
    ],
  };
  assert.equal(
    (await call(endpoint + "inventory", "POST", report, agentToken)).status,
    200,
  );
  let registry = (await call("/api/scouts")).body;
  const account = registry.accounts[0],
    character = registry.characters[0];
  assert.equal(account.enabled, false);
  assert.equal(
    (await call("/api/scouts", "GET", undefined, tokenB)).body.accounts.length,
    0,
  );
  assert.equal(
    (
      await call(
        `/api/scouts/accounts/${account.id}`,
        "PATCH",
        { enabled: true },
        tokenB,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(`/api/scouts/accounts/${account.id}`, "PATCH", {
        enabled: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/scouts/characters/${character.id}`, "PATCH", {
        enabled: true,
        bossId: 1,
        x: 1,
        y: 2,
        z: 3,
        radius: 500,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/scouts/fleets/${agent}`, "PATCH", {
        running: true,
        timerClanId: a,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(
        endpoint + "claim",
        "POST",
        { clientId: "one", accountKey: "not-connected" },
        agentToken,
      )
    ).body.lease,
    null,
  );
  const first = await call(
    endpoint + "claim",
    "POST",
    { clientId: "one" },
    agentToken,
  );
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.lease);
  assert.equal(
    (await call(endpoint + "claim", "POST", { clientId: "two" }, agentToken))
      .body.lease,
    null,
  );
  assert.equal(
    (await call(endpoint + "claim", "POST", { clientId: "one" }, agentToken))
      .body.lease.id,
    first.body.lease.id,
  );
  await pg.query(
    "UPDATE scout_leases SET expires_at=now()-interval '1 second'",
  );
  const next = await call(
    endpoint + "claim",
    "POST",
    { clientId: "two" },
    agentToken,
  );
  assert.ok(next.body.lease);
  const leasePayload = { leaseId: next.body.lease.id, clientId: "two" };
  assert.equal(
    (
      await call(
        endpoint + "heartbeat",
        "POST",
        { ...leasePayload, clientId: "wrong" },
        agentToken,
      )
    ).status,
    409,
  );
  assert.equal(
    (await call(endpoint + "heartbeat", "POST", leasePayload, agentToken))
      .status,
    200,
  );
  assert.equal(
    (
      await call(
        endpoint + "heartbeat",
        "POST",
        { leaseId: first.body.lease.id, clientId: "one" },
        agentToken,
      )
    ).status,
    409,
  );
  const result = {
    ...event,
    ...leasePayload,
    clientEventId: id(40),
    observedAt: iso(),
  };
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...result, leaseId: first.body.lease.id, clientId: "one" },
        agentToken,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...result, bossId: 2 },
        agentToken,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...result, observedAt: iso(-3600000) },
        agentToken,
      )
    ).status,
    400,
  );
  const accepted = await call(
    "/api/agent/v1/observations",
    "POST",
    result,
    agentToken,
  );
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(
    (await call("/api/agent/v1/observations", "POST", result, agentToken)).body
      .replayed,
    true,
  );
  assert.equal(
    (await call(endpoint + "heartbeat", "POST", leasePayload, agentToken))
      .status,
    409,
  );
  assert.equal(
    (
      await call(
        "/api/agent/v1/observations",
        "POST",
        { ...event, clientEventId: id(41) },
        agentToken,
      )
    ).status,
    400,
  );
  const kill = await call(`${path}/kills`, "POST", {
    bossId: 1,
    serverId: "gamma",
    killedAt: iso(-1000),
  });
  assert.equal(
    (await call(endpoint + "claim", "POST", { clientId: "one" }, agentToken))
      .body.lease,
    null,
  );
  await call(`${path}/kills/${kill.body.id}`, "DELETE", { expectedVersion: 1 });
  report.accounts[0].characters[0].name = "Replacement";
  await call(endpoint + "inventory", "POST", report, agentToken);
  registry = (await call("/api/scouts")).body;
  assert.equal(registry.characters[0].enabled, false);
});
test("only operators can update validated respawn intervals", async () => {
  const updated = await call("/api/operator/bosses/1/respawn", "PATCH", {
    serverId: "gamma",
    minMinutes: 120,
    maxMinutes: 180,
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.min_minutes, 120);
  assert.equal(updated.body.max_minutes, 180);
  assert.equal(
    (await call("/api/operator/bosses/1/respawn", "PATCH", {
      serverId: "gamma",
      minMinutes: 200,
      maxMinutes: 100,
    })).status,
    400,
  );
  assert.equal(
    (await call("/api/operator/bosses/1/respawn", "PATCH", {
      serverId: "gamma",
      minMinutes: 120,
      maxMinutes: 180,
    }, tokenB)).status,
    403,
  );
});

test("revoked membership, session and expired subscription stop access", async () => {
  await pg.query("UPDATE memberships SET active=false WHERE clan_id=$1", [a]);
  assert.equal((await call(`${path}/kills`)).status, 403);
  await pg.query("UPDATE memberships SET active=true WHERE clan_id=$1", [a]);
  await pg.query(
    "UPDATE subscriptions SET site_until=now()-interval '1 second' WHERE clan_id=$1",
    [a],
  );
  assert.equal((await call(`${path}/kills`)).status, 403);
  assert.equal(
    (await call("/api/agent/v1/observations", "POST", event, agentToken))
      .status,
    401,
  );
  await pg.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1", [v]);
  assert.equal(
    (await call(`/api/clans/${b}/kills`, "GET", undefined, tokenB)).status,
    401,
  );
});


test("open access shares a public workspace and only an operator can switch to key-only", async () => {
  await pg.query("UPDATE app_settings SET value='open' WHERE key='access_mode'");
  assert.deepEqual(await call("/api/access-mode", "GET", undefined, null), {
    status: 200,
    body: { mode: "open" },
  });
  // A saved member token must use the shared workspace even when its
  // private clan subscription is still active; open mode is globally shared.
  await pg.query("UPDATE subscriptions SET site_until=now()+interval '1 day' WHERE clan_id=$1", [b]);
  await pg.query("UPDATE sessions SET revoked_at=NULL WHERE user_id=$1", [v]);
  const savedSessionMe = await call("/api/me", "GET", undefined, tokenB);
  assert.equal(savedSessionMe.status, 200, JSON.stringify(savedSessionMe.body));
  assert.equal(savedSessionMe.body.clans.length, 1);
  assert.equal(savedSessionMe.body.clans[0].name, "Открытое пространство");
  const savedSessionPublicKill = await call(
    `/api/clans/${savedSessionMe.body.clans[0].id}/kills`,
    "POST",
    { bossId: 1, serverId: "gamma", killedAt: iso(-1500) },
    tokenB,
  );
  assert.equal(savedSessionPublicKill.status, 201, JSON.stringify(savedSessionPublicKill.body));

  const publicMe = await call("/api/me", "GET", undefined, null);
  assert.equal(publicMe.status, 200, JSON.stringify(publicMe.body));
  assert.equal(publicMe.body.accessMode, "open");
  assert.equal(publicMe.body.operator, false);
  assert.equal(publicMe.body.clans.length, 1);
  assert.equal(publicMe.body.clans[0].name, "Открытое пространство");
  const publicClanId = publicMe.body.clans[0].id;
  await pg.query(
    "INSERT INTO boss_map_points(boss_id,point_index,map_x_percent,map_y_percent,source_url) VALUES(1,0,50,50,'https://example.org')",
  );
  const publicCatalog = await call(
    `/api/clans/${publicClanId}/catalog`,
    "GET",
    undefined,
    null,
  );
  assert.equal(publicCatalog.status, 200, JSON.stringify(publicCatalog.body));
  assert.equal(publicCatalog.body.items.length, 1);
  assert.equal(publicCatalog.body.items[0].map_points.length, 1);
  const publicKill = await call(
    `/api/clans/${publicClanId}/kills`,
    "POST",
    { bossId: 1, serverId: "gamma", killedAt: iso(-1000) },
    null,
  );
  assert.equal(publicKill.status, 201, JSON.stringify(publicKill.body));
  assert.equal(
    (await call(`/api/clans/${publicClanId}/kills`, "GET", undefined, null)).body.items.length,
    2,
    "anonymous visitors and saved sessions share the same public kill history",
  );

  assert.equal(
    (await call("/api/access-mode", "POST", { mode: "key" }, null)).status,
    403,
    "anonymous public visitors cannot lock out the workspace",
  );
  assert.equal(
    (await call("/api/access-mode", "POST", { mode: "invalid" })).status,
    400,
  );
  const switched = await call("/api/access-mode", "POST", { mode: "key" });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.mode, "key");
  assert.equal((await call("/api/me", "GET", undefined, null)).status, 401);
  assert.equal((await call("/api/me", "GET", undefined, "invalid-token")).status, 401);

  const restored = await call("/api/access-mode", "POST", { mode: "open" });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.mode, "open");
  assert.equal((await call("/api/me", "GET", undefined, null)).status, 200);

  // Existing public rows may have been created before open mode and must be repaired.
  await pg.query(
    "UPDATE memberships SET active=false,capabilities=ARRAY['view']::text[] WHERE clan_id=$1",
    [publicClanId],
  );
  await pg.query(
    "UPDATE subscriptions SET site_until=now()-interval '1 day',own_agents=false WHERE clan_id=$1",
    [publicClanId],
  );
  await pg.exec(
    await readFile(new URL("../db/012_repair_public_workspace.sql", import.meta.url), "utf8"),
  );
  const repaired = await call(
    `/api/clans/${publicClanId}/kills`,
    "POST",
    { bossId: 1, serverId: "gamma", killedAt: iso(-2000) },
    null,
  );
  assert.equal(repaired.status, 201, JSON.stringify(repaired.body));
});
