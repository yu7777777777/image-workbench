import hashlib
import threading
import time

from services.protocol import conversation, openai_v1_image_generations


def _reset_tokenizer_state(monkeypatch, cache_dir):
    monkeypatch.setenv("TIKTOKEN_CACHE_DIR", str(cache_dir))
    monkeypatch.setattr(conversation, "_tokenizers", {})
    monkeypatch.setattr(conversation, "_tokenizer_retry_after", {})
    monkeypatch.setattr(conversation, "_tokenizer_loading", set())


def test_offline_tokenizer_keeps_completed_image_and_reuses_fallback(monkeypatch, tmp_path):
    attempts = []
    attempted = threading.Event()

    def offline(name):
        attempts.append(name)
        attempted.set()
        raise OSError("DNS unavailable")

    _reset_tokenizer_state(monkeypatch, tmp_path)
    monkeypatch.setattr(conversation.tiktoken, "get_encoding", offline)
    image = {"url": "https://example.test/image.png"}
    monkeypatch.setattr(openai_v1_image_generations, "stream_image_outputs_with_pool", lambda *_a, **_kw: iter(()))
    monkeypatch.setattr(openai_v1_image_generations, "collect_image_outputs", lambda _: {"data": [image]})

    result = openai_v1_image_generations.handle({"model": "gpt-image-2", "prompt": "蓝点 ABC"})
    assert result["data"] == [image]
    assert result["usage"]["input_tokens_details"]["text_tokens"] == 4
    assert attempted.wait(timeout=2.0)
    # Wait briefly for finally block to record retry_after and clear loading set.
    deadline = time.monotonic() + 1.0
    while "o200k_base" in conversation._tokenizer_loading and time.monotonic() < deadline:
        time.sleep(0.01)
    assert conversation.count_message_text_tokens([{"role": "user", "content": "测试"}], "auto") > 0
    assert conversation.count_text_tokens("", "auto") == 0
    assert attempts == ["o200k_base"]


def test_cache_miss_never_blocks_request_and_warms_up_in_background(monkeypatch, tmp_path):
    started = threading.Event()
    release = threading.Event()
    attempts = []

    class ExactEncoding:
        def encode_ordinary(self, text):
            return [1, 2, 3, 4, 5]

    def slow_download(name):
        attempts.append(name)
        started.set()
        release.wait(timeout=5.0)
        return ExactEncoding()

    _reset_tokenizer_state(monkeypatch, tmp_path)
    monkeypatch.setattr(conversation.tiktoken, "get_encoding", slow_download)
    image = {"url": "https://example.test/cat.png"}
    monkeypatch.setattr(openai_v1_image_generations, "stream_image_outputs_with_pool", lambda *_a, **_kw: iter(()))
    monkeypatch.setattr(openai_v1_image_generations, "collect_image_outputs", lambda _: {"data": [image]})

    t0 = time.monotonic()
    result = openai_v1_image_generations.handle({"model": "gpt-image-2", "prompt": "一只猫"})
    elapsed = time.monotonic() - t0
    assert elapsed < 0.5
    assert result["data"] == [image]
    assert result["usage"]["input_tokens_details"]["text_tokens"] > 0

    # Concurrent second call while still downloading must not spawn a duplicate download.
    assert conversation.encoding_for_model("gpt-image-2") is None
    assert started.wait(timeout=2.0)
    assert attempts == ["o200k_base"]

    release.set()
    deadline = time.monotonic() + 2.0
    while conversation.encoding_for_model("gpt-image-2") is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert conversation.count_text_tokens("一只猫", "gpt-image-2") == 5


def test_local_cache_hit_loads_synchronously_without_network(monkeypatch, tmp_path):
    class CachedEncoding:
        def encode_ordinary(self, text):
            return [10, 20, 30]

    _reset_tokenizer_state(monkeypatch, tmp_path)
    blob_url = conversation._ENCODING_BLOB_URLS["o200k_base"]
    cache_key = hashlib.sha1(blob_url.encode()).hexdigest()
    (tmp_path / cache_key).write_bytes(b"cached-bpe-data")

    calls = []
    monkeypatch.setattr(conversation.tiktoken, "get_encoding", lambda name: (calls.append(name) or CachedEncoding()))

    assert conversation.count_text_tokens("测试", "gpt-image-2") == 3
    assert calls == ["o200k_base"]


def test_configure_tiktoken_cache_dir_defaults_to_data_dir(monkeypatch, tmp_path):
    monkeypatch.delenv("TIKTOKEN_CACHE_DIR", raising=False)
    monkeypatch.delenv("DATA_GYM_CACHE_DIR", raising=False)
    monkeypatch.setattr(conversation, "DATA_DIR", tmp_path)

    cache_dir = conversation.configure_tiktoken_cache_dir()
    expected = tmp_path / "tiktoken_cache"
    assert cache_dir == expected
    assert expected.is_dir()
    assert conversation.os.environ["TIKTOKEN_CACHE_DIR"] == str(expected)


def test_loaded_tokenizer_retains_exact_count_for_ordinary_text(monkeypatch):
    class ExactEncoding:
        def encode_ordinary(self, text):
            assert text == "<|endoftext|>"
            return [1, 2]

    monkeypatch.setattr(conversation, "_tokenizers", {"o200k_base": ExactEncoding()})
    assert conversation.count_text_tokens("<|endoftext|>", "auto") == 2
