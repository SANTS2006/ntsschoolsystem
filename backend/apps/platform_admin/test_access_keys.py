"""The dynamic Platform Admin address (apps.platform_admin.access_keys), with the real checks switched on."""

import logging
import string
import threading
from datetime import timedelta
from unittest import mock

import pytest
from django.core.cache import cache
from django.db import connection
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework.throttling import ScopedRateThrottle

from apps.authentication.services import blacklist_all_outstanding_tokens
from apps.authorization.models import Role
from apps.authorization.services import assign_role, seed_default_roles_for_school, seed_permission_catalog
from apps.tenants.reserved import validate_school_slug
from tests.factories import DEFAULT_TEST_PASSWORD, PlatformAdminFactory, SchoolFactory, UserFactory

from . import access_keys
from .models import PlatformAccessKey

pytestmark = [pytest.mark.django_db, pytest.mark.real_platform_keys]

ORIGIN = "http://testserver"
PLATFORM_ENDPOINT = "/api/v1/platform/admins/"
SCHOOLS_ENDPOINT = "/api/v1/schools/"


@pytest.fixture(autouse=True)
def _fresh_throttles():
    cache.clear()
    yield
    cache.clear()


def _issue_via_gesture(client) -> str:
    response = client.post(
        "/api/v1/auth/platform-access/", {"gesture": "navbar-five-click"}, format="json", HTTP_ORIGIN=ORIGIN
    )
    assert response.status_code == 201, response.data
    login_url = response.data["login_url"]
    key = login_url.strip("/").split("/")[0]
    assert login_url == f"/{key}/platform-admin/login"
    return key


def _sign_in(client, user, key=None):
    extra = {"HTTP_X_PLATFORM_ACCESS": key} if key else {}
    return client.post(
        "/api/v1/auth/login/", {"email": user.email, "password": DEFAULT_TEST_PASSWORD}, format="json", **extra
    )


def _signed_in_admin(client):
    admin = PlatformAdminFactory()
    key = _issue_via_gesture(client)
    assert _sign_in(client, admin, key).status_code == 200
    client.credentials(HTTP_X_PLATFORM_ACCESS=key)
    return admin, key


class TestSecretGeneration:
    def test_keys_are_32_letters_and_digits(self):
        for _ in range(50):
            key = access_keys.generate_key()
            assert len(key) == 32
            assert set(key) <= set(string.ascii_letters + string.digits)

    def test_keys_come_from_the_os_csprng(self):
        with mock.patch.object(access_keys.secrets, "choice", wraps=access_keys.secrets.choice) as choice:
            access_keys.generate_key()
        assert choice.call_count == 32

    def test_keys_are_unique_and_spread_over_the_alphabet(self):
        keys = {access_keys.generate_key() for _ in range(2000)}
        assert len(keys) == 2000
        # 64,000 characters drawn from 62 symbols: every symbol appears, none wildly over-represented.
        counts = {c: 0 for c in access_keys.ALPHABET}
        for key in keys:
            for c in key:
                counts[c] += 1
        assert min(counts.values()) > 700 and max(counts.values()) < 1400

    def test_only_a_keyed_hash_is_stored(self):
        key = access_keys.issue(ip="203.0.113.9")
        row = PlatformAccessKey.objects.get()
        assert row.key_hash == access_keys.hash_key(key) and key not in row.key_hash
        assert "203.0.113.9" not in row.issued_ip_hash
        assert row.expires_at <= timezone.now() + access_keys.LOGIN_TTL


class TestFiveClickEndpoint:
    def test_gesture_issues_a_new_address_each_time(self):
        client = APIClient()
        first, second = _issue_via_gesture(client), _issue_via_gesture(client)
        assert first != second
        assert PlatformAccessKey.objects.count() == 2

    def test_anything_but_the_real_gesture_gets_a_plain_404(self):
        client = APIClient()
        no_origin = client.post("/api/v1/auth/platform-access/", {"gesture": "navbar-five-click"}, format="json")
        other_site = client.post(
            "/api/v1/auth/platform-access/", {"gesture": "navbar-five-click"}, format="json",
            HTTP_ORIGIN="https://evil.example",
        )
        wrong_body = client.post("/api/v1/auth/platform-access/", {}, format="json", HTTP_ORIGIN=ORIGIN)
        for response in (no_origin, other_site, wrong_body):
            assert response.status_code == 404
            assert "login_url" not in response.data
        assert PlatformAccessKey.objects.count() == 0

    def test_is_rate_limited(self, monkeypatch):
        monkeypatch.setitem(ScopedRateThrottle.THROTTLE_RATES, "platform_access", "3/hour")
        client = APIClient()
        for _ in range(3):
            _issue_via_gesture(client)
        response = client.post(
            "/api/v1/auth/platform-access/", {"gesture": "navbar-five-click"}, format="json", HTTP_ORIGIN=ORIGIN
        )
        assert response.status_code == 429


class TestSignIn:
    def test_platform_admin_cannot_sign_in_without_an_address(self):
        admin = PlatformAdminFactory()
        response = _sign_in(APIClient(), admin)
        assert response.status_code == 401
        # Same answer as a wrong password: nothing reveals the account or the reason.
        wrong_password = APIClient().post(
            "/api/v1/auth/login/", {"email": admin.email, "password": "not-it"}, format="json"
        )
        assert response.data["code"] == wrong_password.data["code"]
        assert response.data["message"] == wrong_password.data["message"]

    @pytest.mark.parametrize("key", ["", "short", "x" * 32, "!" * 32])
    def test_invalid_addresses_are_refused(self, key):
        response = _sign_in(APIClient(), PlatformAdminFactory(), key)
        assert response.status_code == 401

    def test_signs_in_through_an_active_address_and_binds_it(self):
        client = APIClient()
        admin, key = _signed_in_admin(client)
        row = PlatformAccessKey.objects.get(key_hash=access_keys.hash_key(key))
        assert row.bound_user_id == admin.pk
        assert row.expires_at > timezone.now() + access_keys.LOGIN_TTL  # extended to the session lifetime
        assert client.get(PLATFORM_ENDPOINT).status_code == 200

    def test_expired_address_cannot_be_used_to_sign_in(self):
        client = APIClient()
        key = _issue_via_gesture(client)
        PlatformAccessKey.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        assert _sign_in(client, PlatformAdminFactory(), key).status_code == 401

    def test_an_address_already_claimed_by_one_admin_cannot_be_used_by_another(self):
        client = APIClient()
        _, key = _signed_in_admin(client)
        assert _sign_in(APIClient(), PlatformAdminFactory(), key).status_code == 401

    def test_signing_in_again_retires_the_admins_previous_address(self):
        client = APIClient()
        admin, old_key = _signed_in_admin(client)
        new_key = _issue_via_gesture(client)
        client.credentials()  # drop the old key header so the new one is what's sent
        assert _sign_in(client, admin, new_key).status_code == 200
        assert access_keys.find_active(old_key) is None
        assert access_keys.find_active(new_key) is not None


class TestEveryPlatformRequestNeedsTheAddress:
    @pytest.mark.parametrize("path", [PLATFORM_ENDPOINT, SCHOOLS_ENDPOINT, "/api/v1/auth/me/", "/api/v1/platform/stats/"])
    def test_without_the_key_the_session_counts_as_signed_out(self, path):
        client = APIClient()
        _signed_in_admin(client)
        assert client.get(path).status_code == 200
        client.credentials()  # the cookies are still there, but no key: e.g. a request from outside the platform pages
        assert client.get(path).status_code == 401

    def test_another_valid_but_unbound_key_does_not_work(self):
        client = APIClient()
        _signed_in_admin(client)
        stray = access_keys.issue()
        client.credentials(HTTP_X_PLATFORM_ACCESS=stray)
        assert client.get(PLATFORM_ENDPOINT).status_code == 401

    def test_expired_and_revoked_keys_are_refused(self):
        client = APIClient()
        admin, _ = _signed_in_admin(client)
        PlatformAccessKey.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        assert client.get(PLATFORM_ENDPOINT).status_code == 401
        PlatformAccessKey.objects.update(expires_at=timezone.now() + timedelta(hours=1))
        assert client.get(PLATFORM_ENDPOINT).status_code == 200
        access_keys.revoke_for_user(admin)
        assert client.get(PLATFORM_ENDPOINT).status_code == 401


class TestLogoutRotation:
    def test_logout_revokes_the_address_and_a_new_one_works(self):
        client = APIClient()
        admin, old_key = _signed_in_admin(client)
        assert client.post("/api/v1/auth/logout/").status_code == 200

        row = PlatformAccessKey.objects.get(key_hash=access_keys.hash_key(old_key))
        assert row.revoked_at is not None and row.revoked_reason == "signed_out"
        # The old address can neither be used to sign in again nor to reach anything.
        assert _sign_in(APIClient(), admin, old_key).status_code == 401
        replay = APIClient()
        replay.credentials(HTTP_X_PLATFORM_ACCESS=old_key)
        assert replay.get(PLATFORM_ENDPOINT).status_code == 401

        fresh = APIClient()
        new_key = _issue_via_gesture(fresh)
        assert new_key != old_key
        assert _sign_in(fresh, admin, new_key).status_code == 200
        fresh.credentials(HTTP_X_PLATFORM_ACCESS=new_key)
        assert fresh.get(PLATFORM_ENDPOINT).status_code == 200

    def test_cutting_all_sessions_revokes_the_address(self):
        client = APIClient()
        admin, _ = _signed_in_admin(client)
        blacklist_all_outstanding_tokens(admin)
        assert client.get(PLATFORM_ENDPOINT).status_code == 401


class TestTenantIsolation:
    def _school_admin(self):
        seed_permission_catalog()
        school = SchoolFactory()
        seed_default_roles_for_school(school)
        user = UserFactory(school=school)
        assign_role(user=user, role=Role.unscoped_objects.get(school=school, slug="school-administrator"))
        return school, user

    def test_a_school_administrator_gets_nothing_from_a_key(self):
        _, school_admin = self._school_admin()
        client = APIClient()
        key = _issue_via_gesture(client)
        # Signing in with a school account through a Platform Admin address never claims the key (and, where the
        # sign-in-page rule is enforced, is refused outright)...
        _sign_in(client, school_admin, key)
        assert access_keys.find_active(key).bound_user_id is None
        # ...and a school administrator signed in normally, sending a key, still can't reach platform endpoints.
        school_client = APIClient()
        school_client.post(
            "/api/v1/auth/login/",
            {"email": school_admin.email, "password": DEFAULT_TEST_PASSWORD, "school_slug": school_admin.school.slug},
            format="json",
        )
        school_client.credentials(HTTP_X_PLATFORM_ACCESS=key)
        assert school_client.get(PLATFORM_ENDPOINT).status_code == 403

    def test_no_school_can_take_a_key_shaped_address(self):
        from rest_framework.exceptions import ValidationError

        with pytest.raises(ValidationError):
            validate_school_slug("a" * 16 + "B" * 16)
        assert validate_school_slug("greenwood-high") == "greenwood-high"


class TestPagesAndLogs:
    def test_page_is_served_only_while_the_key_is_active(self, settings, tmp_path):
        (tmp_path / "index.html").write_text("<html>app</html>")
        settings.FRONTEND_DIST_DIR = str(tmp_path)
        client = APIClient()
        key = _issue_via_gesture(client)

        page = client.get(f"/{key}/platform-admin/login")
        assert page.status_code == 200
        assert page["Referrer-Policy"] == "no-referrer" and page["Cache-Control"] == "no-store"

        assert client.get(f"/{access_keys.generate_key()}/platform-admin/login").status_code == 404
        PlatformAccessKey.objects.update(revoked_at=timezone.now())
        assert client.get(f"/{key}/platform/overview").status_code == 404

    def test_key_addresses_are_redacted_from_logs(self):
        record = logging.LogRecord("django.server", logging.INFO, "", 0, '"GET %s HTTP/1.1" 200', ("/" + "Ab1" * 10 + "Zz/platform/overview",), None)
        access_keys.RedactAccessKeyFilter().filter(record)
        assert "Ab1Ab1" not in record.getMessage()
        assert "/[platform-key]/platform/overview" in record.getMessage()


@pytest.mark.django_db(transaction=True)
def test_concurrent_sign_ins_cannot_both_claim_one_key():
    """Two administrators racing to sign in through the same fresh key: exactly one gets it."""
    if connection.vendor == "sqlite":
        pytest.skip("Needs a database with row locking (PostgreSQL).")
    key = access_keys.issue()
    admins = [PlatformAdminFactory(), PlatformAdminFactory()]
    results = []

    def claim(user):
        request = mock.Mock(META={access_keys.HEADER: key})
        results.append(access_keys.bind_for_login(request, user))
        connection.close()

    threads = [threading.Thread(target=claim, args=(a,)) for a in admins]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [False, True]
