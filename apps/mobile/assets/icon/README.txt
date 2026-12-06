The Android launcher icon (flutter_launcher_icons in pubspec.yaml).

icon.png             The approved ARO AI icon, exactly as supplied (same file as assets/brand/aro_icon.png).
icon_foreground.png  The same icon, scaled into the middle of a transparent square: Android's adaptive icons show only the
                     middle two thirds of the foreground layer, so this keeps the whole icon visible. Background: #000000.

To change the icon, replace assets/brand/aro_icon.png and icon.png with the new file and rebuild icon_foreground.png
(the icon at 64% size, centred, on a transparent 1254 x 1254 canvas). The release workflow uses these committed files;
its app_icon_url input is only for a one-off override.
