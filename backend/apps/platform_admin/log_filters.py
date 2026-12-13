"""Logging filter for Platform Admin access-key addresses. Kept free of model imports: Django configures logging
before the app registry is ready."""

import logging
import re


class RedactAccessKeyFilter(logging.Filter):
    """Logging filter: replaces any key-shaped path segment with a placeholder, so access-key addresses
    don't end up in the server's logs (request lines, 404 warnings, error reports)."""

    _segment = re.compile(r"/[A-Za-z0-9]{32}(?=/|\s|$|\?|\")")

    def filter(self, record):
        try:
            message = record.getMessage()
        except Exception:  # noqa: BLE001 - never let logging break a request
            return True
        redacted = self._segment.sub("/[platform-key]", message)
        if redacted != message:
            record.msg, record.args = redacted, ()
        return True
