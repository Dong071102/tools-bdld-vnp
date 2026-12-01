"""Giải captcha đăng nhập BCCP VNPost bằng AI vision (OpenAI-compatible Chat Completions API)."""
import json
import os
import re

import requests

DEFAULT_AI_URL = "https://api.xah.io/v1/chat/completions"
DEFAULT_AI_MODEL = "pandaka/deepseek-v4.1-flash-1017"
DEFAULT_AI_TIMEOUT = 120
_http = requests.Session()

PROMPT = (
    "Đây là ảnh captcha. Chỉ trả về đúng chuỗi mã ký tự trong hình ảnh "
    "(giữ nguyên chữ hoa/chữ thường), không thêm bất kỳ thông tin, giải thích, "
    "dấu câu hay khoảng trắng nào khác."
)


class CaptchaRateLimitError(RuntimeError):
    """Báo hiệu provider AI đang giới hạn lượt gọi (HTTP 429)."""


def _extract_text_from_response(res: requests.Response) -> str:
    """Hỗ trợ cả phản hồi JSON chuẩn lẫn SSE (text/event-stream / data: {...})."""
    body = res.text.strip()
    if not body:
        return ""

    # Trường hợp JSON chuẩn
    if body.startswith("{"):
        data = json.loads(body)
        if "error" in data and not data.get("choices"):
            err = data["error"]
            msg = err.get("message") if isinstance(err, dict) else str(err)
            raise RuntimeError(f"AI trả lỗi: {msg}")
        choices = data.get("choices") or []
        if choices:
            msg = choices[0].get("message") or {}
            return msg.get("content") or ""
        return ""

    # Trường hợp SSE stream (data: {...})
    parts = []
    last_error = None
    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            chunk = json.loads(payload)
        except json.JSONDecodeError:
            continue
        if "error" in chunk:
            err = chunk["error"]
            last_error = err.get("message") if isinstance(err, dict) else str(err)
            continue
        for choice in chunk.get("choices") or []:
            delta = choice.get("delta") or {}
            content = delta.get("content")
            if content:
                parts.append(content)
            else:
                msg = choice.get("message") or {}
                if msg.get("content"):
                    parts.append(msg["content"])

    text = "".join(parts)
    if not text and last_error:
        raise RuntimeError(f"AI trả lỗi: {last_error}")
    return text


def solve_captcha(image: str) -> str:
    """image: data URL (data:image/...;base64,...) hoặc chuỗi base64 PNG/JPEG."""
    api_url = (os.getenv("CAPTCHA_AI_URL") or DEFAULT_AI_URL).strip()
    model = (os.getenv("CAPTCHA_AI_MODEL") or DEFAULT_AI_MODEL).strip()
    api_key = (os.getenv("CAPTCHA_AI_API_KEY") or os.getenv("CAPTCHA_AI_TOKEN") or "").strip()
    timeout = int(os.getenv("CAPTCHA_AI_TIMEOUT") or DEFAULT_AI_TIMEOUT)
    if not api_key:
        raise RuntimeError("Chưa cấu hình biến môi trường CAPTCHA_AI_API_KEY (hoặc CAPTCHA_AI_TOKEN).")

    if not image.startswith("data:"):
        image = f"data:image/png;base64,{image}"

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": model,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {"url": image}},
            ],
        }],
    }

    res = _http.post(api_url, headers=headers, json=payload, timeout=timeout)
    if res.status_code == 429:
        raise CaptchaRateLimitError(res.text[:300])
    if not res.ok:
        raise RuntimeError(f"AI trả HTTP {res.status_code}: {res.text[:300]}")

    text = _extract_text_from_response(res)
    # Phòng khi model vẫn trả kèm chữ thừa: lấy cụm chữ-số dài nhất
    tokens = re.findall(r"[A-Za-z0-9]+", text)
    return max(tokens, key=len) if tokens else ""
