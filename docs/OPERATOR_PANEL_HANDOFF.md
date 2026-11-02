# Operator panel handoff

Codex has user authorization to implement the isolated backend as well as frontend. The staged authentication and read-only candidate is documented in [OPERATOR_SECURITY.md](./OPERATOR_SECURITY.md).

Production remains disabled: `/operator` returns 404 unless explicitly enabled in server configuration, and the new database identity is disabled and empty by default. No production migration, provisioning, factor change or deployment is authorized by this handoff.

Owner controls now pause or resume trading, suspend or unsuspend a player, revoke or generate invites, acknowledge alerts, move fake cash from one player to another, and set or clear the player announcement banner. Each one is a confirmed call to a SECURITY DEFINER function, writes an audit row, and stays unavailable unless `XTAL_OPERATOR_ENABLED=true` and the operator identity is enabled. Resume and cash movement are refused while `check_invariants()` reports anything. AAL2 alone must never enable these controls. Do not apply the migration or turn the flag on for a live database without a separate approval of the exact XTAL target. Existing player and launch behavior must be preserved.
