---
document_id: FF-ISSUE108-F01-BROWSER-COOKIE-20261119-001
status: candidate_not_accepted
issue: 108
baseline: develop@276481de41f6829e8dd7beed79127e13237b5dcb
integration: false
---

# Browser authentication and CSRF: current PR118 candidate

This document supersedes earlier phase-specific statements that said the
frontend had not adopted cookies or /auth/token still issued new SID-less
credentials. PR118 is an UNMERGED SOURCE CANDIDATE, not deployed or accepted.

The SPA calls POST /auth/browser/token. Refresh lives in a host-only HttpOnly
SameSite=Lax cookie scoped to /api/v1/auth/browser, Secure outside explicit
test/development. JS receives access and a cookie-specific HMAC CSRF token,
never the refresh bearer. Access JWT remains in React memory and is
rehydrated by GET /auth/browser/session after PostgreSQL SID verification.
The browser no longer accepts, decodes or restores historical SID-less
access saved in localStorage: it discards that key unconditionally. The
frontend login contract requires both a modern access bearer and cookie-bound
CSRF; only in-memory access is accepted. API legacy credential handling
remains an independent backend cutover gate, not silently claimed complete.

Mutation POSTs /auth/browser/refresh and /auth/browser/logout require exact
allowlisted first-party Origin plus X-CSRF-Token; login requires Origin.
Credential-bearing GET /auth/browser/session and GET /auth/browser/logout-proof
require allowed Origin for cross-origin requests; for same-origin script GETs
without Origin, Fetch Metadata must confirm same-origin non-navigation.
Untrusted/absent origins without acceptable Fetch Metadata fail closed.
GET /auth/browser/logout-proof recovers ONLY the same-cookie HMAC proof for
idempotent retry after a lost logout ACK. It does not mint bearer or attest
revocation, and uses no-store. Logout returns HTTP204 and clears the cookie
ONLY after PG commit or verified exact replay; unconfirmed result is 503.
A browser login with an existing signed refresh cookie is rejected with 409
until logout clears it, even if PG already committed revocation but its ACK
was lost. This prevents overwriting an unreconciled session family's proof.

Cross-tab browser login/refresh/logout operations use one Web Lock; an
unsupported browser fails closed rather than silently racing the shared
cookie. Storage events send no JWT, refresh, CSRF or secrets; other tabs
invalidate stale access and rehydrate only from the authoritative cookie.
Unconfirmed logout blocks login and offers retry. Every retry retrieves the
current cookie proof and posts logout in the same cross-tab Web Lock, never
reusing a stale CSRF from another tab. If GET logout-proof returns 401 because
the signed cookie is unavailable or expired, the UI records
expired-unconfirmed, clears pending and CSRF markers across tabs and permits
a new credentialed login. This does NOT assert a PostgreSQL COMMIT or claim
that an earlier access token was revoked: such a token remains valid only
until its original signed expiration if its old ledger family is active.
POST failure/uncertain revocation remains pending rather than inventing
a 204. Transient refresh failures retain bounded retry/generation guards.
These guarantees require actual final-head browser and disposable HTTP
negative tests, and independent review; initial IR001 found 2 frontend
findings/2 advisories on the historical fd376... HEAD.

Current /auth/token new issuance is durable SID-backed. The current HTTP
refresh endpoints reject signed SID-less refresh even if Redis retains an
old registration; no SID-less access can be minted or refreshed by them.
The strict modern bearer gate also rejects historically issued SID-less
and untyped access tokens even before their signed expiry. These artifacts
cannot be retroactively assigned a family; reauthentication is required.
Historically issued tokens might remain cryptographically signed until exp,
but that is not a claim of present endpoint acceptance or family revocation.

Deployment STOP: retained PG migration NOT_RUN, no staging/prod activation,
no assumed cross-site SameSite=None fallback, CORS/HTTPS topology not
qualified, no secret rotation, no 0F0A final independent acceptance yet.

## Control 015 — Backend refresh cutover (candidate)

The /auth/refresh compatibility URL now authorizes only signed, typed,
PG-registered refresh tokens with sid; legacy untyped and typed SID-less
refresh never issue new access, even if a historical Redis entry exists.
The original /auth/logout alias and signed SID-less bearer gates have also
cut over to PostgreSQL SID-only authority. No token lifetime extension.

## Control 015 — historical logout alias cutover (candidate, not merged)

POST /auth/logout now rejects SID-less refresh even if Redis registration
existed. It requires a signed modern refresh family and the current access
subject owner, then revokes the exact PostgreSQL row. After committed
revocation, a lost ACK can be reconciled by /auth/session/logout without an
access bearer. Strict signed SID-bearing access guards are already implemented in this
candidate; signed SID-less bearer is rejected, not an open compatibility path.

## Control 015 — strict modern bearer gate (candidate, not accepted)

Both `get_current_user` and `get_user_from_token` require signed,
typed access JWTs containing a canonical UUID subject, canonical UUID4 SID
and declared role; every request checks the SID against the live
PostgreSQL family before loading user. Signed old SID-less or untyped tokens
and email-subject tokens are invalid even before expiry. The old browser
localStorage compatibility path was already retired. Ten real HTTP test
domains now register synthetic PG sessions with signed refresh digest using
a disposable test-only helper (no Product TESTING bypass). All user/domain
claims and signing still flow through standard Product paths.
Native CI and complete independent review on frozen candidate are required.

## Control 015 — IR003 source repairs (candidate, not accepted)

- A delayed successful login response is bound to the auth generation at
  dispatch; if another tab reports a later logout, its HTTP 200 cannot
  re-establish React identity or navigate to a protected page.
- Browser refresh takes the exclusive cookie Web Lock *before* acquiring
  the current cookie-bound CSRF proof. It no longer sends a proof captured
  before waiting for another tab's cookie transition.
- AdminSessionGate uses only the current in-memory bearer for 401 matching,
  never a historical localStorage credential.
- The browser regression suite adds a held successful login delivery and
  a queued refresh after a concurrent signed cookie replacement.
- A refresh JWT may be signature-verified beyond expiry solely as a key to
  verify exact *already committed* PostgreSQL logout replay, with owner,
  SID and constant-time refresh digest match. Expired credentials still
  cannot revoke active families, mint access or authenticate.

## Control 015 — IR004 security profile and fixture repairs (candidate)

Missing ENV defaults to fail-closed production (DEBUG false). Any unknown
profile denies startup. Staging and production require explicit HTTPS
credential origins with nonlocal hostnames; staging still requires Redis.
Explicit development/test profiles can use non-Secure cookies only with
loopback CORS origins. The cancellation and P0 security suites now invoke
the same localhost + fitflow_test + ENV=test + TESTING guard before any
synthetic INSERT, including no-auth tests. CI and new independent review
must revalidate this candidate before Product acceptance.

## Control 015 — IR004 bounded browser Web Lock (candidate)

The exclusive cookie mutation Web Lock requests cooperative cancellation
after a total 12-second budget including queue acquisition and network
work. Each login, refresh and signed logout operation propagates the
AbortSignal into its Axios requests. The browser releases an already
acquired lock only when its callback settles; abort is not a guaranteed
hard hold-time bound. Never release it early while a late cookie-writing
callback remains active. An aborted logout remains unconfirmed in UI.
Legacy logoutBrowserSession accepts its old argument but ignores that
stale proof and delegates to the exact cookie proof read under the lock.
A signed two-tab Playwright regression intentionally stalls the proof
GET and checks that another tab regains login responsiveness. Review and
exact-head CI are required; this is not a guarantee against a backend
commit whose HTTP ACK was lost.

## IR006 S04 candidate repair — local and shared epoch barriers

An accepted same-tab logout increments the auth generation synchronously
before clearing memory and initiating durable cookie logout. An in-flight
refresh cannot repopulate Axios bearer or React auth state after logout,
even if its HTTP 200 arrives before the exact PostgreSQL revoke ACK.
A repeated same-tab logout joins the original retry and does not bump the
generation again.

All asynchronous browser restore and refresh responses now compare the
current shared localStorage auth epoch at acceptance time rather than rely
only on delivery of storage events. LoginPage also rejects a late login
response after that shared epoch changes. This does not claim that
localStorage is a security token; it is a nonsecret invalidation marker.
A real Playwright signed refresh response is held across a same-tab logout
to exercise these boundaries. CI/independent review on the new SHA required.



## IR006 S02 — Signed expired-cookie boundary and final user lookup

The browser login gate rejects any still-present *signed* modern refresh
family cookie, even when its JWT has passed its signed expiry. Such a cookie
is still useful as an identity for an exact lost-ACK reconciliation, but
it is never proof of a PostgreSQL revocation. The server returns HTTP409
without Set-Cookie or new PG session issuance. Normal browsers remove
expired cookies according to Max-Age; a test forces an anomalously retained
cookie and proves that a subsequent login requires it to be discarded
first. No product path calls this a confirmed logout. Invalidly signed
cookies are not considered replay proof.

The bearer guard also maps a PostgreSQL failure during its final user
lookup to the same HTTP503 persistence-unavailable contract as an error
during the SID ledger lookup. Both cases have dedicated negative HTTP tests.

## FitFlow C015 — IR008 monotonic cross-tab logout receipt (candidate)

- A `logout-pending` signal carries a random nonsecret operation UUID.
  A surviving or reloaded tab retains the same operation identity locally
  while attempting to revoke the shared signed HttpOnly cookie.
- A real HTTP 204 from PostgreSQL is the only source of a
  `fitflow_logout_confirmed_operation` marker. It is recorded inside
  the exclusive browser cookie Web Lock before releasing it, so a queued
  peer receiving proof GET 401 cannot downgrade the same confirmed logout.
- Missing or expired cookie without a matching 204 marker is still
  `expired-unconfirmed`, never a manufactured server ACK. Other operation
  IDs cannot settle the pending operation or erase newer login state.
- Browser E2E holds the origin 204 while a surviving peer queues on
  the Web Lock and checks the old signed bearer is really revoked.
  The separate single-tab test preserves missing-cookie/no-ACK behavior.
- Authenticated missing, deleted and inactive user principals uniformly
  return HTTP 401 with Bearer challenge, while registered SID ledger
  or final user database outages remain HTTP 503 without exception leaks.
- These are candidate semantics pending exact-HEAD CI and a new
  independent review; this document does not accept the Product.

## Current PR118 candidate behavior (supersedes older stage notes)

| HTTP route | Accepted credential | Security authority | Returned credential |
|---|---|---|---|
| POST /auth/token, /auth/session/token | Password plus live User | PostgreSQL AuthSession COMMIT | Typed SID access + refresh |
| POST /auth/refresh, /auth/session/refresh | Signed typed SID refresh | PostgreSQL registered active SID + exact digest | Typed SID access only |
| POST /auth/logout | Signed typed SID refresh + owner access | PostgreSQL exact family COMMIT | 204 after COMMIT/replay |
| POST /auth/session/logout | Signed typed SID refresh | PostgreSQL exact family COMMIT/replay | 204 after confirmed result |
| POST /auth/browser/token | Password and allowed Origin | PostgreSQL + HttpOnly signed cookie | In-memory access + CSRF, no refresh JSON |
| GET /auth/browser/session | Signed cookie and allowed Origin | PostgreSQL live family | In-memory access + CSRF |
| POST /auth/browser/refresh | Cookie plus Origin and CSRF | PostgreSQL live family under row lock | In-memory access + CSRF |
| POST /auth/browser/logout | Cookie plus Origin and CSRF | PostgreSQL COMMIT/replay | Cookie cleared only after actual 204 |

The current bearer guards reject historical signed SID-less or untyped
access tokens. Old Redis registration keys are not an HTTP refresh
fallback. All these statements describe **candidate code**, not an accepted
merge, deployed behavior or proof independent of actual tests.


## FitFlow C016 — IR011 P1 operation identity and cooperative lock (candidate)

A tab with a pending local operation does not replace it or advance its
generation on a peer's distinct or duplicate pending signal. A peer's
unconfirmed proof-loss signal cannot interrupt an original in-flight
logout or downgrade an exact locally observed 204 for a different
operation. Only the original operation's real 204 enters confirmed
history; another operation may separately terminate expired-unconfirmed.
When no local pending identity exists, a reloaded tab can adopt the
current shared pending operation for the existing cookie-proof recovery.
A fresh logout prefers the already-shared pending ID; concurrent
independent IDs are not treated as proof of the same server family.
A login checks the actual shared pending epoch inside the cookie lock
before any browser login POST. A proof-loss notification is published
only while its own pending epoch remains current, never overwriting a
distinct pending operation.

The new browser regressions hold a real PostgreSQL logout HTTP204 across
controlled peer-operation signals and assert exact receipt correlation
and independent unconfirmed convergence; a separate noncooperative
callback ignores abort to demonstrate that the subsequent Web Lock
writer cannot enter until the original settles. The existing cooperative
stalled-network test is retained. These are candidate tests, not claims
of deployment or independent review. A historical receipt is retained
only within the existing bounded 128-operation history; no indefinite
confirmation retention or provider-enforced callback deadline is claimed.

## IR034 F01/F02 — exact-family authorization of pending logout (candidate)

This successor supersedes earlier statements that recovery can act on the
current cookie without binding it to the originating intent. A pending
operation carries the canonical nonsecret signed SID from the local accepted
access JWT; peers adopt only the existing shared pending operation and its
SID. Storage holds operation/SID identifiers, never JWT or CSRF proof. A
historical pending marker without binding cannot acquire authority by
reading the current cookie. GET /auth/browser/logout-proof returns the
verified signed cookie SID alongside HMAC proof, not an access token
or revocation receipt. Within the exclusive Web Lock the provider checks
current local operation, generation, shared pending identity and known
confirmation before acquiring proof and again before POST. A mismatch,
superseded operation or known receipt cannot cause another revocation POST.
Actual cookie/CSRF binding still applies at the server. Only observed 204
can write a new confirmation; a known prior receipt may settle locally.
Unbound or mismatched operations settle unconfirmed, not as new ACKs.
The compatibility entry requires the same exact-family arguments. Malformed
non-ASCII CSRF is rejected with controlled HTTP403 before mutation.
Regression sources cover a genuine prior peer 204 followed by a replacement
family and missed storage events, and a controlled direct API rotation with
unchanged old pending epoch but a different signed SID. The replacement
family remains authorized and no new logout POST is permitted. The raw
non-ASCII header tests cover refresh and logout. No actual CI or independent
successor review is claimed by this source preparation. No change to
PostgreSQL ledger authority, retained operations or deployment policy.

## IR034 A01–A03 — bounded regression and denial policy (candidate)

The affected auth, booking and synthetic domain fixtures record exact owned
roots only after successful flush, before COMMIT. Teardown covers setup and
test failures and joins the existing scoped cleanup helper. An actual committed
synthetic row followed by a simulated lost acknowledgment exercises cleanup
and independent postcondition reads. The formerly seed-only domain fixtures
now have per-test cleanup; the weekly empty-window oracle checks its actual
precondition, and the extra historical session has its own exact cleanup.
This is not a global database reset or proof of isolation of unrelated tests.
The existing local disposable PostgreSQL 15 guard remains required.

Explicit controlled denials raised by the auth router and browser-session
guards carry Cache-Control: no-store, preserving status, detail and challenge
headers. Negative HTTP oracles cover origin, CSRF (including non-ASCII),
missing refresh cookie, conflict, unavailable persistence and login failure.
Framework-generated validation errors, dependency-level denials outside these
handlers and infrastructure errors are not certified by this bounded policy.
All changes remain subject to exact-candidate validation and independent
composition; no historical partial verdict is converted into PASS.

## IR035 A01 and affected refresh context (candidate)

The terminal unconfirmed UI describes the original operation, not the absence
of all cookies. A replacement cookie can remain valid and block new login
with 409. The UI offers a user-initiated full-page check of the current
session through the existing root restoration path; it does not authorize
another logout or promise immediate successful credentialed login. No new
logout state, storage marker, credential transport or server API is introduced.
The replacement-cookie regression now exercises actual 409 and explicit
recovery, retaining the zero-recovery-POST/live-family assertions.

Background refresh additionally compares the accepted mounted SID, subject
and role with the returned access claims after existing generation/epoch
checks. An unchanged epoch alone cannot authorize a replacement identity.
Mismatch or invalid returned claims fences the local generation, clears
bearer/CSRF and query cache, and leaves the actual cookie untouched; no logout
POST, broadcast, or receipt is fabricated. Explicit session restoration is a
separate existing route. A controlled direct API rotation to a different
synthetic account with unchanged epoch exercises the actual refresh response
and proves local rejection and live replacement family if the test passes.
This is not a claim that ordinary browser traffic reaches that interleaving.
These are source candidate changes, not new CI or independent acceptance.

### Residual role landing and local identity retirement (IR036)

An accepted FRONT_DESK login and explicit root recovery of a FRONT_DESK cookie
land at the existing `/front-desk` route. ADMIN retains `/admin` and
CLIENT/TRAINER retain `/home`; existing route guards and backend authorization
are unchanged. A deterministic component test exercises all four destinations
with synthetic hook boundaries; it does not establish a backend-signed FRONT_DESK
fixture or replace actual browser authorization evidence.

A mounted refresh that receives HTTP 401 after the current generation/epoch
checks retires the local generation, clears the in-memory bearer/CSRF/header and
query cache, and does not broadcast a logout or record an ACK. A newly accepted
login retires the previous cache before adopting the bearer; the provider's
myBookings query key includes the local generation. Same-family refresh success
does not change the generation. This is local cache/identity fencing, not
cancellation or rollback of a server mutation already dispatched. The disposable
signed-browser regression observes actual proof 401, generation retirement, no
logout POST/false receipt and a subsequent different-account login on the same
mounted provider. It does not independently certify late FrontDesk mutation
callbacks, all private consumers or public projection policy.

### Approved residual projection boundary (Control004, 2026-12-15)

The legacy path `/memberships/client/{client_id}/public` keeps its URL and DTO,
but now requires an authenticated administrator or the client whose persisted
profile belongs to the authenticated user. UUID possession alone grants no
access. Staff continue using the existing authorized Front Desk operations;
this route does not grant them arbitrary membership history. Successful
membership history responses are no-store.

Full operational class listing requires ADMIN. Operational schedule listing
and detail require ADMIN or FRONT_DESK; existing write guards are unchanged.
The anonymous class catalogue uses `/gym-classes/public` with active compact
class data; inactive class detail is not public. Existing public schedule
projections and next-session aggregates retain their prior boundary. The UI
catalogue consumes the compact list and loads details separately. No broad
router or domain redesign, no new endpoints or data migrations.

Front Desk private query keys include the principal and local session
generation. The component remounts when the generation changes; it fences
network dispatch and late success/error callbacks by mounted state,
generation and shared epoch. This does not undo a previously dispatched
server mutation or claim that it committed or failed. The existing lookup
intent guard remains independent of the auth fence.

The existing CI-only disposable browser fixture is extended with FRONT_DESK,
one active schedule, membership and inactive class; the new browser witness
checks signed front-desk login/root restoration, denial of admin route,
guest/non-owner/role denials and positive compact/authorized projections.
The tests are evidence only after execution on the exact candidate; no
retained database permission, acceptance or production change.

### Residual booking callback fence

The public schedule reservation component captures its rendered session
generation and shared epoch when the user requests a booking. Before dispatch
and on both completion paths, the mounted component, generation and shared
epoch must still match. A stale completion does not navigate, toast, close the
modal or invalidate queries; a current success invalidates the exact
myBookings generation and the existing public class query. The client payload
and server authorization are unchanged. This does not cancel, replay or
reverse a booking already sent to the server. The deterministic regression
executes the actual transpiled component with controlled hooks, testing a
current response and stale epoch, generation and unmount paths; runtime
evidence remains subject to validation on the exact successor.

### Operational projection regression repair candidate

The first signed-browser validation of the composed successor stopped at an
ADMIN operational GET returning HTTP 500. The original assertion did not
identify the route; no server traceback was available. Source inspection
identified a concrete mismatch: the class summary with include_schedules=false
still traversed nested schedules and unloaded teacher relations. The summary
now explicitly sets class_schedules=null and retains its authorized operational
metadata. The operational schedule list always loads the relations required by
its existing DTO, including on the default request; the legacy
include_relations parameter is retained for compatibility. These changes do not
modify public projections, permission guards, database state or write behavior.

The next signed test identifies each failing path without dumping response
bodies or credentials, asserts no-store and nonvacuous populated class and
schedule projections, and tests the default operational schedule request.
This is a source repair candidate; the exact original failed endpoint remains
unconfirmed until competent runtime evidence. No claim of success is made for
other optional relation-loading variants.

### IR037 residual projection and populated ownership witness (prepared)

The exact IR037 original identifies the optional operational catalogue's
second implicit 100-row limit although the first query admits 200, and
requires checking nested teacher hydration and nullable allowed_plan.
Its membership advisory concerns the depth of the existing negative oracle,
not a demonstrated authorization bypass. The synthetic-only fixture now
prepares a second real client with a different populated plan, and a distinct
filtered 200-class population with assigned/unassigned teachers, null/non-null
plan and empty schedule relations. Tests cover reciprocal owner denial,
owner/admin positive histories, staff denial, optional pages 101/200,
nonzero offset, empty page and matching operational detail. The earlier
fixture and tests are retained.

The composed candidate preserves the original filtered root query, ordering
and pagination and removes the second root query and its implicit 100-row
limit. Optional operational schedule projection requests nested teacher
hydration from the same selected roots; detail and existing schedule-enabled
create/update readback use the matching relation loader. The nested
operational allowed_plan field is required in the response but permits null,
as the persisted model and existing schedule DTO do. No invented restriction,
schema migration, permission or public projection change. The existing
default summary continues to omit class_schedules. The prior filters and
ordering are preserved, not a certification of every unrelated pagination
variant. The expanded fixture and regressions require native validation on
this exact successor. No real account/data use or retained DB execution.
