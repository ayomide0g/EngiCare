# PostgreSQL integration notes

Reviewed against the supplied EngiCare-backend snapshot. The backend in the
repository may differ. V1 through V3 alone do not support the full application.

## Guest submission and tracking

V2 allows a missing reporter. With V3, filter anonymous submissions using
`guest_submitted`, including after the owner signs in. Use `reporter_id` for
owner lookups. Existing V2 guests have no claim token.

ReportService creates a 24-hour token and stores its SHA-256 hex digest and
UTC expiry. It checks the authenticated role and token under a write lock.
The database checks state transitions and blocks a second owner. The database
cannot authenticate the token from an owner update alone. Keep writes and
claim columns private to the trusted backend. Verify Supabase grants and RLS
before deployment. Never expose the reports table as the public feed.

## Guest rate limit

GuestSubmissionLimit shares a rolling three-submission, five-minute window
per client address across normal and quick guest reports within one JVM.
Its 4,096-client map resets on restart. No shared table is needed for one
process if that reset is acceptable. Multiple processes need a common atomic
limiter or enforcement at a shared gateway to guarantee the same global limit.
Confirm replica count and trusted proxy address handling with DevOps.
Test alternating requests across replicas, the fourth request returning 429
with Retry-After, and acceptance after the oldest request expires.

## Deployment checks

- Keep Hibernate create-drop confined to disposable development data. Apply
  migrations before validating the mappings against persistent PostgreSQL.
- The public repository query currently projects resolutionNote. The team
  brief requires separate approval before publication. The current backend
  test also expects automatic publication and needs review.
- Run the psql test files on an empty disposable database only. They load
  their prerequisites and roll back their fixtures.
