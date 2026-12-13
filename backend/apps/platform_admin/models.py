from django.conf import settings
from django.db import models


class MaintenanceNotice(models.Model):
    """The platform-wide "system under maintenance" switch. A single row (pk=1).

    While `enabled`, the web app shows `message` as a banner — on every page, or only on the listed ones
    (`pages` holds path prefixes such as "/finance" or "/login"). Turning it on can also email everyone."""

    enabled = models.BooleanField(default=False)
    message = models.TextField(blank=True)
    all_pages = models.BooleanField(default=True)
    pages = models.JSONField(default=list, blank=True)
    enabled_at = models.DateTimeField(null=True, blank=True)
    emailed_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        db_table = "platform_maintenance_notice"

    @classmethod
    def get_solo(cls) -> "MaintenanceNotice":
        notice, _ = cls.objects.get_or_create(pk=1)
        return notice

    def __str__(self):
        return "Maintenance: on" if self.enabled else "Maintenance: off"


class PlatformAccessKey(models.Model):
    """One issued secret for the Platform Admin address (`/<key>/platform-admin/login`, `/<key>/platform/...`).

    Only a keyed hash of the 32-character key is stored — never the key itself. A key starts unbound (just
    issued by the website's hidden five-click gesture, valid for a few minutes to sign in), becomes bound to
    the platform administrator who signs in through it, and is revoked when they sign out or their sessions
    are cut. Possessing a key proves nothing about identity: every request still needs a platform
    administrator's normal sign-in. See apps.platform_admin.access_keys."""

    key_hash = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    bound_user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.CASCADE, related_name="+"
    )
    bound_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.CharField(max_length=40, blank=True)
    # Audit without personal data: a hash of the requesting IP, enough to spot one source issuing many keys.
    issued_ip_hash = models.CharField(max_length=64, blank=True)

    class Meta:
        db_table = "platform_access_keys"
        indexes = [models.Index(fields=["bound_user", "revoked_at"])]

    def __str__(self):
        return f"PlatformAccessKey {self.pk} ({'revoked' if self.revoked_at else 'active'})"
