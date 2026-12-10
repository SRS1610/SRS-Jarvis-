"""sign_in_code: the sign-in email also carries a six-digit code, for an app on a phone's home screen

Revision ID: 0003
Revises: 0002
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = '0003'
down_revision: str | None = '0002'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('magic_link', sa.Column('code_hash', sa.String(length=64), nullable=False, server_default=''))
    op.add_column('magic_link', sa.Column('code_tries', sa.Integer(), nullable=False, server_default='0'))


def downgrade() -> None:
    op.drop_column('magic_link', 'code_tries')
    op.drop_column('magic_link', 'code_hash')
