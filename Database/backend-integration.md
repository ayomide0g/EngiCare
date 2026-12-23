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

For a first-time setup on the reviewed EngiCare V4 project, use
`deployment/supabase_backend_access_apply.sql` once **instead of** the
generic access script in steps 3–4. It creates engicare_backend without
a password and applies the role grants atomically. Review the impact on
other consumers first. It rejects existing roles and policies. It permits
the automatic creator membership only when it grants neither SET nor INHERIT.
Verify using `security/verify_backend_access.sql`. Set the password separately
from an authenticated administrative psql session using
`\password engicare_backend`. Never commit credentials. Set Hibernate
to validate and disable startup schema initialization before connecting.

1. Run `security/inspect_access.sql` against the intended database before
   changing anything. A null relkind means an expected object is absent.
   The report shows grants independently of RLS. Check exposed views,
   functions, custom roles and default privileges separately.
2. Compare the inventory with V1–V4. Do not replay migrations over existing
   objects. Check legacy uppercase roles and statuses with the team before
   conversion. The backend compares lower-case values. V4 preserves old
   values and leaves old timeline messages and room mappings unresolved.
3. Only for a deployment that uses Spring Boot as the sole data gateway,
   review `security/backend_access.sql` after V4. It revokes direct access
   for PUBLIC, anon, authenticated and service_role on the named objects.
   Check for existing consumers first. Use an existing dedicated, unprivileged
   JDBC login. The script neither creates a login nor sets credentials.
   It refuses existing policies and must not be rerun blindly.
4. Test on a disposable copy first. In one transaction set the custom setting
   `engicare.backend_role` locally to the verified JDBC role name, then run
   the access script in the same session. Inspect access again before commit.
   Roll back if the result differs from the reviewed plan. Capture existing
   grants and policies for recovery before applying to a persistent database.
5. The application role can read all application rows. Spring Boot must
   enforce user permissions, token verification and anonymous display.
   Do not give this role to clients. The old attachment table remains
   inaccessible to this role. The legacy reference sequence is unused by
   Spring Boot, which provides reference numbers explicitly.

## Local verification

Run `psql -X -f tests/backend_access_tests.sql` from Database against a
fresh disposable cluster with permission to create test roles. Never run
the fixture script against Supabase. It creates simulated API roles,
checks backend writes and tests RLS after an accidental grant, then rolls
back. These checks do not exercise the Spring Boot HTTP endpoints.

## Integration risks

- Keep Hibernate create-drop confined to disposable development data. Apply
  migrations before validating the mappings against persistent PostgreSQL.
- The public repository query currently projects resolutionNote. The team
  brief requires separate approval before publication. The current backend
  test also expects automatic publication and needs review.
- Run the psql test files on an empty disposable database only. They load
  their prerequisites and roll back their fixtures.
