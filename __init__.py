import logging

from . import image_conveyor as _image_conveyor
from . import image_conveyor_drag_v2_ops as _image_conveyor_drag_v2_ops
from . import image_picker as _image_picker
from .image_conveyor import NODE_CLASS_MAPPINGS as _CONVEYOR_CLASS_MAPPINGS
from .image_conveyor import NODE_DISPLAY_NAME_MAPPINGS as _CONVEYOR_DISPLAY_MAPPINGS
from .image_conveyor_character_consistency import install_character_consistency
from .image_conveyor_drag_v2_ops import register_drag_routes
from .image_conveyor_library_ops import register_library_routes
from .image_conveyor_server import register_routes
from .image_conveyor_toggle_runtime import install_toggle_runtime
from .image_picker_server import register_picker_routes

WEB_DIRECTORY = "./web"
LOGGER = logging.getLogger(__name__)

install_toggle_runtime(_image_conveyor)
install_character_consistency(_image_conveyor_drag_v2_ops)

NODE_CLASS_MAPPINGS = {**_CONVEYOR_CLASS_MAPPINGS, **_image_picker.NODE_CLASS_MAPPINGS}
NODE_DISPLAY_NAME_MAPPINGS = {
    **_CONVEYOR_DISPLAY_MAPPINGS,
    **_image_picker.NODE_DISPLAY_NAME_MAPPINGS,
}


def _register_route_group(name, register):
    try:
        register()
    except Exception:
        LOGGER.exception("Image Conveyor: failed to register %s HTTP routes.", name)


_register_route_group("core", register_routes)
_register_route_group("library", register_library_routes)
_register_route_group("drag", register_drag_routes)
_register_route_group("picker", register_picker_routes)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
