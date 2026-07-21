"""FastAPI implementation of the kw storefront.

Catalog data is validated and the three experiment variants are rendered once
per process. Warm requests only select an immutable HTML string; the
deliberately slow catalog function in the Next.js example is not on the request
path.
"""

import asyncio
import base64
import logging
import mimetypes
import os
import secrets
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from functools import cache
from pathlib import Path
from typing import Literal

import ai
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from jinja2 import Environment, FileSystemLoader, StrictUndefined, select_autoescape
from pydantic import BaseModel, ConfigDict
from starlette.datastructures import UploadFile

from startup import load_gateway_key_from_keychain

LOGGER = logging.getLogger("kw")

type Variant = Literal["a", "b", "c"]

VARIANTS: tuple[Variant, ...] = ("a", "b", "c")
VARIANT_COOKIE = "variant"
ONE_YEAR = 60 * 60 * 24 * 365
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_ATTEMPTS = 3
DEFAULT_IMAGE_MODEL = "google/gemini-3.1-flash-image-preview"


class ProductTitle(BaseModel):
    """Validated experiment copy for a product."""

    model_config = ConfigDict(frozen=True)

    default: str
    a: str
    b: str
    c: str

    def for_variant(self, variant: Variant) -> str:
        match variant:
            case "a":
                return self.a
            case "b":
                return self.b
            case "c":
                return self.c


class Product(BaseModel):
    """Validated catalog product."""

    model_config = ConfigDict(frozen=True)

    id: str
    title: ProductTitle
    price: str
    image: str


class Catalog(BaseModel):
    """Shape of ``resources/data.json``."""

    model_config = ConfigDict(frozen=True)

    products: tuple[Product, ...]


@cache
def _app_dir() -> Path:
    return Path(__file__).resolve().parent


@cache
def _public_dir() -> Path:
    return _app_dir() / "public"


@cache
def _resources_dir() -> Path:
    return _app_dir() / "resources"


@cache
def _products() -> tuple[Product, ...]:
    catalog_path = _resources_dir() / "data.json"
    return Catalog.model_validate_json(
        catalog_path.read_text(encoding="utf-8")
    ).products


@cache
def _products_by_id() -> Mapping[str, Product]:
    return {product.id: product for product in _products()}


@cache
def _template_environment() -> Environment:
    return Environment(
        loader=FileSystemLoader(_app_dir() / "templates"),
        autoescape=select_autoescape(("html", "xml")),
        undefined=StrictUndefined,
    )


@cache
def _rendered_pages() -> Mapping[Variant, str]:
    page_template = _template_environment().get_template("index.html")
    return {
        variant: page_template.render(products=_products(), variant=variant)
        for variant in VARIANTS
    }


@cache
def _image_model() -> ai.Model:
    model_id = os.getenv("AI_IMAGE_MODEL", DEFAULT_IMAGE_MODEL)
    return ai.get_model(model_id)


class SlidingWindowRateLimiter:
    """Small local abuse guard for development and a single Python process.

    Production should additionally protect /api/try-on with a platform WAF or
    shared rate limiter: process memory is intentionally not durable on
    serverless infrastructure.
    """

    def __init__(self, limit: int = 12, window_seconds: int = 60) -> None:
        self.limit = limit
        self.window_seconds = window_seconds
        self._requests: defaultdict[str, deque[float]] = defaultdict(deque)
        self._lock = asyncio.Lock()

    async def is_limited(self, key: str, now: float | None = None) -> bool:
        current = time.monotonic() if now is None else now
        cutoff = current - self.window_seconds
        async with self._lock:
            entries = self._requests[key]
            while entries and entries[0] <= cutoff:
                entries.popleft()
            if len(entries) >= self.limit:
                return True
            entries.append(current)
            return False


@cache
def _rate_limiter() -> SlidingWindowRateLimiter:
    return SlidingWindowRateLimiter()


def _warm_application() -> None:
    _rendered_pages()
    _image_model()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # Keychain and catalog/template access are blocking, so keep them off the
    # event loop during process startup.
    await asyncio.to_thread(load_gateway_key_from_keychain)
    await asyncio.to_thread(_warm_application)
    yield


app = FastAPI(title="kw", docs_url=None, redoc_url=None, lifespan=lifespan)
app.mount("/assets", StaticFiles(directory=_app_dir() / "static"), name="assets")
if _public_dir().is_dir():
    # Vercel extracts public/ into its CDN layer, so it is absent from the
    # Python bundle. This mount preserves the same URLs under local uvicorn.
    app.mount("/images", StaticFiles(directory=_public_dir()), name="images")


def _client_key(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",", 1)[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client is not None else "anonymous"


def _variant(value: str | None) -> Variant | None:
    match value:
        case "a" | "b" | "c":
            return value
        case _:
            return None


def _page_response(variant: Variant, set_cookie: bool = False) -> HTMLResponse:
    response = HTMLResponse(_rendered_pages()[variant])
    if set_cookie:
        response.set_cookie(
            VARIANT_COOKIE,
            variant,
            max_age=ONE_YEAR,
            httponly=True,
            samesite="lax",
        )
        response.headers["Cache-Control"] = "private, no-cache"
    else:
        response.headers["Cache-Control"] = (
            "public, max-age=0, s-maxage=31536000, immutable"
        )
    return response


@app.get("/", response_class=HTMLResponse)
async def storefront(request: Request) -> HTMLResponse:
    existing = _variant(request.cookies.get(VARIANT_COOKIE))
    variant = existing if existing is not None else secrets.choice(VARIANTS)
    return _page_response(variant, set_cookie=existing is None)


@app.get("/{variant}", response_class=HTMLResponse)
async def variant_page(variant: str) -> Response:
    selected_variant = _variant(variant)
    if selected_variant is None:
        return Response(status_code=404)
    return _page_response(selected_variant)


def _image_data_uri(data: str | bytes, media_type: str) -> str:
    if isinstance(data, str) and data.startswith(("data:", "http://", "https://")):
        return data
    encoded = (
        base64.b64encode(data).decode("ascii") if isinstance(data, bytes) else data
    )
    return f"data:{media_type};base64,{encoded}"


def _gateway_configured() -> bool:
    # The SDK prefers an explicit key locally and obtains a short-lived OIDC
    # token automatically on Vercel when the optional `vercel` extra is present.
    gateway_key = os.getenv("AI_GATEWAY_API_KEY")
    oidc_token = os.getenv("VERCEL_OIDC_TOKEN")
    return (
        (gateway_key is not None and gateway_key != "")
        or (oidc_token is not None and oidc_token != "")
        or os.getenv("VERCEL") == "1"
    )


async def _generate_try_on(
    person_bytes: bytes,
    person_type: str,
    product: Product,
    client_key: str,
) -> str:
    if not _gateway_configured():
        raise RuntimeError(
            "AI Gateway is not configured. Set AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN."
        )

    product_path = _resources_dir() / product.image.lstrip("/")
    product_bytes = await asyncio.to_thread(product_path.read_bytes)
    product_type = mimetypes.guess_type(product_path.name)[0] or "image/jpeg"
    prompt = " ".join(
        (
            "You are given two images.",
            "Image 1 is a photo of a person. Image 2 is a clothing or accessory product.",
            f'Generate one photorealistic image of the same person from image 1 wearing the "{product.title.default}" shown in image 2.',
            "Keep the person's face, hair, body and pose unchanged.",
            "Reproduce the product's exact color, material, pattern and any logos faithfully.",
            "Use natural lighting and a clean, uncluttered background. Return only the image.",
        )
    )
    messages = [
        ai.user_message(
            prompt,
            ai.file_part(person_bytes, media_type=person_type, filename="person.jpg"),
            ai.file_part(
                product_bytes,
                media_type=product_type,
                filename=product_path.name,
            ),
        )
    ]
    params = ai.InferenceRequestParams(
        safety_identifier=client_key,
        tags=frozenset(("feature:try-on", "runtime:python")),
    )

    last_error = "Image generation failed."
    for attempt in range(1, MAX_ATTEMPTS + 1):
        retryable = True
        try:
            async with asyncio.timeout(55):
                async with ai.stream(_image_model(), messages, params=params) as stream:
                    async for event in stream:
                        if isinstance(
                            event, ai.events.FileEvent
                        ) and event.media_type.startswith("image/"):
                            return _image_data_uri(event.data, event.media_type)
            last_error = "The model did not return an image."
        except ai.ProviderAPIError as error:
            status = error.http_context.status_code if error.http_context else None
            if status == 429:
                last_error = "The image service is busy. Please wait a moment."
            elif status == 402:
                last_error = "The image-generation budget has been reached."
            else:
                last_error = "The image service could not complete this request."
            retryable = error.is_retryable
            LOGGER.warning(
                f"try-on attempt {attempt}/{MAX_ATTEMPTS} failed for "
                f"{product.id}: {error}"
            )
        except TimeoutError:
            last_error = "The image service timed out."
            LOGGER.warning(
                f"try-on attempt {attempt}/{MAX_ATTEMPTS} timed out for {product.id}"
            )
        except (ai.ConfigurationError, ai.InstallationError) as error:
            LOGGER.error(f"AI SDK configuration failed: {error}")
            raise RuntimeError(
                "AI Gateway authentication is not configured correctly."
            ) from error
        except ai.ProviderError as error:
            LOGGER.error(f"AI SDK provider failed for {product.id}: {error}")
            last_error = "The image service could not complete this request."
            retryable = False

        if attempt < MAX_ATTEMPTS and retryable:
            await asyncio.sleep(attempt * 0.4 + secrets.randbelow(300) / 1000)
        elif not retryable:
            break

    raise RuntimeError(last_error)


@app.post("/api/try-on")
async def try_on(request: Request) -> JSONResponse:
    client_key = _client_key(request)
    if await _rate_limiter().is_limited(client_key):
        return JSONResponse(
            {"error": "Too many requests. Please wait a moment and try again."},
            status_code=429,
        )

    try:
        form = await request.form(
            max_files=1,
            max_fields=1,
            max_part_size=MAX_UPLOAD_BYTES + 1,
        )
    except HTTPException:
        return JSONResponse({"error": "Expected multipart/form-data."}, status_code=400)

    product_id = form.get("productId")
    product = _products_by_id().get(product_id) if isinstance(product_id, str) else None
    if product is None:
        return JSONResponse({"error": "Unknown product."}, status_code=400)

    photo = form.get("photo")
    if not isinstance(photo, UploadFile):
        return JSONResponse({"error": "No photo provided."}, status_code=400)
    if photo.content_type is None or not photo.content_type.startswith("image/"):
        return JSONResponse(
            {"error": "Uploaded file must be an image."}, status_code=400
        )

    person_bytes = await photo.read(MAX_UPLOAD_BYTES + 1)
    await photo.close()
    if len(person_bytes) > MAX_UPLOAD_BYTES:
        return JSONResponse({"error": "Image is too large."}, status_code=413)
    if not person_bytes:
        return JSONResponse({"error": "Uploaded image is empty."}, status_code=400)

    try:
        image = await _generate_try_on(
            person_bytes, photo.content_type, product, client_key
        )
    except RuntimeError as error:
        LOGGER.error(f"try-on failed for {product_id}: {error}")
        return JSONResponse({"error": str(error)}, status_code=502)

    return JSONResponse({"image": image})
