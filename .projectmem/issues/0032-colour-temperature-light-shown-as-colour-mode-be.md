# #0032 Colour-temperature light shown as colour mode because HA also reports rgb_color in color_temp mode

- 2026-12-22T07:54:13Z `issue`: Colour-temperature light shown as colour mode because HA also reports rgb_color in color_temp mode [backend/app/core/capabilities.py:229]
- 2026-12-22T08:14:37Z `fix`: rgb is None when color_mode is a white mode; test_light_rgb_readback_follows_colour_mode passes [backend/app/core/capabilities.py:229]
