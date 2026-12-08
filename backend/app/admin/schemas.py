"""Pydantic v2 schemas for RBAC-protected Admin user & session controls and Super Admin platform management."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.security import normalize_email, validate_password_strength


class AdminUserCreateRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=254)
    password: str = Field(..., min_length=10, max_length=128)
    role: Literal["subscriber", "admin", "super_admin"] = "subscriber"
    country_code: Literal["IN", "US", "GB", "SG", "AE", "CA", "AU", "OTHER"] = "IN"
    plan_code: str | None = Field(default=None, max_length=64)
    subscription_days: int = Field(default=30, ge=1, le=3650)

    @field_validator("email")
    @classmethod
    def check_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("password")
    @classmethod
    def check_password(cls, value: str) -> str:
        return validate_password_strength(value)

    @field_validator("full_name")
    @classmethod
    def check_full_name(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned


class AdminUserUpdateRequest(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=120)
    email: str | None = Field(default=None, min_length=5, max_length=254)
    new_password: str | None = Field(default=None, min_length=10, max_length=128)
    role: Literal["subscriber", "admin", "super_admin"] | None = None
    country_code: Literal["IN", "US", "GB", "SG", "AE", "CA", "AU", "OTHER"] | None = None
    plan_code: str | None = Field(default=None, max_length=64)
    subscription_days: int = Field(default=30, ge=1, le=3650)

    @field_validator("email")
    @classmethod
    def check_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_email(value)

    @field_validator("new_password")
    @classmethod
    def check_new_password(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        return validate_password_strength(value)

    @field_validator("full_name")
    @classmethod
    def check_full_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned


class AdminAssignSubscriptionRequest(BaseModel):
    plan_code: str = Field(..., min_length=2, max_length=64)
    duration_days: int = Field(default=30, ge=1, le=3650)
    status: Literal["active", "trialing"] = "active"


class AdminUserStatusUpdateRequest(BaseModel):
    is_active: bool
    reason: str = Field(default="Administrative status update", min_length=3, max_length=256)


class AdminRevokeSessionRequest(BaseModel):
    reason: str = Field(default="Session revoked by administrator", min_length=3, max_length=256)


class AdminRevokeSessionResponse(BaseModel):
    user_id: uuid.UUID
    revoked_sessions_count: int
    message: str


class AdminUserStatusResponse(BaseModel):
    user_id: uuid.UUID
    is_active: bool
    revoked_sessions_count: int


class AdminUserPasswordResponse(BaseModel):
    user_id: uuid.UUID
    email: str
    password: str | None = None
    has_password: bool


class AdminUserDeleteResponse(BaseModel):
    user_id: uuid.UUID
    deleted_email: str
    message: str


class AuditLogResponse(BaseModel):
    id: uuid.UUID
    actor_user_id: uuid.UUID | None
    action: str
    resource_type: str
    resource_id: str | None
    metadata: dict[str, Any]
    ip_address: str | None
    created_at: datetime


class AdminOverviewResponse(BaseModel):
    total_users: int
    active_users: int
    inactive_users: int
    subscriptions_by_status: dict[str, int]
    mrr_inr: Decimal
    mrr_usd: Decimal
    active_sessions_count: int
    active_session_users_count: int = 0
    kill_switch: dict[str, Any]
    trading_mode: str


class AdminUserListItemResponse(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    role: str
    country_code: str
    is_active: bool
    is_email_verified: bool
    created_at: datetime
    last_login_at: datetime | None
    active_sessions_count: int = 0
    active_session: dict[str, Any] | None = None
    subscription: dict[str, Any] | None = None


class ActiveSessionItemResponse(BaseModel):
    session_id: uuid.UUID
    user_id: uuid.UUID
    email: str
    full_name: str
    role: str
    ip_address: str | None = None
    user_agent: str | None = None
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime


class AdminActiveSessionsResponse(BaseModel):
    total_active_session_users: int
    total_active_sessions: int
    items: list[ActiveSessionItemResponse]


class AdminUserListResponse(BaseModel):
    total: int
    items: list[AdminUserListItemResponse]


class AdminPlanCreateRequest(BaseModel):
    code: str = Field(..., min_length=3, max_length=64)
    name: str = Field(..., min_length=3, max_length=120)
    description: str = Field(default="", max_length=500)
    currency: Literal["INR", "USD"]
    price_amount: Decimal = Field(..., ge=0)
    billing_interval: Literal["monthly", "yearly"] = "monthly"
    grace_period_days: int = Field(default=3, ge=0, le=30)
    entitled_markets: list[Literal["IN", "US"]] = Field(..., min_length=1)
    features: dict[str, Any] = Field(default_factory=dict)


class AdminPlanResponse(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    description: str
    currency: str
    price_amount: Decimal
    billing_interval: str
    grace_period_days: int
    entitled_markets: list[str]
    features: dict[str, Any]
    is_active: bool
    created_at: datetime
