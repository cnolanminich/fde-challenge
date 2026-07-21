import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass

import ai
from ai.types.messages import Message
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

import app as app_module
import startup
from app import (
    SlidingWindowRateLimiter,
    _generate_try_on,
    _image_data_uri,
    _products,
    _rendered_pages,
    app,
)


client = TestClient(app)


def test_all_variants_are_prerendered_with_their_copy() -> None:
    rendered_pages = _rendered_pages()
    assert set(rendered_pages) == {"a", "b", "c"}
    assert "The Comfort Hoodie" in rendered_pages["a"]
    assert "Premium Heavyweight Hoodie" in rendered_pages["b"]
    assert "Streetwear Hoodie" in rendered_pages["c"]


def test_root_sets_a_sticky_variant_cookie() -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert response.cookies["variant"] in {"a", "b", "c"}
    assert response.headers["cache-control"] == "private, no-cache"


def test_explicit_variant_is_publicly_cacheable() -> None:
    response = client.get("/b")
    assert response.status_code == 200
    assert "Premium Heavyweight Hoodie" in response.text
    assert "s-maxage=31536000" in response.headers["cache-control"]


def test_static_assets_and_api_are_not_captured_by_variant_route() -> None:
    assert client.get("/assets/app.css").status_code == 200
    response = client.post("/api/try-on")
    assert response.status_code == 400
    assert response.json() == {"error": "Unknown product."}


def test_formats_ai_sdk_file_output_for_the_browser() -> None:
    expected = "data:image/png;base64,aW1hZ2U="
    assert _image_data_uri("aW1hZ2U=", "image/png") == expected
    assert _image_data_uri(b"image", "image/png") == expected
    assert _image_data_uri(expected, "image/png") == expected


def test_try_on_uses_typed_ai_sdk_messages(monkeypatch: MonkeyPatch) -> None:
    @dataclass
    class CapturedCall:
        emitted: bool = False
        model: ai.Model | None = None
        messages: list[Message] | None = None
        params: ai.InferenceRequestParams | None = None

    captured = CapturedCall()

    class FakeStream:
        async def __aenter__(self) -> "FakeStream":
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

        def __aiter__(self) -> AsyncIterator[ai.events.FileEvent]:
            return self

        async def __anext__(self) -> ai.events.FileEvent:
            if captured.emitted:
                raise StopAsyncIteration
            captured.emitted = True
            return ai.events.FileEvent(media_type="image/png", data="aW1hZ2U=")

    def fake_stream(
        model: ai.Model,
        messages: list[Message],
        *,
        params: ai.InferenceRequestParams,
    ) -> FakeStream:
        captured.model = model
        captured.messages = messages
        captured.params = params
        return FakeStream()

    monkeypatch.setenv("AI_GATEWAY_API_KEY", "test-key")
    monkeypatch.setattr("app.ai.stream", fake_stream)

    image = asyncio.run(
        _generate_try_on(
            b"person",
            "image/jpeg",
            _products()[0],
            "test-visitor",
        )
    )

    assert image == "data:image/png;base64,aW1hZ2U="
    assert captured.model is not None
    assert captured.params is not None
    assert captured.messages is not None
    assert captured.model.id == "google/gemini-3.1-flash-image-preview"
    assert captured.params.safety_identifier == "test-visitor"
    assert len(captured.messages[0].files) == 2


def test_sliding_window_rate_limiter() -> None:
    async def scenario() -> None:
        limiter = SlidingWindowRateLimiter(limit=2, window_seconds=10)
        assert not await limiter.is_limited("visitor", now=0)
        assert not await limiter.is_limited("visitor", now=1)
        assert await limiter.is_limited("visitor", now=2)
        assert not await limiter.is_limited("visitor", now=11)

    asyncio.run(scenario())


def test_startup_loads_gateway_key_from_macos_keychain(
    monkeypatch: MonkeyPatch,
) -> None:
    calls: list[tuple[list[str], dict[str, object]]] = []

    def fake_run(
        args: list[str], **kwargs: object
    ) -> startup.subprocess.CompletedProcess[str]:
        calls.append((args, kwargs))
        return startup.subprocess.CompletedProcess(args, 0, stdout="test-key\n")

    monkeypatch.delenv("AI_GATEWAY_API_KEY", raising=False)
    monkeypatch.delenv("VERCEL_OIDC_TOKEN", raising=False)
    monkeypatch.delenv("VERCEL", raising=False)
    monkeypatch.setenv("USER", "test-user")
    monkeypatch.setattr(startup.sys, "platform", "darwin")
    monkeypatch.setattr(startup.shutil, "which", lambda _name: "/usr/bin/security")
    monkeypatch.setattr(startup.subprocess, "run", fake_run)

    assert startup.load_gateway_key_from_keychain()
    assert startup.os.environ["AI_GATEWAY_API_KEY"] == "test-key"
    assert calls[0][0] == [
        "/usr/bin/security",
        "find-generic-password",
        "-a",
        "test-user",
        "-s",
        "AI_GATEWAY_API_KEY",
        "-w",
    ]
    assert calls[0][1]["capture_output"] is True
    assert "test-key" not in repr(calls)


def test_startup_preserves_existing_gateway_credentials(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("AI_GATEWAY_API_KEY", "existing-key")

    def unexpected_run(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("Keychain should not be read")

    monkeypatch.setattr(startup.subprocess, "run", unexpected_run)
    assert not startup.load_gateway_key_from_keychain()
    assert startup.os.environ["AI_GATEWAY_API_KEY"] == "existing-key"


def test_fastapi_lifespan_runs_credential_bootstrap(
    monkeypatch: MonkeyPatch,
) -> None:
    calls: list[str] = []
    monkeypatch.setattr(
        app_module,
        "load_gateway_key_from_keychain",
        lambda: calls.append("loaded"),
    )

    with TestClient(app_module.app) as lifespan_client:
        assert lifespan_client.get("/a").status_code == 200

    assert calls == ["loaded"]
