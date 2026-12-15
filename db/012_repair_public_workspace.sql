-- Repair the shared anonymous workspace if its rows predate the open-access migration.
-- This is intentionally scoped to the reserved public workspace IDs only.
BEGIN;

INSERT INTO clans(id, name)
VALUES ('00000000-0000-4000-8000-000000000098', 'Открытое пространство')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO users(id, external_subject, nickname)
VALUES ('00000000-0000-4000-8000-000000000099', 'system:public-workspace', 'Гость')
ON CONFLICT (id) DO UPDATE SET
  external_subject = EXCLUDED.external_subject,
  nickname = EXCLUDED.nickname;

INSERT INTO memberships(clan_id, user_id, active, capabilities)
VALUES (
  '00000000-0000-4000-8000-000000000098',
  '00000000-0000-4000-8000-000000000099',
  true,
  ARRAY['view','record_kill','manage_agents']::text[]
)
ON CONFLICT (clan_id, user_id) DO UPDATE SET
  active = true,
  capabilities = ARRAY['view','record_kill','manage_agents']::text[];

INSERT INTO subscriptions(clan_id, site_until, own_agents)
VALUES ('00000000-0000-4000-8000-000000000098', 'infinity', true)
ON CONFLICT (clan_id) DO UPDATE SET
  site_until = 'infinity'::timestamptz,
  own_agents = true,
  updated_at = now();

COMMIT;
