"""
多模态图片编辑 API：提示词澄清（可选）+ 图像编辑/生成结果返回。
"""
from __future__ import annotations

import base64
import io
import json
import re
from typing import Any, Optional

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings

try:
    from PIL import Image

    # 允许较高分辨率上传图（2K/4K 等），避免触及 Pillow 默认解压像素上限
    Image.MAX_IMAGE_PIXELS = max(Image.MAX_IMAGE_PIXELS, 120_000_000)
except ImportError:
    Image = None  # type: ignore

from model_presets import model_options_payload


class Settings(BaseSettings):
    openai_api_key: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    class Config:
        env_file = ".env"
        extra = "ignore"


settings = Settings()
app = FastAPI(title="Multimodal Image Editor API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- Models ---


class ProviderConfig(BaseModel):
    """OpenAI 兼容网关：base_url 含 /v1 或不包含均可，后端会规范化。"""

    base_url: str = Field(..., description="例如 https://api.openai.com/v1")
    api_key: str = Field(default="", description="Bearer Token")
    model: str = Field(..., description="模型名")


class RefineRequest(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    user_prompt: str
    provider: ProviderConfig


REFINE_SYSTEM = """你是图像编辑助手。用户的修改要求可能简短、模糊、有歧义或不够专业。
请结合图片的实际内容，将用户要求改写为**一条**清晰、具体、可执行的图像编辑指令（使用中文）。
只输出改写后的指令本身，不要前缀说明，不要 Markdown，不要多余解释。"""


class EditRequest(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    prompt: str
    """已澄清后的提示词，或用户直接输入的提示词。"""
    provider: ProviderConfig
    use_openai_images_edits: bool = True
    """为 True 时调用 OpenAI 官方 /images/edits（需支持该接口的网关与模型）。"""
    size: str = "1024x1024"
    """出图尺寸，如 1024x1024、2048x2048；能否使用取决于上游模型/网关。"""


class CustomEditRequest(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    prompt: str
    endpoint_url: str = Field(..., description="完整 URL，POST JSON")
    api_key: str = ""
    extra_headers: dict[str, str] = Field(default_factory=dict)
    extra_json: dict[str, Any] = Field(default_factory=dict)


def _normalize_base(url: str) -> str:
    u = url.rstrip("/")
    if not u.endswith("/v1"):
        u = u + "/v1"
    return u


def _images_edits_url(base_v1: str) -> str:
    """OpenAI 图像编辑接口：{origin}/v1/images/edits"""
    b = base_v1.rstrip("/")
    if b.endswith("/v1"):
        root = b[:-3].rstrip("/")
    else:
        root = b
    return f"{root}/v1/images/edits"


def _strip_data_url(b64: str) -> str:
    if "base64," in b64:
        return b64.split("base64,", 1)[-1].strip()
    return b64.strip()


_SIZE_RE = re.compile(r"^(\d{2,5})[xX×](\d{2,5})$")


def _validate_output_size(size: str) -> str:
    """校验出图宽高字符串，支持 2K 等较大尺寸（是否被上游接受取决于模型）。"""
    s = (size or "").strip().replace("×", "x").lower()
    m = _SIZE_RE.match(s)
    if not m:
        raise HTTPException(400, "size 格式应为 宽x高，例如 2048x2048")
    w, h = int(m.group(1)), int(m.group(2))
    if w < 64 or h < 64 or w > 8192 or h > 8192:
        raise HTTPException(400, "单边边长需在 64～8192 像素之间")
    return f"{w}x{h}"


def _decode_image_bytes(image_base64: str, mime: str) -> bytes:
    raw = base64.b64decode(_strip_data_url(image_base64))
    if Image is None:
        return raw
    try:
        im = Image.open(io.BytesIO(raw))
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA")
        # DALL·E 2 编辑要求正方形 PNG
        w, h = im.size
        side = max(w, h)
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(im, ((side - w) // 2, (side - h) // 2))
        buf = io.BytesIO()
        canvas.save(buf, format="PNG")
        return buf.getvalue()
    except Exception:
        return raw


def _extract_b64_from_chat_content(text: str) -> Optional[str]:
    if not text:
        return None
    m = re.search(r"data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)", text, re.I)
    if m:
        return re.sub(r"\s+", "", m.group(1))
    m2 = re.search(r"!\[[^\]]*\]\((data:image/[^)]+)\)", text)
    if m2 and "base64," in m2.group(1):
        return _strip_data_url(m2.group(1))
    return None


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/model-options")
def model_options():
    """返回澄清用 / 出图用可选模型列表；可在同目录 model_presets.json 中扩展。"""
    return model_options_payload()


@app.post("/api/refine-prompt")
async def refine_prompt(body: RefineRequest):
    if not body.user_prompt.strip():
        raise HTTPException(400, "user_prompt 不能为空")
    base = _normalize_base(body.provider.base_url)
    key = body.provider.api_key or settings.openai_api_key
    if not key:
        raise HTTPException(400, "缺少 api_key")

    img_url = f"data:{body.mime_type};base64,{_strip_data_url(body.image_base64)}"
    payload = {
        "model": body.provider.model,
        "messages": [
            {"role": "system", "content": REFINE_SYSTEM},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"用户原始修改要求：\n{body.user_prompt.strip()}"},
                    {"type": "image_url", "image_url": {"url": img_url}},
                ],
            },
        ],
        "max_tokens": 1024,
        "temperature": 0.3,
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=120.0) as client:
        r = await client.post(f"{base}/chat/completions", json=payload, headers=headers)
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.text[:2000])
    data = r.json()
    try:
        text = data["choices"][0]["message"]["content"]
        if isinstance(text, list):
            text = "".join(
                p.get("text", "") if isinstance(p, dict) else str(p) for p in text
            )
    except (KeyError, IndexError, TypeError):
        raise HTTPException(502, "无法解析模型返回")
    refined = (text or "").strip()
    if not refined:
        raise HTTPException(502, "模型未返回有效文本")
    return {"refined_prompt": refined}


@app.post("/api/edit-image")
async def edit_image(body: EditRequest):
    if not body.prompt.strip():
        raise HTTPException(400, "prompt 不能为空")
    key = body.provider.api_key or settings.openai_api_key
    if not key:
        raise HTTPException(400, "缺少 api_key")

    out_size = _validate_output_size(body.size)
    base = _normalize_base(body.provider.base_url)
    png_bytes = _decode_image_bytes(body.image_base64, body.mime_type)

    if body.use_openai_images_edits:
        url = _images_edits_url(base)
        files = {
            "image": ("edit.png", png_bytes, "image/png"),
            "prompt": (None, body.prompt.strip()),
            "model": (None, body.provider.model),
            "size": (None, out_size),
            "n": (None, "1"),
        }
        headers = {"Authorization": f"Bearer {key}"}
        async with httpx.AsyncClient(timeout=180.0) as client:
            r = await client.post(url, files=files, headers=headers)
        if r.status_code >= 400:
            raise HTTPException(r.status_code, r.text[:2000])
        out = r.json()
        b64 = None
        try:
            arr = out.get("data") or []
            if arr:
                b64 = arr[0].get("b64_json")
                url_img = arr[0].get("url")
                if not b64 and url_img:
                    async with httpx.AsyncClient(timeout=60.0) as c2:
                        img = await c2.get(url_img)
                        img.raise_for_status()
                        b64 = base64.b64encode(img.content).decode("ascii")
        except Exception:
            pass
        if not b64:
            raise HTTPException(502, f"无法解析图像接口返回: {json.dumps(out)[:800]}")
        return {"mime_type": "image/png", "image_base64": b64}

    # OpenAI 兼容 chat：部分厂商在 content 中返回图片或链接
    img_url = f"data:{body.mime_type};base64,{_strip_data_url(body.image_base64)}"
    payload = {
        "model": body.provider.model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": f"请根据以下要求编辑或生成图像，并直接给出结果图（若无法出图请说明）：\n{body.prompt.strip()}",
                    },
                    {"type": "image_url", "image_url": {"url": img_url}},
                ],
            }
        ],
        "max_tokens": 4096,
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=180.0) as client:
        r = await client.post(f"{base}/chat/completions", json=payload, headers=headers)
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.text[:2000])
    data = r.json()
    try:
        msg = data["choices"][0]["message"]
        content = msg.get("content")
        if isinstance(content, list):
            text = "".join(
                p.get("text", "") if isinstance(p, dict) else str(p) for p in content
            )
        else:
            text = content or ""
    except (KeyError, IndexError, TypeError):
        text = ""
    extracted = _extract_b64_from_chat_content(text)
    if extracted:
        return {"mime_type": "image/png", "image_base64": extracted, "raw_text": text[:500]}
    raise HTTPException(
        502,
        "当前「对话」路径未从回复中解析到图片。请改用「OpenAI 图像编辑」或自定义 JSON 接口。",
    )


@app.post("/api/custom-edit")
async def custom_edit(body: CustomEditRequest):
    if not body.endpoint_url.strip():
        raise HTTPException(400, "endpoint_url 不能为空")
    payload = {
        "image_base64": _strip_data_url(body.image_base64),
        "mime_type": body.mime_type,
        "prompt": body.prompt.strip(),
        **body.extra_json,
    }
    headers = {"Content-Type": "application/json", **body.extra_headers}
    if body.api_key:
        headers.setdefault("Authorization", f"Bearer {body.api_key}")
    async with httpx.AsyncClient(timeout=180.0) as client:
        r = await client.post(body.endpoint_url.strip(), json=payload, headers=headers)
    if r.status_code >= 400:
        raise HTTPException(r.status_code, r.text[:2000])
    try:
        data = r.json()
    except Exception:
        raise HTTPException(502, "响应不是 JSON")
    b64 = (
        data.get("image_base64")
        or data.get("b64_json")
        or (data.get("data") or [{}])[0].get("b64_json")
    )
    mime = data.get("mime_type") or "image/png"
    if b64:
        return {"mime_type": mime, "image_base64": b64}
    url = data.get("url") or (data.get("data") or [{}])[0].get("url")
    if url:
        async with httpx.AsyncClient(timeout=60.0) as c2:
            img = await c2.get(url)
            img.raise_for_status()
            b64 = base64.b64encode(img.content).decode("ascii")
        return {"mime_type": mime, "image_base64": b64}
    raise HTTPException(502, "未在 JSON 中找到 image_base64 / b64_json / url")


class PipelineRequest(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    user_prompt: str
    refine_provider: Optional[ProviderConfig] = None
    """若提供则先执行澄清。"""
    edit_provider: ProviderConfig
    use_openai_images_edits: bool = True
    size: str = "1024x1024"


@app.post("/api/pipeline")
async def pipeline(body: PipelineRequest):
    prompt = body.user_prompt.strip()
    if not prompt:
        raise HTTPException(400, "user_prompt 不能为空")

    if body.refine_provider:
        refined = await refine_prompt(
            RefineRequest(
                image_base64=body.image_base64,
                mime_type=body.mime_type,
                user_prompt=prompt,
                provider=body.refine_provider,
            )
        )
        prompt = refined["refined_prompt"]

    edited = await edit_image(
        EditRequest(
            image_base64=body.image_base64,
            mime_type=body.mime_type,
            prompt=prompt,
            provider=body.edit_provider,
            use_openai_images_edits=body.use_openai_images_edits,
            size=body.size,
        )
    )
    return {"refined_prompt": prompt if body.refine_provider else None, **edited}

