"""
可选模型列表：供 GET /api/model-options 使用。
可在同目录下新增 model_presets.json 扩展（见文件内说明）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, TypedDict


class ModelItem(TypedDict, total=False):
    value: str
    label: str
    description: str


# 内置默认（OpenAI 兼容命名，可按网关实际改名）
DEFAULT_REFINE_MODELS: list[ModelItem] = [
    {
        "value": "gpt-4o-mini",
        "label": "gpt-4o-mini（默认，性价比高）",
        "description": "多模态对话，用于澄清/改写指令",
    },
    {
        "value": "gpt-4o",
        "label": "gpt-4o（理解更强）",
        "description": "多模态对话，用于澄清/改写指令",
    },
    {
        "value": "gpt-4-turbo",
        "label": "gpt-4-turbo",
        "description": "若网关仍提供该名称",
    },
]

DEFAULT_IMAGE_MODELS: list[ModelItem] = [
    {
        "value": "dall-e-2",
        "label": "dall-e-2（图像编辑常用）",
        "description": "OpenAI 图像编辑接口",
    },
    {
        "value": "gpt-image-1",
        "label": "gpt-image-1（若网关支持）",
        "description": "以网关文档为准",
    },
]

# 出图尺寸（含 2K）；是否被上游接受取决于模型/网关
DEFAULT_OUTPUT_SIZES: list[dict[str, str]] = [
    {"value": "256x256", "label": "256×256"},
    {"value": "512x512", "label": "512×512"},
    {"value": "1024x1024", "label": "1024×1024（常用）"},
    {"value": "1536x1536", "label": "1536×1536"},
    {"value": "2048x2048", "label": "2048×2048（2K 正方形）"},
    {"value": "2048x1152", "label": "2048×1152（2K 横屏 16∶9）"},
    {"value": "1152x2048", "label": "1152×2048（2K 竖屏 9∶16）"},
    {"value": "2560x1440", "label": "2560×1440（QHD，常称 2K 宽屏）"},
    {"value": "1440x2560", "label": "1440×2560（竖屏 QHD）"},
]


def _dedupe_by_value(items: list[ModelItem]) -> list[ModelItem]:
    seen: set[str] = set()
    out: list[ModelItem] = []
    for it in items:
        v = (it.get("value") or "").strip()
        if not v or v in seen:
            continue
        seen.add(v)
        label = (it.get("label") or v).strip()
        row: ModelItem = {"value": v, "label": label}
        desc = (it.get("description") or "").strip()
        if desc:
            row["description"] = desc
        out.append(row)
    return out


def load_model_lists() -> tuple[list[ModelItem], list[ModelItem]]:
    """
    返回 (澄清用模型列表, 出图用模型列表)。
    若存在 model_presets.json，会在默认列表之后追加其中条目；相同 value 以先出现的为准（默认优先）。
    """
    refine = list(DEFAULT_REFINE_MODELS)
    image = list(DEFAULT_IMAGE_MODELS)
    path = Path(__file__).resolve().with_name("model_presets.json")
    if not path.is_file():
        return _dedupe_by_value(refine), _dedupe_by_value(image)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return _dedupe_by_value(refine), _dedupe_by_value(image)
    if not isinstance(raw, dict):
        return _dedupe_by_value(refine), _dedupe_by_value(image)

    def _extend(key: str, target: list[ModelItem]) -> None:
        extra = raw.get(key)
        if not isinstance(extra, list):
            return
        for x in extra:
            if not isinstance(x, dict):
                continue
            val = str(x.get("value", "")).strip()
            if not val:
                continue
            item: ModelItem = {
                "value": val,
                "label": str(x.get("label") or val).strip(),
            }
            d = str(x.get("description", "")).strip()
            if d:
                item["description"] = d
            target.append(item)

    _extend("refine_models", refine)
    _extend("image_models", image)
    return _dedupe_by_value(refine), _dedupe_by_value(image)


def _dedupe_sizes(items: list[dict[str, str]]) -> list[dict[str, str]]:
    seen: set[str] = set()
    out: list[dict[str, str]] = []
    for it in items:
        v = (it.get("value") or "").strip()
        if not v or v in seen:
            continue
        seen.add(v)
        out.append(
            {
                "value": v,
                "label": (it.get("label") or v).strip(),
            }
        )
    return out


def load_output_sizes() -> list[dict[str, str]]:
    """若 model_presets.json 含 output_sizes，会在默认列表之后追加（同 value 保留先出现的）。"""
    sizes: list[dict[str, str]] = [dict(x) for x in DEFAULT_OUTPUT_SIZES]
    path = Path(__file__).resolve().with_name("model_presets.json")
    if not path.is_file():
        return _dedupe_sizes(sizes)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return _dedupe_sizes(sizes)
    if not isinstance(raw, dict):
        return _dedupe_sizes(sizes)
    extra = raw.get("output_sizes")
    if not isinstance(extra, list):
        return _dedupe_sizes(sizes)
    for x in extra:
        if not isinstance(x, dict):
            continue
        val = str(x.get("value", "")).strip()
        if not val:
            continue
        sizes.append(
            {
                "value": val,
                "label": str(x.get("label") or val).strip(),
            }
        )
    return _dedupe_sizes(sizes)


def model_options_payload() -> dict[str, Any]:
    r, i = load_model_lists()
    return {
        "refine_models": r,
        "image_models": i,
        "output_sizes": load_output_sizes(),
    }
