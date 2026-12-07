"""Checks the ARO design tokens: text stays readable in both themes, and the app and web use exactly these colours.

Run: python3 -m pytest design/test_tokens.py
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOKENS = json.loads((ROOT / "design" / "tokens.json").read_text())
THEMES = TOKENS["themes"]


def _lum(hex_color: str) -> float:
    h = hex_color.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2]


def contrast(a: str, b: str) -> float:
    la, lb = sorted((_lum(a), _lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def _mix(a: str, b: str) -> str:
    ha, hb = a.lstrip("#"), b.lstrip("#")
    return "#" + "".join(f"{(int(ha[i:i + 2], 16) + int(hb[i:i + 2], 16)) // 2:02X}" for i in (0, 2, 4))


BACKGROUNDS = ("canvas", "canvasAlt", "surface", "surfaceRaised", "surfaceSoft")
TEXT = ("textPrimary", "textSecondary", "textMuted", "accentText", "success", "warning", "error")


def test_both_themes_have_the_same_tokens():
    assert set(THEMES["dark"]) == set(THEMES["light"])


def test_the_spec_colours_are_used_exactly():
    d, l = THEMES["dark"], THEMES["light"]
    assert (d["canvas"], d["canvasAlt"], d["surface"], d["surfaceRaised"]) == ("#050905", "#0B120C", "#101A12", "#142017")
    assert (d["accent"], d["accentAlt"], d["textPrimary"], d["textSecondary"], d["border"]) == ("#39FF14", "#00C853", "#F5FFF5", "#A5B5A5", "#263829")
    assert (l["canvas"], l["canvasAlt"], l["surface"], l["surfaceSoft"]) == ("#F5F9F5", "#FFFFFF", "#FFFFFF", "#EAF6EC")
    assert (l["accent"], l["accentAlt"], l["textPrimary"], l["textSecondary"], l["border"]) == ("#00A83B", "#008D32", "#102414", "#526456", "#DCE8DE")
    assert TOKENS["brand"]["electricGreen"] == "#39FF14"


def test_text_is_readable_on_every_background():
    """WCAG AA: 4.5:1 for normal text."""
    bad = []
    for name, theme in THEMES.items():
        for fg in TEXT:
            for bg in BACKGROUNDS:
                ratio = contrast(theme[fg], theme[bg])
                if ratio < 4.5:
                    bad.append(f"{name}: {fg} on {bg} = {ratio:.2f}")
    assert not bad, bad


def test_no_bright_green_small_text_on_white():
    light = THEMES["light"]
    assert light["accentText"] not in ("#39FF14", "#00FF1A", "#B6FF00", light["accent"])
    assert contrast(light["accentText"], "#FFFFFF") >= 4.5


def test_buttons_and_controls():
    for name, theme in THEMES.items():
        # Labels on solid and gradient buttons.
        assert contrast(theme["onAccent"], theme["accentStrong"]) >= 4.5, name
        # A gradient label must read at 4.5:1 wherever it sits, so both ends and the middle are checked.
        for bg in (theme["buttonFrom"], _mix(theme["buttonFrom"], theme["buttonTo"]), theme["buttonTo"]):
            assert contrast(theme["onAccent"], bg) >= 4.5, (name, bg)
        # Non-text controls (switches, progress, selected marks) sit on cards: 3:1 there.
        assert contrast(theme["accent"], theme["surface"]) >= 3, name
        # Focus rings use accentText, so they show at 3:1 on every background.
        for bg in BACKGROUNDS:
            assert contrast(theme["accentText"], theme[bg]) >= 3, (name, bg)


def _hexes(text: str) -> set[str]:
    return {m.upper() for m in re.findall(r"#[0-9A-Fa-f]{6}\b", text)}


def test_the_app_palette_matches_the_tokens():
    dart = (ROOT / "apps/mobile/lib/core/theme/app_theme.dart").read_text()
    for name, theme in THEMES.items():
        block = re.search(rf"static const {name} = AroPalette\((.*?)\);", dart, re.S)
        assert block, f"AroPalette.{name} is missing"
        for key, value in theme.items():
            m = re.search(rf"\b{key}: Color\(0xFF([0-9A-Fa-f]{{6}})\)", block.group(1))
            assert m, f"{name}.{key} is missing in the app"
            assert "#" + m.group(1).upper() == value.upper(), f"app {name}.{key} is #{m.group(1)}, tokens say {value}"


def test_the_web_palette_matches_the_tokens():
    css = (ROOT / "apps/web/src/app/globals.css").read_text()
    for name, theme in THEMES.items():
        block = re.search(rf"/\* theme:{name} \*/(.*?)/\* end:{name} \*/", css, re.S)
        assert block, f"the {name} theme block is missing in globals.css"
        for key, value in theme.items():
            var = re.sub(r"([A-Z])", lambda m: "-" + m.group(1).lower(), key)
            h = value.lstrip("#")
            rgb = f"{int(h[0:2], 16)} {int(h[2:4], 16)} {int(h[4:6], 16)}"
            assert re.search(rf"--aro-{var}: {rgb};", block.group(1)), f"web {name} --aro-{var} should be {rgb} ({value})"


def test_category_greens_match_and_show_on_cards():
    dart = (ROOT / "apps/mobile/lib/core/theme/app_theme.dart").read_text()
    css = (ROOT / "apps/web/src/app/globals.css").read_text()
    for name in ("dark", "light"):
        cats = TOKENS["categories"][name]
        assert len(cats) == 5
        for c in cats:
            # Category colours tint icons and marks on cards: 3:1 there.
            assert contrast(c, THEMES[name]["surface"]) >= 3, (name, c)
        m = re.search(r"categories => isDark\s*\?\s*const \[(.*?)\]\s*:\s*const \[(.*?)\]", dart, re.S)
        part = m.group(1) if name == "dark" else m.group(2)
        dart_hexes = ["#" + h.upper() for h in re.findall(r"Color\(0xFF([0-9A-Fa-f]{6})\)", part)]
        assert dart_hexes == [c.upper() for c in cats], (name, dart_hexes)
        block = re.search(rf"/\* theme:{name} \*/(.*?)/\* end:{name} \*/", css, re.S).group(1)
        for i, c in enumerate(cats):
            h = c.lstrip("#")
            assert re.search(rf"--aro-cat-{i}: {int(h[0:2], 16)} {int(h[2:4], 16)} {int(h[4:6], 16)};", block), (name, i)


def test_video_studio_editor_uses_aro_colours():
    """The Video Studio editor's ARO theme is generated from these tokens and copied, unchanged, into the app and web."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("make_theme", ROOT / "tool" / "video_studio" / "make_theme.py")
    make_theme = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(make_theme)
    expected = make_theme.build()
    assert (ROOT / "tool" / "video_studio" / "aro-theme.css").read_text() == expected, "run python3 tool/video_studio/make_theme.py"
    for dest in ("apps/mobile/assets/video_studio", "apps/web/public/video-editor"):
        assert (ROOT / dest / "aro-theme.css").read_text() == expected, f"{dest}: run tool/sync_video_studio.sh"
        html = (ROOT / dest / "index.html").read_text()
        assert 'href="aro-theme.css"' in html and 'src="aro-native.js"' in html and "<title>Video Studio</title>" in html
