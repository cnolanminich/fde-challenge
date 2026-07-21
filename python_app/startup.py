"""Local-development credential bootstrap.

Production authentication is provided by Vercel OIDC. On macOS only, this
module falls back to the same Keychain item used by the Next.js implementation
so the long-lived Gateway key never needs to be written to a dotenv file.
"""

import getpass
import logging
import os
import shutil
import subprocess
import sys

LOGGER = logging.getLogger("kw.startup")
KEYCHAIN_SERVICE = "AI_GATEWAY_API_KEY"


def load_gateway_key_from_keychain() -> bool:
    """Load the Gateway key from macOS Keychain when no credential exists.

    Returns ``True`` only when this call populated ``AI_GATEWAY_API_KEY``.
    The secret is captured in memory and is never passed through a shell,
    written to disk, or included in logs.
    """

    # Preserve platform-provided credentials. Vercel's AI SDK obtains and
    # refreshes OIDC credentials itself when running in a deployment.
    if (
        os.getenv("AI_GATEWAY_API_KEY")
        or os.getenv("VERCEL_OIDC_TOKEN")
        or os.getenv("VERCEL") == "1"
    ):
        return False

    security = shutil.which("security")
    if sys.platform != "darwin" or security is None:
        return False

    account = os.getenv("USER") or getpass.getuser()
    try:
        result = subprocess.run(
            [
                security,
                "find-generic-password",
                "-a",
                account,
                "-s",
                KEYCHAIN_SERVICE,
                "-w",
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        LOGGER.warning(
            "AI_GATEWAY_API_KEY is not configured. Add it to macOS Keychain "
            'with: security add-generic-password -a "$USER" '
            "-s AI_GATEWAY_API_KEY -w"
        )
        return False

    key = result.stdout.strip()
    if not key:
        return False

    os.environ["AI_GATEWAY_API_KEY"] = key
    LOGGER.info("Loaded AI_GATEWAY_API_KEY from macOS Keychain")
    return True
