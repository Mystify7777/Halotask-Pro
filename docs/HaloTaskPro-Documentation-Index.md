# HaloTaskPro Documentation Index

This is the entry point to the documentation in `docs/`. Every file named here exists in the repository. Start with the [README](../README.md) for what the product does and how to run it.

## Technical reference

- [context.md](context.md) - the main technical reference, one section per feature or decision. Sections most often needed:
  - [Auth Architecture](context.md#auth-architecture)
  - [Task API Contract (Backend)](context.md#task-api-contract-backend)
  - [Server Lifecycle, CORS, and Request Limits (Backend)](context.md#server-lifecycle-cors-and-request-limits-backend)
  - [Session Invalidation After Password Reset (Issue #27)](context.md#session-invalidation-after-password-reset-issue-27)
  - [Rate Limiting (Issue #23)](context.md#rate-limiting-issue-23)
  - [Email Delivery (Issue #29)](context.md#email-delivery-issue-29)
- [theme-model.md](theme-model.md) - the theme choices, precedence, storage keys and migration.
- [logs.md](logs.md) - dated change log, newest first.

## Operations

- [ops/email-reminder-cron.md](ops/email-reminder-cron.md) - the email reminder trigger and how to operate it.
- [ops/context.md](ops/context.md) - operational snapshot and working context.
- [ops/variables.md](ops/variables.md) - shared constants, enums and reference values.
- [ops/logs.md](ops/logs.md) - operational execution history.
- [DEMO_ACCESS.md](DEMO_ACCESS.md) - how visitors explore the live app without a shared login, and how the demo account is maintained.

Environment variables and the production build are documented in the README ([Environment Variables](../README.md#-environment-variables), [Production Build](../README.md#production-build)).

## Upgrade plans

- [HalotaskPro-Client-UpgradePlan.md](HalotaskPro-Client-UpgradePlan.md) - the live client upgrade backlog.
- [server_upgrade_plan.md](server_upgrade_plan.md) and [Server_Upgrade_Plan.docx](Server_Upgrade_Plan.docx) - the server upgrade record.

## Removed documents

These were deleted in May 2026 (commit `d837f9d`) as outdated and are not kept in the tree: `DEPLOYMENT.md`, `CORS.md`, `06_API_Contract.md`, `PASSWORD_RESET_FLOW.md`, `product/*`, and `ops/todo.md`, `bugs.md`, `metrics.md` and `master-ai-prompt.md`. Current information on those topics is in [context.md](context.md) (sections above) and the README. They can be read in git history if needed, but should be checked against the code before being trusted.
