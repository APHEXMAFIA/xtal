# Operator panel handoff

Codex has user authorization to implement the isolated backend as well as frontend. The staged authentication and read-only candidate is documented in [OPERATOR_SECURITY.md](./OPERATOR_SECURITY.md).

Production remains disabled: `/operator` returns 404 unless explicitly enabled in server configuration, and the new database identity is disabled and empty by default. No production migration, provisioning, factor change or deployment is authorized by this handoff.

Account, financial, market, invitation, ticker and season mutations remain absent pending their action-bound verification, idempotency, accounting and recovery stages. AAL2 alone must never enable these controls. Existing player and launch behavior must be preserved.
