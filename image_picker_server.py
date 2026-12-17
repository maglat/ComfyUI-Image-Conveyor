"""HTTP routes for the Image Picker node (folder creation inside the ComfyUI input dir)."""

import logging
import os

LOGGER = logging.getLogger(__name__)
_ROUTES_REGISTERED = False


def register_picker_routes() -> None:
    global _ROUTES_REGISTERED
    if _ROUTES_REGISTERED:
        return

    import folder_paths
    from aiohttp import web
    from server import PromptServer

    from . import image_conveyor_library_ops as library_ops
    from . import image_conveyor_server as core

    routes = PromptServer.instance.routes

    @routes.post("/image-conveyor-picker/mkdir")
    async def image_picker_mkdir(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Malformed request."}, status=400)
        if not isinstance(payload, dict):
            return web.json_response({"error": "Malformed request."}, status=400)

        parent = str(payload.get("parent", "") or "").strip().replace("\\", "/").strip("/")
        name = str(payload.get("name", "") or "").strip()
        if (
            not name
            or "/" in name
            or "\\" in name
            or name in {".", ".."}
            or name.startswith(".")
        ):
            return web.json_response({"error": "Invalid folder name."}, status=400)

        parts = [part for part in parent.split("/") if part]
        if any(part in {".", ".."} for part in parts):
            return web.json_response({"error": "Invalid parent path."}, status=400)

        input_root = os.path.realpath(folder_paths.get_input_directory())
        target_dir = os.path.join(input_root, *parts, name) if parts else os.path.join(input_root, name)
        target_real = os.path.realpath(target_dir)
        if target_real != input_root and not target_real.startswith(input_root + os.sep):
            return web.json_response({"error": "Path escapes the input folder."}, status=400)
        if os.path.exists(target_real):
            return web.json_response({"error": f"Folder '{name}' already exists."}, status=409)

        try:
            os.makedirs(target_real)
        except OSError as exc:
            LOGGER.exception("Image Picker failed to create folder.")
            return web.json_response({"error": str(exc)}, status=500)

        try:
            service = core.get_service(folder_paths)
            library_ops._invalidate_library_snapshot(service)
        except Exception:
            LOGGER.warning("Image Picker could not invalidate the input snapshot.", exc_info=True)

        subfolder = "/".join(parts + [name])
        return web.json_response({"ok": True, "subfolder": subfolder})

    _ROUTES_REGISTERED = True
