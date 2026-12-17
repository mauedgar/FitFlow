"""Disposable PostgreSQL15-only checks for durable session ledger."""
from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta, tzinfo

from jose import jwt

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.core import security
from auth_session_test_helpers import (
    cancel_and_join_http_tasks, cleanup_synthetic_fixture, finish_synthetic_cleanup,
    require_local_test_database, require_postgres15_test_service,
)
from app.core.config import settings
from app.core.enums import UserRole
from app.crud import auth_session as session_ledger
from app.crud.auth_session import (
    fingerprint, is_active, register, revoke, signed_refresh_family, signed_refresh_family_for_replay,
)
from app.db.models.auth_session import AuthSession
from app.db.models.user import User
from app.db.session import AsyncSessionLocal, engine

pytestmark = [pytest.mark.api, pytest.mark.integration, pytest.mark.asyncio]


@pytest.fixture(autouse=True)
def require_disposable_postgres() -> None:
    require_local_test_database()


@pytest.fixture(autouse=True)
async def release_pool() -> AsyncIterator[None]:
    yield
    await engine.dispose()


@pytest.fixture
async def owner() -> AsyncIterator[uuid.UUID]:
    await require_postgres15_test_service()
    owner_id = uuid.uuid4()
    created = False
    try:
        async with AsyncSessionLocal() as db:
            db.add(User(
                id=owner_id, email=f"auth-ledger-{owner_id.hex}@example.com",
                hashed_password=security.get_password_hash("synthetic-only"),
                role=UserRole.client, active=True,
            ))
            await db.flush()
            created = True
            await db.commit()
        yield owner_id
    finally:
        if created:
            await finish_synthetic_cleanup(cleanup_synthetic_fixture(user_ids=(owner_id,)))


def new_login(user: uuid.UUID) -> tuple[str, str]:
    family = str(uuid.uuid4())
    token = security.create_refresh_token({"sub": str(user), "sid": family})
    return family, token


async def test_signed_session_persists_and_revocation_survives_new_engine(
    owner: uuid.UUID,
) -> None:
    sid, token = new_login(owner)
    async with AsyncSessionLocal() as db:
        await register(db, subject=owner, refresh_token=token)
        assert await is_active(db, sid=sid, subject=str(owner), refresh_token=token)
    await engine.dispose()
    async with AsyncSessionLocal() as db:
        assert await is_active(db, sid=sid, subject=str(owner))
        assert await revoke(db, refresh_token=token) == "COMMITTED"
    await engine.dispose()
    async with AsyncSessionLocal() as db:
        assert not await is_active(db, sid=sid, subject=str(owner))
        assert await revoke(db, refresh_token=token) == "ALREADY_COMMITTED"


async def test_family_specific_revoke_keeps_other_login_active(owner: uuid.UUID) -> None:
    sid1, jwt1 = new_login(owner)
    sid2, jwt2 = new_login(owner)
    async with AsyncSessionLocal() as db:
        await register(db, subject=owner, refresh_token=jwt1)
        await register(db, subject=owner, refresh_token=jwt2)
        assert await revoke(db, refresh_token=jwt1) == "COMMITTED"
        assert not await is_active(db, sid=sid1, subject=str(owner))
        assert await is_active(db, sid=sid2, subject=str(owner), refresh_token=jwt2)
        assert not await is_active(db, sid=sid2, subject=str(uuid.uuid4()))
        assert not await is_active(db, sid=sid2, subject=str(owner), refresh_token=jwt1)


async def test_legacy_mismatch_and_rollback_are_fail_closed(owner: uuid.UUID) -> None:
    sid, token = new_login(owner)
    untyped = security.create_refresh_token({"sub": str(owner)})
    assert signed_refresh_family(untyped) is None
    async with AsyncSessionLocal() as db:
        assert await revoke(db, refresh_token=token) == "INVALID"
        assert await revoke(db, refresh_token=untyped) == "INVALID"
        with pytest.raises(ValueError):
            await register(db, subject=uuid.uuid4(), refresh_token=token)
        await register(db, subject=owner, refresh_token=token)
        row = await db.get(AuthSession, uuid.UUID(sid))
        assert row is not None
        row.revoked_at = datetime.now(tz=UTC)
        await db.rollback()
    async with AsyncSessionLocal() as db:
        assert await is_active(db, sid=sid, subject=str(owner))
        assert await revoke(db, refresh_token=token) == "COMMITTED"


async def test_concurrent_exact_refresh_logout_is_serialized_by_postgres(
    owner: uuid.UUID,
) -> None:
    """Two transactions: exactly one durable COMMIT, one idempotent replay."""
    sid, refresh = new_login(owner)
    async with AsyncSessionLocal() as db:
        await register(db, subject=owner, refresh_token=refresh)

    async def revoke_from_new_connection() -> str:
        async with AsyncSessionLocal() as db:
            return await revoke(db, refresh_token=refresh)

    results = await asyncio.gather(
        revoke_from_new_connection(), revoke_from_new_connection(),
    )
    assert sorted(results) == ["ALREADY_COMMITTED", "COMMITTED"]
    async with AsyncSessionLocal() as db:
        assert not await is_active(db, sid=sid, subject=str(owner))


async def test_refresh_exclusive_row_lock_serializes_logout_and_preserves_bearer_reads(
    owner: uuid.UUID,
) -> None:
    """Real PG NOWAIT witnesses a refresh/logout mutual exclusion barrier."""
    sid, signed = new_login(owner)
    async with AsyncSessionLocal() as db:
        await register(db, subject=owner, refresh_token=signed)

    async with AsyncSessionLocal() as minting:
        assert await is_active(
            minting, sid=sid, subject=str(owner),
            refresh_token=signed, for_update=True,
        )
        async with AsyncSessionLocal() as normal_bearer:
            assert await is_active(normal_bearer, sid=sid, subject=str(owner))
            await normal_bearer.rollback()
        async with AsyncSessionLocal() as competing_logout:
            with pytest.raises(DBAPIError) as blocked:
                await competing_logout.scalar(
                    select(AuthSession)
                    .where(AuthSession.id == uuid.UUID(sid))
                    .with_for_update(nowait=True)
                )
            assert getattr(blocked.value.orig, "sqlstate", None) == "55P03"
            await competing_logout.rollback()
        await minting.rollback()

    async with AsyncSessionLocal() as db:
        assert await revoke(db, refresh_token=signed) == "COMMITTED"
        assert not await is_active(
            db, sid=sid, subject=str(owner),
            refresh_token=signed, for_update=True,
        )


async def test_expired_refresh_replays_only_an_already_revoked_exact_family(
    owner: uuid.UUID,
) -> None:
    """No expired token can perform a first revoke, even if signed correctly."""
    expired = datetime.now(tz=UTC) - timedelta(seconds=60)
    replay_sid, active_sid = uuid.uuid4(), uuid.uuid4()
    def signed(sid: uuid.UUID) -> str:
        return jwt.encode(
            {"sub": str(owner), "sid": str(sid), "token_use": "refresh",
             "exp": int(expired.timestamp())},
            settings.SECRET_KEY, algorithm=settings.ALGORITHM,
        )
    replay_token, active_token = signed(replay_sid), signed(active_sid)
    async with AsyncSessionLocal() as db:
        db.add_all([
            AuthSession(id=replay_sid, user_id=owner,
                        refresh_digest=fingerprint(replay_token),
                        expires_at=expired, revoked_at=expired),
            AuthSession(id=active_sid, user_id=owner,
                        refresh_digest=fingerprint(active_token),
                        expires_at=expired),
        ])
        await db.commit()
    async with AsyncSessionLocal() as db:
        assert await revoke(db, refresh_token=replay_token) == "ALREADY_COMMITTED"
        assert await revoke(db, refresh_token=active_token) == "INVALID"
        forged = jwt.encode(
            {"sub": str(uuid.uuid4()), "sid": str(replay_sid),
             "token_use": "refresh", "exp": int(expired.timestamp())},
            settings.SECRET_KEY, algorithm=settings.ALGORITHM,
        )
        assert await revoke(db, refresh_token=forged) == "INVALID"
        assert await is_active(db, sid=str(active_sid), subject=str(owner)) is False
        row = await db.get(AuthSession, active_sid)
        assert row is not None and row.revoked_at is None


async def test_durable_parsers_reject_untyped_and_noncanonical_signed_claims(owner: uuid.UUID) -> None:
    sid, good = new_login(owner)
    live = int((datetime.now(tz=UTC) + timedelta(minutes=5)).timestamp())
    # UUID accepts brace-wrapped text, but the durable contract does not.
    for claims in (
        {"sub": str(owner), "sid": sid, "exp": live},
        {"sub": "{" + str(owner) + "}", "sid": sid, "token_use": "refresh", "exp": live},
    ):
        bad = jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
        assert signed_refresh_family(bad) is None
        assert signed_refresh_family_for_replay(bad) is None
        async with AsyncSessionLocal() as db:
            with pytest.raises(ValueError):
                await register(db, subject=owner, refresh_token=bad)
            assert await revoke(db, refresh_token=bad) == "INVALID"
    async with AsyncSessionLocal() as db:
        await register(db, subject=owner, refresh_token=good)
        assert not await is_active(db, sid=sid, subject="{" + str(owner) + "}")
        assert await is_active(db, sid=sid, subject=str(owner), refresh_token=good)
        row = await db.get(AuthSession, uuid.UUID(sid))
        assert row is not None
        row.refresh_digest = "ñ" * 64
        await db.flush()
        assert not await is_active(db, sid=sid, subject=str(owner), refresh_token=good)
        assert not await is_active(db, sid=sid, subject=str(owner))
        await db.rollback()
        assert await revoke(db, refresh_token=good) == "COMMITTED"


@pytest.mark.parametrize("exp", [float("nan"), float("inf"), -float("inf"), 10 ** 1000, 10 ** 30, True])
async def test_durable_expiry_claims_fail_closed(exp: object) -> None:
    signed = jwt.encode(
        {"sub": str(uuid.uuid4()), "sid": str(uuid.uuid4()), "token_use": "refresh", "exp": exp},
        settings.SECRET_KEY, algorithm=settings.ALGORITHM,
    )
    assert security.signed_expiry_datetime(exp) is None
    assert signed_refresh_family(signed) is None
    assert signed_refresh_family_for_replay(signed) is None


async def test_refresh_rechecks_signed_expiry_after_real_row_lock_wait(
    owner: uuid.UUID, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Witness the exact PG blocker, then advance only the decision clocks."""
    sid = uuid.uuid4()
    now = datetime.now(tz=UTC)
    expiry = (now + timedelta(minutes=5)).replace(microsecond=0)
    pg_expiry = now + timedelta(minutes=10)
    signed = jwt.encode(
        {"sub": str(owner), "sid": str(sid), "token_use": "refresh",
         "exp": int(expiry.timestamp())},
        settings.SECRET_KEY, algorithm=settings.ALGORITHM,
    )
    digest = fingerprint(signed)
    async with AsyncSessionLocal() as db:
        db.add(AuthSession(
            id=sid, user_id=owner, refresh_digest=digest, expires_at=pg_expiry,
        ))
        await db.commit()
        assert await is_active(db, sid=str(sid), subject=str(owner), refresh_token=signed)

    started: asyncio.Future[int] = asyncio.get_running_loop().create_future()

    async def refresh_waiter() -> bool:
        async with AsyncSessionLocal() as db:
            pid = await db.scalar(text("SELECT pg_backend_pid()"))
            assert isinstance(pid, int)
            started.set_result(pid)
            return await is_active(
                db, sid=str(sid), subject=str(owner),
                refresh_token=signed, for_update=True,
            )

    class AtExpiry(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> datetime:
            return expiry.astimezone(tz) if tz is not None else expiry.replace(tzinfo=None)

    async with AsyncSessionLocal() as holder:
        holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
        assert isinstance(holder_pid, int)
        locked = await holder.scalar(
            select(AuthSession).where(AuthSession.id == sid).with_for_update()
        )
        assert locked is not None and locked.user_id == owner
        waiter = asyncio.create_task(refresh_waiter())
        try:
            async with asyncio.timeout(8):
                waiter_pid = await asyncio.shield(started)
                assert waiter_pid != holder_pid
                while True:
                    assert not waiter.done(), "refresh must be blocked by the exact row holder"
                    blockers = await holder.scalar(
                        text("SELECT pg_blocking_pids(CAST(:pid AS integer))"),
                        {"pid": waiter_pid},
                    )
                    if holder_pid in blockers:
                        break
                    await asyncio.sleep(0.01)
            # Initial signed validation has already reached the real locked SELECT.
            # JOSE's real clock remains live, but both Product expiry predicates
            # now observe the signed boundary; the persisted family is still live.
            with monkeypatch.context() as clock:
                clock.setattr(security, "datetime", AtExpiry)
                clock.setattr(session_ledger, "datetime", AtExpiry)
                await holder.rollback()
                async with asyncio.timeout(8):
                    assert await asyncio.shield(waiter) is False
        finally:
            try:
                if holder.in_transaction():
                    await holder.rollback()
            finally:
                await cancel_and_join_http_tasks((waiter,))

    async with AsyncSessionLocal() as db:
        row = await db.get(AuthSession, sid)
        assert row is not None and row.user_id == owner
        assert row.expires_at == pg_expiry and row.expires_at > expiry
        assert row.refresh_digest == digest and row.revoked_at is None
        assert await is_active(db, sid=str(sid), subject=str(owner), refresh_token=signed)
