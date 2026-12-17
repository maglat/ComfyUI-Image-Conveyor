"""Image Picker — simplified reference-image picker node.

A stripped-down sibling of ImageConveyor:
  * no queue / conveyor / pending-processed states,
  * 15 persistent reference slots (`ref_image_1` .. `ref_image_15`),
  * images are assigned by dragging them from the folder browser into a slot,
  * on run the node simply loads whatever is in the slots and passes the IMAGE tensors on.

Folder browsing (subfolders, up-navigation, folder creation) lives in the frontend
(`web/image_picker.js`) and uses the existing `/image-conveyor/input-files`,
`/image-conveyor/input-directories` and `/image-conveyor/thumbnail` routes plus the new
`/image-conveyor-picker/mkdir` route.
"""

import hashlib
import json
import os
from pathlib import PurePosixPath, PureWindowsPath
from typing import Any, Dict, List, Optional

import folder_paths
import nodes

_PICKER_SLOT_COUNT = 15
_STATE_VERSION = 1
_SUPPORTED_IMAGE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".avif"
}
_INPUT_SUFFIX = " [input]"
_OUTPUT_SUFFIX = " [output]"


def _default_state() -> Dict[str, Any]:
    return {"version": _STATE_VERSION, "slots": [None] * _PICKER_SLOT_COUNT}


def _normalize_slot(value: Any) -> Optional[Dict[str, str]]:
    if not isinstance(value, dict):
        return None
    annotated = str(value.get("annotated", "")).strip()
    storage_type = ""
    suffix = ""
    for candidate_suffix, candidate_type in (
        (_INPUT_SUFFIX, "input"),
        (_OUTPUT_SUFFIX, "output"),
    ):
        if annotated.endswith(candidate_suffix):
            suffix = candidate_suffix
            storage_type = candidate_type
            break
    if not storage_type:
        return None
    relative_path = annotated[: -len(suffix)].strip().replace("\\", "/")
    posix = PurePosixPath(relative_path)
    windows = PureWindowsPath(relative_path)
    parts = relative_path.split("/")
    if (
        not relative_path
        or posix.is_absolute()
        or windows.is_absolute()
        or windows.drive
        or any(part in {"", ".", ".."} for part in parts)
        or _suffix_lower(relative_path) not in _SUPPORTED_IMAGE_EXTENSIONS
    ):
        return None
    declared_type = str(value.get("type", storage_type)).strip().lower() or storage_type
    if declared_type != storage_type:
        return None
    parent = "" if str(posix.parent) == "." else str(posix.parent)
    return {
        "annotated": f"{relative_path}{suffix}",
        "filename": posix.name,
        "subfolder": parent,
        "type": storage_type,
    }


def _suffix_lower(relative_path: str) -> str:
    return os.path.splitext(relative_path)[1].lower()


def _normalize_state(raw: Any) -> Dict[str, Any]:
    data: Any = {}
    if isinstance(raw, str) and raw.strip():
        try:
            data = json.loads(raw)
        except Exception:
            data = {}
    slots_raw = data.get("slots") if isinstance(data, dict) else []
    slots: List[Optional[Dict[str, str]]] = []
    for index in range(_PICKER_SLOT_COUNT):
        value = slots_raw[index] if isinstance(slots_raw, list) and index < len(slots_raw) else None
        slots.append(_normalize_slot(value))
    return {"version": _STATE_VERSION, "slots": slots}


class ImagePicker:
    CATEGORY = "image"
    FUNCTION = "load_images"
    RETURN_TYPES = ("IMAGE",) * _PICKER_SLOT_COUNT
    RETURN_NAMES = tuple(f"ref_image_{index}" for index in range(1, _PICKER_SLOT_COUNT + 1))
    DESCRIPTION = (
        "Pick up to 15 reference images from the ComfyUI input folder by dragging them into "
        "slots. No queue, no status — on run every filled slot is passed on as IMAGE."
    )
    SEARCH_ALIASES = [
        "image picker",
        "reference images",
        "input folder browser",
        "ref image slots",
        "drag and drop references",
    ]

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "state_json": (
                    "STRING",
                    {
                        "default": json.dumps(_default_state(), separators=(",", ":")),
                        "multiline": True,
                    },
                ),
            }
        }

    @classmethod
    def IS_CHANGED(cls, state_json: Any):
        state = _normalize_state(state_json)
        hasher = hashlib.sha256()
        for index, slot in enumerate(state["slots"]):
            if slot is None:
                hasher.update(f"|{index}|empty".encode("utf-8"))
                continue
            annotated = slot["annotated"]
            try:
                path = folder_paths.get_annotated_filepath(annotated)
                stat = os.stat(path)
                hasher.update(
                    f"|{index}|{annotated}|{stat.st_size}|{stat.st_mtime_ns}".encode("utf-8")
                )
            except Exception:
                hasher.update(f"|{index}|missing|{annotated}".encode("utf-8"))
        return hasher.hexdigest()

    @classmethod
    def VALIDATE_INPUTS(cls, state_json: Any):
        state = _normalize_state(state_json)
        for index, slot in enumerate(state["slots"]):
            if slot is None:
                continue
            if not folder_paths.exists_annotated_filepath(slot["annotated"]):
                return f"Image Picker: slot {index + 1} is missing '{slot['annotated']}'."
        return True

    def load_images(self, state_json: Any):
        state = _normalize_state(state_json)
        loader = nodes.LoadImage()
        cache: Dict[str, Any] = {}
        outputs: List[Any] = []
        for slot in state["slots"]:
            if slot is None:
                outputs.append(None)
                continue
            annotated = slot["annotated"]
            if annotated not in cache:
                image, _mask = loader.load_image(annotated)
                cache[annotated] = image
            outputs.append(cache[annotated])
        return tuple(outputs)


NODE_CLASS_MAPPINGS = {
    "ImagePicker": ImagePicker,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImagePicker": "Image Picker",
}
