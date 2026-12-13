"""The dynamic Platform Admin address: issuing, checking, binding and revoking access keys.

How it fits together
--------------------
* The public website's hidden gesture (five clicks on empty header space) POSTs to
  `IssuePlatformAccessKeyView`. A fresh 32-character key is generated here with `secrets` and only its
  keyed hash is stored. The response carries the sign-in address `/<key>/platform-admin/login` — the one
  and only time the key leaves the server.
* The frontend mounts the platform part of the app under `/<key>/...` and sends the key back on every API
  call in the `X-Platform-Access` header (`HEADER`). Pages under `/<key>/` are only served while the key is
  active (apps.common.spa).
* Signing in as a platform administrator (password, Google or second factor) succeeds only with an active
  key, which then becomes *bound* to that administrator (`bind_for_login`). Every later request
  authenticated as a platform administrator must carry their bound key (`check_request` from
  apps.authentication.authentication); without it the session is treated as signed out.
* Signing out, or anything that cuts all of a person's sessions (password change, account disabled),
  revokes their keys (`revoke_for_user`). The old address then 404s, and the next sign-in needs a new key
  from the gesture.

Possessing a key is never treated as proof of identity: it is a second barrier in front of the normal
platform administrator sign-in, role check and per-endpoint permissions, which all still apply.
"""

import hashlib
import hmac
import re
import secrets
import string
from datetime import timedelta
from urllib.parse import urlsplit

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .log_filters import RedactAccessKeyFilter  # noqa: F401 - re-exported for callers and tests
from .models import PlatformAccessKey

KEY_LENGTH = 32
ALPHABET = string.ascii_letters + string.digits
KEY_PATTERN = re.compile(rf"^[A-Za-z0-9]{{{KEY_LENGTH}}}$")
HEADER = "HTTP_X_PLATFORM_ACCESS"
LOGIN_PATH = "platform-admin/login"

# How long a just-issued key may be used to sign in, and how long a signed-in key lasts at most.
LOGIN_TTL = timedelta(minutes=int(getattr(settings, "PLATFORM_ACCESS_LOGIN_TTL_MINUTES", 10)))
SESSION_TTL = timedelta(hours=int(getattr(settings, "PLATFORM_ACCESS_SESSION_HOURS", 12)))
# Rows past expiry are kept this long for audit, then pruned when new keys are issued.
RETENTION = timedelta(days=30)


def generate_key() -> str:
    """32 characters from [A-Za-z0-9], each chosen by the OS CSPRNG (~190 bits of entropy)."""
    return "".join(secrets.choice(ALPHABET) for _ in range(KEY_LENGTH))


def hash_key(key: str) -> str:
    """Keyed hash (HMAC-SHA256 with the Django secret key). A leaked table can't be checked against guesses
    without the server's secret, and the key itself is never stored."""
    return hmac.new(settings.SECRET_KEY.encode(), key.encode(), hashlib.sha256).hexdigest()


def is_key_shaped(value) -> bool:
    return bool(value) and bool(KEY_PATTERN.match(value))


def _active(qs):
    return qs.filter(revoked_at__isnull=True, expires_at__gt=timezone.now())


def find_active(key) -> PlatformAccessKey | None:
    """The active (not revoked, not expired) record for this key, or None. Shape is checked first so
    arbitrary input never reaches the database."""
    if not is_key_shaped(key):
        return None
    return _active(PlatformAccessKey.objects.filter(key_hash=hash_key(key))).first()


def issue(*, ip: str = "") -> str:
    """Creates and stores a new key; returns it in plain text (the only time it exists outside the client).
    A hash collision is astronomically unlikely, but the unique constraint makes it safe anyway: retry."""
    ip_hash = hashlib.sha256(ip.encode()).hexdigest() if ip else ""
    for _ in range(5):
        key = generate_key()
        try:
            with transaction.atomic():
                PlatformAccessKey.objects.create(
                    key_hash=hash_key(key), expires_at=timezone.now() + LOGIN_TTL, issued_ip_hash=ip_hash
                )
            break
        except IntegrityError:
            continue
    else:  # pragma: no cover - would need five 190-bit collisions in a row
        raise RuntimeError("Could not issue a platform access key.")
    PlatformAccessKey.objects.filter(expires_at__lt=timezone.now() - RETENTION).delete()
    return key


def key_from_request(request) -> str:
    return (request.META.get(HEADER) or "").strip()


def can_sign_in(request) -> bool:
    """Whether this sign-in request carries a key that may be used to sign in: active and not yet used by
    someone else."""
    record = find_active(key_from_request(request))
    return record is not None and record.bound_user_id is None


@transaction.atomic
def bind_for_login(request, user) -> bool:
    """Binds the request's key to the platform administrator signing in, and revokes every other key they
    hold, so one administrator has one live address. Row-locked so two sign-ins racing on the same key
    can't both claim it. Returns False if the key is missing, inactive or already claimed."""
    key = key_from_request(request)
    if not is_key_shaped(key):
        return False
    record = (
        _active(PlatformAccessKey.objects.select_for_update().filter(key_hash=hash_key(key))).first()
    )
    if record is None or (record.bound_user_id is not None and record.bound_user_id != user.pk):
        return False
    now = timezone.now()
    _active(PlatformAccessKey.objects.filter(bound_user=user)).exclude(pk=record.pk).update(
        revoked_at=now, revoked_reason="replaced"
    )
    record.bound_user = user
    record.bound_at = now
    record.expires_at = now + SESSION_TTL
    record.save(update_fields=["bound_user", "bound_at", "expires_at"])
    return True


def check_request(request, user) -> bool:
    """For a request authenticated as a platform administrator: does it carry their own active, bound key?"""
    record = find_active(key_from_request(request))
    return record is not None and record.bound_user_id == user.pk


def revoke_for_user(user, reason: str = "signed_out") -> int:
    """Revokes every active key bound to this person (sign-out, password change, account disabled)."""
    return _active(PlatformAccessKey.objects.filter(bound_user=user)).update(
        revoked_at=timezone.now(), revoked_reason=reason[:40]
    )


def path_key(path: str) -> str | None:
    """The key a page address starts with (`/<key>/...`), if its first segment is key-shaped."""
    first = path.strip("/").split("/", 1)[0]
    return first if is_key_shaped(first) else None


def _same_origin(request) -> bool:
    """The gesture is only accepted from a page of this site (browsers always send Origin on a POST
    fetch). Cuts off other sites driving visitors' browsers to mint keys."""
    origin = request.META.get("HTTP_ORIGIN")
    if not origin:
        return False
    host = urlsplit(origin).netloc
    allowed = {request.get_host(), *(urlsplit(o).netloc for o in getattr(settings, "CSRF_TRUSTED_ORIGINS", []))}
    return host in allowed


class IssuePlatformAccessKeyView(APIView):
    """Public: the website's hidden five-click gesture asks for a fresh Platform Admin address. Strictly
    rate-limited per client (`platform_access` throttle scope); unauthenticated, so no session or CSRF
    state is involved. Responds 404 to anything that doesn't look like the real gesture, so the endpoint
    gives nothing away to scanners."""

    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_scope = "platform_access"

    def post(self, request):
        if not _same_origin(request) or request.data.get("gesture") != "navbar-five-click":
            return Response(
                {"success": False, "message": "Not found.", "code": "NOT_FOUND", "errors": []},
                status=status.HTTP_404_NOT_FOUND,
            )
        from apps.authentication.views import _client_ip

        key = issue(ip=_client_ip(request))
        response = Response(
            {"success": True, "message": "", "code": "OK", "errors": [], "login_url": f"/{key}/{LOGIN_PATH}"},
            status=status.HTTP_201_CREATED,
        )
        response["Cache-Control"] = "no-store"
        response["Referrer-Policy"] = "no-referrer"
        return response
