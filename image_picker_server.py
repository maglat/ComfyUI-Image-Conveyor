"""HTTP routes for the Image Picker node.

Generic folder/file operations for both the ComfyUI input and output directories:
  GET  /image-conveyor-picker/files?root=input|output
  GET  /image-conveyor-picker/directories?root=input|output
  GET  /image-conveyor-picker/thumbnail?root=..&relative_path=..&size=..
  POST /image-conveyor-picker/mkdir   {root, parent, name}
  POST /image-conveyor-picker/move    {root, relative_paths, destination_subfolder}
  POST /image-conveyor-picker/delete  {root, relative_paths}
"""

import hashlib
import logging
import os
import shutil
import tempfile

LOGGER = logging.getLogger(__name__)
_ROUTES_REGISTERED = False

_SUPPORTED_IMAGE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".avif"
}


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

    def root_directory(root: str) -> str:
        if root == "output":
            return os.path.realpath(folder_paths.get_output_directory())
        return os.path.realpath(folder_paths.get_input_directory())

    def normalize_root(value) -> str:
        root = str(value or "input").strip().lower()
        return "output" if root == "output" else "input"

    def normalize_relative(value, *, allow_empty: bool = False) -> str:
        relative = str(value or "").strip().replace("\\", "/").strip("/")
        if not relative:
            if allow_empty:
                return ""
            raise ValueError("Empty path.")
        parts = relative.split("/")
        if any(part in {"", ".", ".."} for part in parts):
            raise ValueError("Invalid path.")
        return relative

    def resolve_under(root_dir: str, relative: str) -> str:
        target = os.path.realpath(os.path.join(root_dir, relative)) if relative else root_dir
        if target != root_dir and not target.startswith(root_dir + os.sep):
            raise ValueError("Path escapes its root directory.")
        return target

    def invalidate_input_caches() -> None:
        try:
            service = core.get_service(folder_paths)
            library_ops._invalidate_library_snapshot(service)
        except Exception:
            LOGGER.warning("Image Picker could not invalidate input caches.", exc_info=True)

    @routes.get("/image-conveyor-picker/files")
    async def image_picker_files(request):
        root = normalize_root(request.rel_url.query.get("root"))
        root_dir = root_directory(root)
        files = []
        for dirpath, dirnames, filenames in os.walk(root_dir):
            dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
            rel_dir = os.path.relpath(dirpath, root_dir).replace("\\", "/")
            if rel_dir == ".":
                rel_dir = ""
            for filename in filenames:
                if filename.startswith("."):
                    continue
                if os.path.splitext(filename)[1].lower() not in _SUPPORTED_IMAGE_EXTENSIONS:
                    continue
                full_path = os.path.join(dirpath, filename)
                try:
                    stat = os.stat(full_path)
                except OSError:
                    continue
                files.append(
                    {
                        "filename": filename,
                        "subfolder": rel_dir,
                        "relative_path": f"{rel_dir}/{filename}" if rel_dir else filename,
                        "type": root,
                        "size": stat.st_size,
                        "mtime_ns": stat.st_mtime_ns,
                    }
                )
        return web.json_response({"files": files})

    @routes.get("/image-conveyor-picker/directories")
    async def image_picker_directories(request):
        root = normalize_root(request.rel_url.query.get("root"))
        root_dir = root_directory(root)
        directories = []
        for dirpath, dirnames, _filenames in os.walk(root_dir):
            dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
            rel_dir = os.path.relpath(dirpath, root_dir).replace("\\", "/")
            if rel_dir == ".":
                continue
            directories.append(rel_dir)
        directories.sort(key=lambda value: (value.casefold(), value))
        return web.json_response({"directories": directories})

    @routes.get("/image-conveyor-picker/thumbnail")
    async def image_picker_thumbnail(request):
        root = normalize_root(request.rel_url.query.get("root"))
        root_dir = root_directory(root)
        try:
            relative = normalize_relative(request.rel_url.query.get("relative_path", ""))
            requested_size = int(request.rel_url.query.get("size", "128"))
        except ValueError:
            return web.json_response({"error": "Invalid thumbnail request."}, status=400)
        requested_size = max(64, min(512, requested_size))
        source_path = resolve_under(root_dir, relative)
        if not os.path.isfile(source_path):
            return web.Response(status=404)
        try:
            stat = os.stat(source_path)
            cache_key = hashlib.sha256(
                f"{source_path}|{stat.st_mtime_ns}|{stat.st_size}|{requested_size}".encode("utf-8")
            ).hexdigest()
            cache_dir = os.path.join(tempfile.gettempdir(), "image_picker_thumbs")
            os.makedirs(cache_dir, exist_ok=True)
            thumb_path = os.path.join(cache_dir, f"{cache_key}.webp")
            if not os.path.exists(thumb_path):
                from PIL import Image, ImageOps

                with Image.open(source_path) as image:
                    image = ImageOps.exif_transpose(image)
                    image.thumbnail((requested_size, requested_size))
                    if image.mode not in ("RGB", "RGBA"):
                        image = image.convert("RGB")
                    image.save(thumb_path, format="WEBP", quality=80)
        except Exception:
            LOGGER.warning("Image Picker thumbnail generation failed.", exc_info=True)
            return web.Response(status=415)
        return web.FileResponse(
            thumb_path,
            headers={
                "Content-Type": "image/webp",
                "Content-Disposition": "inline",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=31536000, immutable",
            },
        )

    @routes.post("/image-conveyor-picker/mkdir")
    async def image_picker_mkdir(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Malformed request."}, status=400)
        if not isinstance(payload, dict):
            return web.json_response({"error": "Malformed request."}, status=400)

        root = normalize_root(payload.get("root"))
        name = str(payload.get("name", "") or "").strip()
        if (
            not name
            or "/" in name
            or "\\" in name
            or name in {".", ".."}
            or name.startswith(".")
        ):
            return web.json_response({"error": "Invalid folder name."}, status=400)
        try:
            parent = normalize_relative(payload.get("parent", ""), allow_empty=True)
        except ValueError:
            return web.json_response({"error": "Invalid parent path."}, status=400)

        root_dir = root_directory(root)
        target_dir = resolve_under(root_dir, f"{parent}/{name}" if parent else name)
        if os.path.exists(target_dir):
            return web.json_response({"error": f"Folder '{name}' already exists."}, status=409)
        try:
            os.makedirs(target_dir)
        except OSError as exc:
            LOGGER.exception("Image Picker failed to create folder.")
            return web.json_response({"error": str(exc)}, status=500)
        if root == "input":
            invalidate_input_caches()
        subfolder = f"{parent}/{name}" if parent else name
        return web.json_response({"ok": True, "subfolder": subfolder})

    @routes.post("/image-conveyor-picker/move")
    async def image_picker_move(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Malformed request."}, status=400)
        if not isinstance(payload, dict):
            return web.json_response({"error": "Malformed request."}, status=400)

        root = normalize_root(payload.get("root"))
        raw_paths = payload.get("relative_paths")
        if not isinstance(raw_paths, list) or not raw_paths:
            return web.json_response({"error": "No images selected."}, status=400)
        try:
            destination = normalize_relative(payload.get("destination_subfolder", ""), allow_empty=True)
        except ValueError:
            return web.json_response({"error": "Invalid destination folder."}, status=400)

        root_dir = root_directory(root)
        destination_dir = resolve_under(root_dir, destination)
        try:
            os.makedirs(destination_dir, exist_ok=True)
        except OSError as exc:
            return web.json_response({"error": str(exc)}, status=500)

        moved = []
        errors = []
        for raw_path in raw_paths:
            try:
                relative = normalize_relative(raw_path)
                source_path = resolve_under(root_dir, relative)
            except ValueError as exc:
                errors.append({"path": str(raw_path), "error": str(exc)})
                continue
            if not os.path.isfile(source_path):
                errors.append({"path": relative, "error": "File not found."})
                continue
            filename = os.path.basename(source_path)
            target_path = os.path.join(destination_dir, filename)
            if os.path.realpath(target_path) == os.path.realpath(source_path):
                continue
            if os.path.exists(target_path):
                stem, extension = os.path.splitext(filename)
                counter = 1
                while os.path.exists(target_path):
                    target_path = os.path.join(destination_dir, f"{stem}_{counter}{extension}")
                    counter += 1
                filename = os.path.basename(target_path)
            try:
                os.replace(source_path, target_path)
            except OSError as exc:
                errors.append({"path": relative, "error": str(exc)})
                continue
            new_relative = f"{destination}/{filename}" if destination else filename
            moved.append({"from": relative, "to": new_relative})

        if root == "input":
            invalidate_input_caches()
        return web.json_response({"ok": True, "moved": moved, "errors": errors})

    @routes.post("/image-conveyor-picker/delete")
    async def image_picker_delete(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": "Malformed request."}, status=400)
        if not isinstance(payload, dict):
            return web.json_response({"error": "Malformed request."}, status=400)

        root = normalize_root(payload.get("root"))
        raw_paths = payload.get("relative_paths") or []
        raw_folders = payload.get("relative_folders") or []
        if not isinstance(raw_paths, list):
            raw_paths = []
        if not isinstance(raw_folders, list):
            raw_folders = []
        if not raw_paths and not raw_folders:
            return web.json_response({"error": "Nothing selected."}, status=400)

        root_dir = root_directory(root)
        deleted = []
        deleted_folders = []
        errors = []
        for raw_path in raw_paths:
            try:
                relative = normalize_relative(raw_path)
                target_path = resolve_under(root_dir, relative)
            except ValueError as exc:
                errors.append({"path": str(raw_path), "error": str(exc)})
                continue
            if not os.path.isfile(target_path):
                errors.append({"path": relative, "error": "File not found."})
                continue
            try:
                os.remove(target_path)
            except OSError as exc:
                errors.append({"path": relative, "error": str(exc)})
                continue
            deleted.append(relative)

        for raw_folder in raw_folders:
            try:
                relative = normalize_relative(raw_folder)
                target_path = resolve_under(root_dir, relative)
            except ValueError as exc:
                errors.append({"path": str(raw_folder), "error": str(exc)})
                continue
            if target_path == root_dir or not os.path.isdir(target_path):
                errors.append({"path": relative, "error": "Folder not found."})
                continue
            try:
                shutil.rmtree(target_path)
            except OSError as exc:
                errors.append({"path": relative, "error": str(exc)})
                continue
            deleted_folders.append(relative)

        if root == "input":
            invalidate_input_caches()
        return web.json_response(
            {"ok": True, "deleted": deleted, "deleted_folders": deleted_folders, "errors": errors}
        )

    _ROUTES_REGISTERED = True
