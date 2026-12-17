---
document_id: FF-ISSUE108-JWT-PURPOSE-ISOLATED-20261118-001
status: candidate_not_accepted
issue: 108
baseline: develop@276481de41f6829e8dd7beed79127e13237b5dcb
integration: false
---

# JWT purpose boundary: composed current PR118 candidate

The original PR114-only source and its independent NO_RECOMMEND reports are
IMMUTABLE HISTORICAL EVIDENCE. The current source is the composed PR118
candidate, not an assertion that the inherited Redis bug remains unfixed.

All newly issued JWTs contain signed, non-overridable token_use access or
refresh. Refresh JWTs discard any role claim. Both bearer guards reject
refresh-as-access, including untyped legacy refresh. Access cannot be
refresh/logout proof. Invalid purpose, subject or expiration fail closed.
Historically, signed untyped access had a role and original expiry, while
untyped refresh was role-free. Those are historical format observations:
the current bearer and refresh endpoints reject untyped and SID-less tokens,
regardless of whether the cryptographic signature is still unexpired.

All new logins through /auth/token, /auth/session/token and
/auth/browser/token establish signed UUID4 SID families in PostgreSQL before
emitting credentials. Modern refresh/logout and both guards consult
PostgreSQL persistent session state; Redis cannot revive a revoked SID.
Refresh and roles use the current, active, nondeleted persisted User.

The original A01 Redis owner-binding issue is REPAIRED in source: signed
refresh sub must match stored Redis owner, opaque new registration keys are
SHA256-derived and expire within signed JWT exp, mismatched opaque entries
never fall back to raw legacy keys. Historical raw Redis records remain
read-only compatibility and are not automatically deleted.

Current PR118 /auth/refresh and /auth/session/refresh reject all signed
SID-less refresh: historical Redis registration/blacklist is not an active
HTTP compatibility route, and NO new SID-less access is issued. The current
bearer guards reject both untyped access and SID-less access regardless of
remaining cryptographic exp. No retrospective SID family is manufactured
for an old token. A historical signed token may still exist until its exp,
but this is not current bearer authorization or a revocation guarantee.
Any residual Redis key cleanup is a separate retained-data decision.

Old IR findings and advisories remain unchanged. Exact final source
needs fresh 0F0A independent review, PG15/Redis7/CPython3.15.2 native CI
and Developer Product acceptance. No retained migration, staging, secret
rotation, production or merge is implied by this documentation.

## Control 015 — successor refresh gate (candidate, not merged)

Original /auth/refresh now delegates exclusively to the PostgreSQL session
ledger after a signed SID check, without Redis fallback or SID-less issuance.
The original /auth/logout alias requires a modern SID-backed refresh and
authenticated owner bearer; both bearer guards reject SID-less tokens.
Native CI and independent review on exact successor SHA remain mandatory.


## Control 016 — guard consumer and claim parity repair (candidate)

Access issuance uses integer NumericDate; both bearer pipelines now reject
noninteger access expiration with HTTP 401 and Bearer challenge. Refresh
NumericDate handling is unchanged. Both paths recheck the signed access
predicate after awaited user/session lookup. The delegated service denies
missing/invalid account state and invalid public projections rather than
defaulting to an active account. PostgreSQL remains authority: bearer
admission is not cancellation of a request already admitted before a
concurrent revocation. No claim of atomicity across all business operations.

The existing /users/me and /users/me/stats resolve the authenticated User
directly, then select only its nondeleted Client/Teacher by Person.user_id;
a request query identifier is not authority. Required ORM relations are
loaded explicitly. Private GET/PUT /teachers/{teacher_id} uses the exact
persisted Teacher owner for a teacher account; administrators retain access.
A profile UUID is not a User UUID. Wrong-owner or wrong-role attempts deny
access before mutation, including a forged query parameter. Response schemas
and the existing statistics definitions are preserved.

These are bounded repairs of observed consumer/guard defects; actual native
CI and independent successor review are still required. No retained-data
migration, release, new API endpoint or change to revocation policy.

## Control 017 — bounded bearer principal parity

Both bearer pipelines call the same strict principal validator before
admission: active must be literal True, deleted_at must be present and None,
and UserPublic projection must validate. The ORM guard keeps its ORM return
type; the normalized guard returns the projection. The existing
to_user_public conversion constructs the same four public fields (id, email,
role, active). This is shared principal admission, not complete equivalence
of pipeline implementation or all HTTP response bodies. Early token and
session denial details remain the existing endpoint contracts; role denial
remains 403 and persistence unavailability 503.

The dual-route regression covers malformed/missing/inactive/deleted
principals, ledger and user lookup outages, and a controlled signed-expiry
boundary reached after a real user lookup. The clock substitution is
test-only; it is not a production clock or a concurrency qualification.
Existing signed-session and schema evidence boundaries remain unchanged.
The [IR022 original](https://github.com/mauedgar/ts-execution-transport/blob/55b305ef5cdf76cf4bf5b6cc9d4141a290f38ae2/results/FITFLOW-PR118-IR022-S03-PARITY-REPAIR-20261129-001/ORIGINAL.md)
is preserved. Successor native CI and applicable independent review remain
required.

## Control 017 — teacher private directory boundary

The full private TeacherWithRelations collection GET /teachers/ is
administrator-only. A teacher retains self GET/PUT by persisted profile
ownership and the public catalog GET /teachers/public and public detail.
No change to unrelated operational schedules or public schemas is implied.
This aligns collection authorization with the existing private admin/self
schema boundary and preserves the response shape for administrators.
The collection explicitly loads schedules and their gym_class and teacher
relations. The owner detail/PUT loader obtains the complete projection in
one joined query with result uniquing and populate_existing, preserving
the exact persisted ownership and nondeleted predicates. The diagnostic
run 47227588110 (job 144686030394) established that the previous loader
could leave class_schedules unavailable under lazy="raise" despite its
declared eager options. The joined query avoids a secondary select-in
refresh of the same Teacher identity through schedule.teacher; this
mechanism remains a repair hypothesis; native baseline run 47228624605
(backend job 144689608170) observed 511 passing tests on successor
768035928a70586276e84a8d912f5ad31c68504d, including the nested GET/PUT
regression. This validates the tested behavior, not the internal causal
mechanism or a different candidate.
The original failed runs remain terminal; the positive GET/PUT regression
and its exception diagnostics are retained.

The negative HTTP tests check denied writes before an authorized overwrite,
ignore undeclared ownership/role/state fields, and reject deleted profiles.
The successor strengthens the regression with two synthetic schedules,
exact nested identities and multiplicity on collection and owner GET/PUT,
immediate persisted checks of both denied-write targets, and a fresh
persisted bio read after authorized PUT. The fixture retains bounded
owned-ID cleanup. Native validation of this new test delta remains required. No retained data is used. CRUD update commits before refresh and
response projection; a later failure is not proof of no mutation. The
existing profile deletion and schedule visibility rules are preserved;
no new active-profile or nested-schedule filtering policy is introduced.
The IR024 partial original is preserved separately, not reclassified as
complete. Successor native CI and independent review remain required.

## Control 017 — populated self-profile/statistics regression

The S05 successor adds a disposable PostgreSQL HTTP regression with two
distinct client accounts and two distinct teacher accounts. The client
counters discriminate past and future bookings (2/1 vs 1/0), and teacher
counters discriminate assigned schedules (2 vs 1). An unrelated populated
account identifier cannot select another owner's projection or counters.
Active accounts with soft-deleted profiles and existing dependent rows
must return absent subtypes and zero counters; their peers remain unchanged.
Both self endpoints reject absent and malformed bearer credentials.
Only actual flushed fixture root identities enter the bounded cleanup;
the original cleanup is joined before returning. No counting definition,
authorization policy, schema, production data, or runtime code is changed.
IR027 native partial is preserved; successor validation and independent
review are required.

### IR028 — strengthen the S05 regression oracles

The fixture includes four concrete sessions across three schedules: teacher A
has three sessions on two schedules, teacher B one on one. The extra session
is unreserved; the existing client and teacher counter expectations remain
unchanged. This distinguishes the existing schedule-count definition from
a session-count substitution (ADV01).

Exact flushed booking, schedule and session identities are checked in a fresh
database session before HTTP requests and again after the profile soft-delete
and all HTTP assertions, before cleanup. Owner associations, relevant state
and fixture values must remain intact; all four users remain active and only
the selected A profiles have the specified deletion timestamp (ADV02).
The additional session is included in the existing exact-ID cleanup.
IR028 A001 remains a terminal scoped source PASS with two advisories;
this successor requires exact-subject CI and independent delta review.
No runtime, schema or statistics definition changes are introduced.

## Control 018 — login diagnostic confidentiality regression

The existing API login aliases and browser-delegated durable login return a
fixed public 503 for external lookup failures, never arbitrary exception text.
Unexpected lookup failures retain HTTP 500 with a fixed public detail; login
lookup and uncertain registration diagnostics do not include exception traces.
No session credential is issued when registration is unconfirmed. Synthetic
HTTP regressions distinguish redacted response/log output from exposed error
text, and check no-store on successful API login and refresh and browser refresh.
This is a bounded candidate repair, not evidence of an actual historical leak,
not a change to token/ledger authority, and not a general logging or caching
policy for all routes. Exact candidate validation and independent review remain
required.

Browser-cookie, Redis-registry and API-logout account fixtures reuse the
existing PG15/local-test admission and owned-ID cleanup with terminal join.
An account enters the cleanup write-set only after its INSERT flush succeeds
and before COMMIT, including uncertain COMMIT outcomes. Cleanup checks exact
owned roots and dependents; no retry or derivation of account authority from
email, booking, or a failed INSERT. Redis version/CI-only guards remain.
No new fixture subsystem, retained-data access, or claim of cleanup surviving
abrupt worker termination is introduced.
