"""记录并汇总大模型调用次数。统计失败不能影响原来的 AI 功能。"""

from __future__ import annotations

import functools
import logging
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app import models
from app.database import SessionLocal

logger = logging.getLogger(__name__)

AI_FEATURES: tuple[tuple[str, str], ...] = (
    ("vision_extract", "识别看图"),
    ("entry_chat", "对话录入"),
    ("tag_suggest", "知识点推荐"),
    ("question_analysis", "题目解析"),
    ("practice_generate", "任务出题"),
    ("weakness", "学情分析"),
    ("lesson", "知识点讲解"),
    ("quiz_generate", "小测出题"),
    ("quiz_grade", "小测批改"),
)

FEATURE_LABELS = dict(AI_FEATURES)


@dataclass(frozen=True)
class AiActor:
    id: int | None
    username: str | None
    organization_id: int | None


_actor: ContextVar[AiActor | None] = ContextVar("ai_usage_actor", default=None)


def current_ai_actor() -> AiActor | None:
    return _actor.get()


def bind_ai_actor(user) -> None:
    if user is None:
        _actor.set(None)
        return
    _actor.set(
        AiActor(
            id=getattr(user, "id", None),
            username=getattr(user, "username", None),
            organization_id=getattr(user, "organization_id", None),
        )
    )


def record_ai_usage(
    *,
    feature: str,
    model: str | None,
    ok: bool,
    units: int = 1,
    actor: AiActor | None = None,
) -> None:
    who = actor if actor is not None else _actor.get()
    db = SessionLocal()
    try:
        db.add(
            models.AiUsageEvent(
                actor_id=who.id if who else None,
                actor_username=who.username if who else None,
                organization_id=who.organization_id if who else None,
                feature=feature,
                model=(model or None),
                ok=ok,
                units=max(int(units or 1), 1),
                created_at=datetime.utcnow(),
            )
        )
        db.commit()
    except Exception:
        logger.exception("记录 AI 使用量失败 feature=%s", feature)
        db.rollback()
    finally:
        db.close()


def _units_from(kwargs: dict[str, Any], units_arg: str | None) -> int:
    if not units_arg:
        return 1
    raw = kwargs.get(units_arg)
    if isinstance(raw, (list, tuple)):
        return max(len(raw), 1)
    try:
        return max(int(raw or 1), 1)
    except (TypeError, ValueError):
        return 1


def _model_from_result(result: Any, model_index: int | None) -> str | None:
    if model_index is None:
        model = getattr(result, "model", None)
        return str(model) if model else None
    if isinstance(result, tuple) and -len(result) <= model_index < len(result):
        value = result[model_index]
        return value if isinstance(value, str) and value.strip() else None
    return None


def tracks_ai(feature: str, *, units_arg: str | None = None, model_index: int | None = -1):
    """包在会请求大模型的函数外面。成功和失败各记一次。"""

    def decorator(fn):
        @functools.wraps(fn)
        async def wrapper(*args, **kwargs):
            units = _units_from(kwargs, units_arg)
            try:
                result = await fn(*args, **kwargs)
            except Exception:
                record_ai_usage(feature=feature, model=None, ok=False, units=units)
                raise
            record_ai_usage(
                feature=feature,
                model=_model_from_result(result, model_index),
                ok=True,
                units=units,
            )
            return result

        return wrapper

    return decorator


SHANGHAI = timezone(timedelta(hours=8))
DAY_SPAN = 14
WEEK_SPAN = 8
_WEEKDAY = "一二三四五六日"


def _window_start(grain: str) -> datetime | None:
    now = datetime.now(SHANGHAI)
    if grain == "day":
        start_day = now.date() - timedelta(days=DAY_SPAN - 1)
    elif grain == "week":
        monday = now.date() - timedelta(days=now.weekday())
        start_day = monday - timedelta(weeks=WEEK_SPAN - 1)
    else:
        return None
    local = datetime.combine(start_day, datetime.min.time(), SHANGHAI)
    return local.astimezone(timezone.utc).replace(tzinfo=None)


def _scope_filters(grain: str, actor_username: str | None) -> list:
    filters = []
    start = _window_start(grain)
    if start is not None:
        filters.append(models.AiUsageEvent.created_at >= start)
    name = (actor_username or "").strip()
    if name:
        filters.append(models.AiUsageEvent.actor_username.ilike(f"%{name}%"))
    return filters


def _feature_stats(db: Session, filters: list) -> list[dict[str, Any]]:
    ok_sum = func.coalesce(func.sum(case((models.AiUsageEvent.ok.is_(True), 1), else_=0)), 0)
    stmt = select(
        models.AiUsageEvent.feature,
        func.count(),
        ok_sum,
        func.coalesce(func.sum(models.AiUsageEvent.units), 0),
    )
    if filters:
        stmt = stmt.where(*filters)
    rows = db.execute(stmt.group_by(models.AiUsageEvent.feature)).all()
    by_code = {
        feature: {"calls": int(calls or 0), "ok_count": int(ok_count or 0), "units": int(units or 0)}
        for feature, calls, ok_count, units in rows
    }
    items = []
    for code, label in AI_FEATURES:
        stat = by_code.get(code, {"calls": 0, "ok_count": 0, "units": 0})
        calls = stat["calls"]
        ok_count = stat["ok_count"]
        items.append(
            {
                "feature": code,
                "label": label,
                "calls": calls,
                "ok_count": ok_count,
                "failed_count": max(calls - ok_count, 0),
                "units": stat["units"],
            }
        )
    for code, stat in by_code.items():
        if code in FEATURE_LABELS:
            continue
        calls = stat["calls"]
        ok_count = stat["ok_count"]
        items.append(
            {
                "feature": code,
                "label": code,
                "calls": calls,
                "ok_count": ok_count,
                "failed_count": max(calls - ok_count, 0),
                "units": stat["units"],
            }
        )
    return items


def _bucket_slots(grain: str) -> list[tuple[str, str]]:
    now = datetime.now(SHANGHAI).date()
    if grain == "day":
        days = [now - timedelta(days=offset) for offset in range(DAY_SPAN)]
        return [(item.isoformat(), f"{item.month}月{item.day}日 周{_WEEKDAY[item.weekday()]}") for item in days]
    if grain == "week":
        monday = now - timedelta(days=now.weekday())
        slots = []
        for offset in range(WEEK_SPAN):
            start = monday - timedelta(weeks=offset)
            end = start + timedelta(days=6)
            slots.append((start.isoformat(), f"{start.month}月{start.day}日 – {end.month}月{end.day}日"))
        return slots
    return []


def _buckets(db: Session, grain: str, filters: list) -> list[dict[str, Any]]:
    slots = _bucket_slots(grain)
    if not slots:
        return []
    local_ts = func.timezone("Asia/Shanghai", func.timezone("UTC", models.AiUsageEvent.created_at))
    if grain == "week":
        bucket = func.to_char(func.date_trunc("week", local_ts), "YYYY-MM-DD")
    else:
        bucket = func.to_char(local_ts, "YYYY-MM-DD")
    ok_sum = func.coalesce(func.sum(case((models.AiUsageEvent.ok.is_(True), 1), else_=0)), 0)
    stmt = select(bucket, func.count(), ok_sum)
    if filters:
        stmt = stmt.where(*filters)
    rows = db.execute(stmt.group_by(bucket)).all()
    found = {key: (int(calls or 0), int(ok_count or 0)) for key, calls, ok_count in rows}
    items = []
    for key, label in slots:
        calls, ok_count = found.get(key, (0, 0))
        items.append(
            {
                "key": key,
                "label": label,
                "calls": calls,
                "ok_count": ok_count,
                "failed_count": max(calls - ok_count, 0),
            }
        )
    return items


def _ranking(db: Session, grain: str) -> list[dict[str, Any]]:
    filters = _scope_filters(grain, None)
    ok_sum = func.coalesce(func.sum(case((models.AiUsageEvent.ok.is_(True), 1), else_=0)), 0)
    stmt = select(models.AiUsageEvent.actor_username, func.count(), ok_sum)
    if filters:
        stmt = stmt.where(*filters)
    rows = db.execute(
        stmt.group_by(models.AiUsageEvent.actor_username)
        .order_by(func.count().desc(), models.AiUsageEvent.actor_username.asc())
        .limit(20)
    ).all()
    return [
        {
            "rank": index,
            "actor_username": username,
            "calls": int(calls or 0),
            "ok_count": int(ok_count or 0),
        }
        for index, (username, calls, ok_count) in enumerate(rows, start=1)
    ]


def summarize_ai_usage(db: Session, *, grain: str = "total", actor_username: str | None = None) -> dict[str, Any]:
    resolved = grain if grain in {"total", "week", "day"} else "total"
    name = (actor_username or "").strip() or None
    filters = _scope_filters(resolved, name)
    by_feature = _feature_stats(db, filters)
    total = sum(item["calls"] for item in by_feature)
    ok_count = sum(item["ok_count"] for item in by_feature)
    return {
        "grain": resolved,
        "actor_username": name,
        "total": total,
        "ok_count": ok_count,
        "failed_count": max(total - ok_count, 0),
        "buckets": _buckets(db, resolved, filters),
        "by_feature": by_feature,
        "ranking": _ranking(db, resolved),
    }
