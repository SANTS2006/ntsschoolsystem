import logging

from django.core.exceptions import PermissionDenied
from django.http import Http404
from rest_framework import exceptions as drf_exceptions
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from apps.common.errors import PasswordChangeRequired
from apps.common.request_id import get_request_id

logger = logging.getLogger("apps")


def _error_code_for(exc):
    if isinstance(exc, PasswordChangeRequired):
        return "PASSWORD_CHANGE_REQUIRED"
    if isinstance(exc, drf_exceptions.AuthenticationFailed):
        return "AUTHENTICATION_FAILED"
    if isinstance(exc, drf_exceptions.NotAuthenticated):
        return "NOT_AUTHENTICATED"
    if isinstance(exc, (drf_exceptions.PermissionDenied, PermissionDenied)):
        return "PERMISSION_DENIED"
    if isinstance(exc, (drf_exceptions.NotFound, Http404)):
        return "NOT_FOUND"
    if isinstance(exc, drf_exceptions.ValidationError):
        return "VALIDATION_ERROR"
    if isinstance(exc, drf_exceptions.Throttled):
        return "THROTTLED"
    if isinstance(exc, drf_exceptions.MethodNotAllowed):
        return "METHOD_NOT_ALLOWED"
    return "ERROR"


def _humanize(field):
    """`date_of_birth` -> "Date of birth"; `items[2].quantity` -> "Items 3 › Quantity"."""
    parts = []
    for part in str(field).split("."):
        name, _, index = part.partition("[")
        label = name.replace("_", " ").strip().capitalize() or "Item"
        number = index.rstrip("]")
        if number.isdigit():
            label = f"{label} {int(number) + 1}"
        parts.append(label)
    return " › ".join(p for p in parts if p)


def _flatten_errors(detail, prefix=None):
    """Turns DRF's nested error structure ({field: [msg]}, {field: {sub: [msg]}}, [{...}, {...}]) into a
    flat list of {"field": dotted.path, "message": str}, so nothing nested ends up as a raw dict repr."""
    out = []
    if isinstance(detail, dict):
        for key, value in detail.items():
            field = None if key in ("non_field_errors", "detail") else key
            path = ".".join(p for p in (prefix, field) if p) or None
            out.extend(_flatten_errors(value, path))
    elif isinstance(detail, list):
        if all(not isinstance(v, (dict, list)) for v in detail):
            out.extend({"field": prefix, "message": str(v)} for v in detail)
        else:
            for index, value in enumerate(detail):
                if not value:
                    continue
                path = f"{prefix}[{index}]" if prefix else f"[{index}]"
                out.extend(_flatten_errors(value, path))
    elif detail not in (None, ""):
        out.append({"field": prefix, "message": str(detail)})
    return out


def _summarize(errors):
    """One readable sentence listing every problem and the field it belongs to — what a toast or banner
    shows, so the person can tell exactly what to fix without opening developer tools."""
    lines = []
    for error in errors:
        field = error["field"]
        lines.append(f"{_humanize(field)}: {error['message']}" if field else error["message"])
    return " ".join(line if line.endswith((".", "!", "?")) else f"{line}." for line in lines)


def custom_exception_handler(exc, context):
    """
    Normalizes every DRF error response to:
    {"success": false, "message": str, "code": str, "errors": [...]}
    Never leaks tracebacks, SQL, or internal details.
    """
    response = drf_exception_handler(exc, context)

    if response is None:
        request = context.get("request")
        logger.error(
            "Unhandled exception on %s %s: %s",
            getattr(request, "method", "?"),
            getattr(request, "path", "?"),
            exc,
            exc_info=True,
        )
        return Response(
            {
                "success": False,
                "message": (
                    f"An unexpected error occurred on the server ({type(exc).__name__}). "
                    f"Please try again; if it keeps happening, report reference {get_request_id() or 'n/a'}."
                ),
                "code": "INTERNAL_ERROR",
                "errors": [],
                "requestId": get_request_id(),
            },
            status=500,
        )

    detail = response.data
    errors = []
    if isinstance(detail, dict) and "detail" in detail and len(detail) == 1:
        message = str(detail["detail"])
    elif isinstance(detail, (dict, list)):
        errors = _flatten_errors(detail)
        message = _summarize(errors) if errors else "Request failed."
    else:
        message = str(detail)

    response.data = {
        "success": False,
        "message": str(message),
        "code": _error_code_for(exc),
        "errors": errors,
        # Quote this when reporting a problem: it finds the exact log lines for the request.
        "requestId": get_request_id(),
    }
    return response
