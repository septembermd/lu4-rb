-- Grey is the successor world after the Black + White merge.
-- Keep all existing Black/White boss rules, observations and kill events under
-- their original server IDs. Grey starts with an explicit server identity;
-- no historical events are relabelled and no respawn rules are guessed.
INSERT INTO servers (id, name)
VALUES ('grey', 'Grey')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
