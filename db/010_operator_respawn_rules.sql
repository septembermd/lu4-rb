-- The HTTP API checks is_operator() before allowing this narrowly scoped update.
-- Keep all other boss rule fields immutable to the runtime API role.
GRANT UPDATE (min_minutes, max_minutes, verified_at) ON boss_rules TO lu4_api;
