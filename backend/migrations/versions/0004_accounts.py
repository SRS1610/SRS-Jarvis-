"""accounts: people sign up with an email address and a password, and confirm the address by email

Revision ID: 0004
Revises: 0003
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import app.models

revision: str = '0004'
down_revision: str | None = '0003'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('owner', sa.Column('password_hash', sa.String(length=200), nullable=False, server_default=''))
    op.add_column('owner', sa.Column('email_verified_at', app.models.UTCDateTime(timezone=True), nullable=True))
    # The owner who already uses Argus is confirmed: the address was checked when they first signed in.
    op.execute("UPDATE owner SET email_verified_at = created_at WHERE email_verified_at IS NULL")
    op.create_table('email_token',
    sa.Column('id', sa.String(length=32), nullable=False),
    sa.Column('owner_id', sa.String(length=32), nullable=False),
    sa.Column('purpose', sa.String(length=12), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('expires_at', app.models.UTCDateTime(timezone=True), nullable=False),
    sa.Column('used_at', app.models.UTCDateTime(timezone=True), nullable=True),
    sa.ForeignKeyConstraint(['owner_id'], ['owner.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('token_hash')
    )
    op.create_index(op.f('ix_email_token_owner_id'), 'email_token', ['owner_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_email_token_owner_id'), table_name='email_token')
    op.drop_table('email_token')
    op.drop_column('owner', 'email_verified_at')
    op.drop_column('owner', 'password_hash')
