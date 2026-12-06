"""add ingest_source chat

Revision ID: d9a1c6e40b77
Revises: c8d2f41a9e30
Create Date: 2026-12-05 12:10:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d9a1c6e40b77"
down_revision: Union[str, Sequence[str], None] = "c8d2f41a9e30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(sa.text("ALTER TYPE ingestsource ADD VALUE IF NOT EXISTS 'chat'"))


def downgrade() -> None:
    # PostgreSQL 无法安全删除 enum 值，保留 chat。
    pass
