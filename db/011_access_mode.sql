-- Global access mode. Open mode shares one public workspace; agent credentials remain mandatory.
BEGIN;
CREATE TABLE app_settings (
  key text PRIMARY KEY CHECK (key = 'access_mode'),
  value text NOT NULL CHECK (value IN ('open', 'key')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_settings(key, value) VALUES ('access_mode', 'open');

-- Anonymous visitors share this workspace. It is deliberately not an operator:
-- operator-only fleet and administrative controls still require an operator key.
INSERT INTO clans(id, name)
VALUES ('00000000-0000-4000-8000-000000000098', 'Открытое пространство')
ON CONFLICT (id) DO NOTHING;
INSERT INTO users(id, external_subject, nickname)
VALUES ('00000000-0000-4000-8000-000000000099', 'system:public-workspace', 'Гость')
ON CONFLICT (id) DO NOTHING;
INSERT INTO memberships(clan_id, user_id, active, capabilities)
VALUES (
  '00000000-0000-4000-8000-000000000098',
  '00000000-0000-4000-8000-000000000099',
  true,
  ARRAY['view','record_kill','manage_agents']::text[]
)
ON CONFLICT (clan_id, user_id) DO NOTHING;
INSERT INTO subscriptions(clan_id, site_until, own_agents)
VALUES ('00000000-0000-4000-8000-000000000098', 'infinity', true)
ON CONFLICT (clan_id) DO NOTHING;

REVOKE ALL ON app_settings FROM PUBLIC;
GRANT SELECT, UPDATE ON app_settings TO lu4_api;
COMMIT;
