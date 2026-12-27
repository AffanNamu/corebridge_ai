#!/usr/bin/env python3
"""ARO's board tool (docs/BOARDS.md): from parts, pins and currents to a checked circuit board, with KiCad's own tools.

    python3 pcb_runner.py design.json out/ [seconds] [--pack]

--pack also writes sheet.0.b64 (the pictures on one page, a JPEG) and files.0.b64, files.1.b64 ... (the KiCad project and the factory files as a zip), as texts.

The model gives the design (parts, nets, currents). It does not draw, place or route, and it never says that a board is
right: the schematic is checked by KiCad's ERC, KiCad's netlist is compared with the design pin by pin, the finished board goes
through KiCad's DRC with schematic parity, and the current through the copper is computed. out/result.json has what the tools
found; factory files are only written for a board without a fault.

Runs with the Python that has KiCad's pcbnew. Freerouting (a separate program) routes. The order of work and several checks
follow the lessons of hminhphi/kicad-pcb-workflow (MIT, THIRD_PARTY_NOTICES.md)."""
import base64
import csv
import difflib
import glob
import json
import math
import multiprocessing
import os
import pathlib
import random
import re
import shutil
import subprocess
import sys
import time
import uuid
import zipfile

import pcbnew

START = time.time()
SHARE = os.environ.get("ARO_KICAD_SHARE", "/usr/share/kicad")
JAVA = os.environ.get("ARO_JAVA", "/opt/aro-pcb/jre/bin/java")
ROUTER = os.environ.get("ARO_FREEROUTING", "/opt/aro-pcb/freerouting.jar")
BLENDER = os.environ.get("ARO_BLENDER", "/opt/blender/blender")
STUDIO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "board_studio.py")
FONTS = os.environ.get("ARO_FONTS", "/usr/share/fonts/opentype/inter")
COLOURS = ("black", "blue", "green", "white", "purple", "red")
# What common board factories make without extra cost, in mm.
RULES = {"clearance": 0.2, "track": 0.2, "least_track": 0.15, "via": 0.6, "drill": 0.3, "edge": 0.3}
OZ_MM = 0.035
TRACK_WARM = 10  # degrees the copper may warm up at the full current, for the widths
WIDEST = 3.0     # mm: above that a pour is needed
MARGIN = 0.25    # mm around each courtyard
FREE = {"bidirectional", "output", "tri_state", "open_collector", "open_emitter", "free"}
REF = re.compile(r"^[A-Z]{1,4}\d{1,4}$")
NET = re.compile(r"^[A-Za-z0-9_+\-./~]{1,40}$")


class Wrong(Exception):
    """The design can't be built as given: goes back to the model in these words."""


def run(args: list, seconds: float, cwd: str = None, env: dict = None) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=max(5, seconds), cwd=cwd, env={**os.environ, **(env or {})})


def ident(*of) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "aro-board/" + "/".join(str(x) for x in of)))


# ----------------------------------------------------------------------------------------------------------- KiCad's own text
TOKEN = re.compile(r'"((?:[^"\\]|\\.)*)"|([()])|([^\s()"]+)')


class Str(str):
    """A value that stands in quotes."""


def parse(text: str) -> list:
    stack = [[]]
    for quoted, bracket, bare in TOKEN.findall(text):
        if bracket == "(":
            stack.append([])
        elif bracket == ")":
            done = stack.pop()
            stack[-1].append(done)
        else:
            stack[-1].append(bare if bare else Str(quoted.replace('\\"', '"').replace("\\\\", "\\")))
    return stack[0][0]


def write(x) -> str:
    if isinstance(x, list):
        return "(" + " ".join(write(y) for y in x) + ")"
    if isinstance(x, Str):
        return '"' + x.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return "%g" % round(x, 4) if isinstance(x, float) else str(x)


def kids(x: list, name: str) -> list:
    return [y for y in x if isinstance(y, list) and y and y[0] == name]


def kid(x: list, name: str, default=None):
    got = kids(x, name)
    return got[0][1] if got and len(got[0]) > 1 else default


def like(name: str, names: list) -> list:
    low = name.lower()
    return sorted(names, key=lambda n: (-(low in n.lower()), -difflib.SequenceMatcher(None, low, n.lower()).ratio()))[:8]


_libs = {}


def block(lib: str, name: str) -> list:
    """One symbol of a KiCad library, as it stands there. Only its own text is read: some libraries have 30 MB."""
    if lib not in _libs:
        path = "%s/symbols/%s.kicad_sym" % (SHARE, lib)
        if not re.fullmatch(r"[\w.+\-]+", lib) or not os.path.exists(path):
            raise Wrong('There is no symbol library "%s" in KiCad.' % lib)
        _libs[lib] = pathlib.Path(path).read_text(encoding="utf-8")
    text = _libs[lib]
    at = text.find('\n\t(symbol "%s"\n' % name)
    if at < 0:
        near = like(name, re.findall(r'\n\t\(symbol "([^"]+)"\n', text))
        raise Wrong('KiCad\'s library %s has no symbol "%s".%s' % (lib, name, " It has: " + ", ".join(near) if near else ""))
    return parse(text[at + 2:text.index("\n\t)\n", at) + 3])


def symbol(full: str) -> list:
    """A symbol with everything it takes over from its parent, the way KiCad stores it in a schematic."""
    lib, _, name = full.partition(":")
    own = block(lib, name)
    parent = kid(own, "extends")
    if parent:
        base = symbol("%s:%s" % (lib, parent))
        props = {p[1]: p for p in kids(own, "property")}
        kept = [props.pop(x[1], x) if isinstance(x, list) and x[0] == "property" else x for x in base[2:]]
        for x in kept:
            if isinstance(x, list) and x[0] == "symbol":
                x[1] = Str(name + x[1][x[1].rindex("_", 0, x[1].rindex("_")):])
        own = ["symbol", Str(name), *props.values(), *kept]
    own[1] = Str(full)
    return own


def units(sym: list) -> dict:
    """The drawn units with their pins: {unit: [[number, name, kind, x, y, angle, hidden], ...]}; unit 0 belongs to all of them."""
    out = {}
    for u in kids(sym, "symbol"):
        _, unit, style = u[1].rsplit("_", 2)
        if style not in ("0", "1"):
            continue
        rows = out.setdefault(int(unit), [])
        for p in kids(u, "pin"):
            at = kids(p, "at")[0]
            hidden = "hide" in p or kid(p, "hide") == "yes"
            for number in spread(kid(p, "number", "")):
                rows.append([number, kid(p, "name", ""), p[1], float(at[1]), float(at[2]), float(at[3]) if len(at) > 3 else 0.0, hidden])
    common = out.pop(0, [])
    if not out:
        out = {1: []}
    for k in out:
        out[k] = out[k] + common
    return out


def spread(number: str) -> list:
    """A pin that stands for several pads: "[1,3-5]"."""
    if not (number.startswith("[") and number.endswith("]")):
        return [str(number)]
    out = []
    for part in number[1:-1].split(","):
        a, _, b = part.strip().partition("-")
        out += [str(n) for n in range(int(a), int(b) + 1)] if b.isdigit() and a.isdigit() else [part.strip()]
    return out


# ------------------------------------------------------------------------------------------------------------- the design
def footprint(full: str):
    lib, _, name = full.partition(":")
    folder = "%s/footprints/%s.pretty" % (SHARE, lib)
    if not re.fullmatch(r"[\w.+\-]+", lib) or not os.path.isdir(folder):
        raise Wrong('There is no footprint library "%s" in KiCad.' % lib)
    if "/" in name or not os.path.exists("%s/%s.kicad_mod" % (folder, name)):
        near = like(name, [os.path.basename(x)[:-10] for x in glob.glob(folder + "/*.kicad_mod")])
        raise Wrong('KiCad\'s library %s has no footprint "%s".%s' % (lib, name, " It has: " + ", ".join(near) if near else ""))
    return pcbnew.FootprintLoad(folder, name)


def check(d: dict) -> dict:
    """Everything that can be wrong before anything is drawn. All faults at once, so that one correction can mend them all."""
    faults, parts, owner = [], {}, {}
    for p in d.get("parts") or []:
        ref = str(p.get("ref", ""))
        if not REF.match(ref) or ref in parts:
            faults.append('Reference "%s" is used twice or not a letter code with a number (R1, U2).' % ref[:20])
            continue
        try:
            sym = symbol(str(p.get("symbol", "")))
            if not p.get("footprint"):
                # The package that KiCad's library gives this very part.
                p["footprint"] = next((x[2] for x in kids(sym, "property") if x[1] == "Footprint"), "")
                if ":" not in p["footprint"]:
                    raise Wrong("KiCad names no footprint for %s. Give one that fits its package, or choose another part." % p["symbol"])
            foot = footprint(str(p["footprint"]))
        except Wrong as e:
            faults.append("%s: %s" % (ref, e))
            continue
        drawn = units(sym)
        pins = {row[0]: row for rows in drawn.values() for row in rows}
        pads = {x.GetNumber() for x in foot.Pads() if x.GetNumber()}
        lost = sorted(n for n in pins if n not in pads and pins[n][2] != "no_connect")
        if lost:
            faults.append("%s: the footprint %s has no pad for pin %s of the symbol %s. Choose the footprint of this very part." % (ref, p["footprint"], ", ".join(lost[:6]), p["symbol"]))
        parts[ref] = {**p, "sym": sym, "units": drawn, "pins": pins}
    if not 1 <= len(parts) <= 150:
        faults.append("A board has 1 to 150 parts.")
    for net, places in (d.get("nets") or {}).items():
        if not NET.match(net):
            faults.append('Net name "%s": letters, digits and _ + - . / ~ only.' % net[:40])
        if len(places) < 2:
            faults.append("Net %s has only one pin. Connect it, or list the pin under unused." % net)
        for place in places:
            ref, _, pin = place.partition(".")
            if ref in parts and pin not in parts[ref]["pins"]:
                rows = parts[ref]["pins"]
                byname = [n for n, r in rows.items() if r[1].lower() == pin.lower()]
                faults.append("Net %s: %s has no pin %s.%s" % (net, ref, pin, " %s is pin %s." % (pin, ", ".join(byname)) if byname else " Its pins: " + ", ".join("%s %s" % (n, r[1]) for n, r in list(rows.items())[:24])))
            elif ref not in parts and not any(f.startswith(ref + ":") for f in faults):
                faults.append("Net %s: there is no part %s." % (net, ref))
            if place in owner and owner[place] != net:
                faults.append("Pin %s is on two nets: %s and %s." % (place, owner[place], net))
            owner[place] = net
    unused = {str(u.get("pin")): str(u.get("why", "")) for u in d.get("unused") or []}
    for place, why in unused.items():
        ref, _, pin = place.partition(".")
        if ref in parts and pin not in parts[ref]["pins"]:
            faults.append("unused: %s has no pin %s." % (ref, pin))
        if place in owner:
            faults.append("Pin %s is listed as unused and is on net %s." % (place, owner[place]))
        if len(why) < 4:
            faults.append("unused %s: say why it may stay open." % place)
    left = {}
    if d.get("free_io"):
        # Free pins of a microcontroller need no word each. Supplies, inputs and everything passive do.
        for ref, p in parts.items():
            for n, row in p["pins"].items():
                place = "%s.%s" % (ref, n)
                if row[2] in FREE and place not in owner and place not in unused:
                    unused[place] = "not used on this board"
                    left.setdefault(ref, []).append(n)
    for ref, p in parts.items():
        open_ = [(n, r) for n, r in p["pins"].items() if "%s.%s" % (ref, n) not in owner and "%s.%s" % (ref, n) not in unused and r[2] != "no_connect"]
        # Pads drawn on top of each other are one connection.
        spots = {(r[3], r[4]): owner.get("%s.%s" % (ref, n)) for n, r in p["pins"].items() if "%s.%s" % (ref, n) in owner}
        for n, r in list(open_):
            if (r[3], r[4]) in spots:
                owner["%s.%s" % (ref, n)] = spots[(r[3], r[4])]
                open_.remove((n, r))
        if open_:
            faults.append("%s: nothing is said about pin %s. Connect each one, or list it under unused if the data sheet allows it to stay open." % (ref, ", ".join("%s (%s)" % (n, r[1]) for n, r in open_[:12])))
    for load in d.get("currents") or []:
        for place in [load.get("from", ""), *(load.get("to") or {})]:
            if owner.get(place) != load.get("net"):
                faults.append("Currents of %s: pin %s is not on that net." % (load.get("net"), place))
    for one in d.get("heat") or []:
        watts, inside, most = one.get("watts"), one.get("inside"), one.get("max")
        number = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)  # noqa: E731
        if one.get("ref") not in parts:
            faults.append("heat: there is no part %s." % one.get("ref"))
        elif not number(watts) or not 0 < watts <= 100:
            faults.append("heat of %s: give the watts it turns into heat." % one["ref"])
        elif (inside is not None and not (number(inside) and 0 <= inside <= 500)) or (most is not None and not number(most)) or (inside is None) != (most is None):
            faults.append("heat of %s: inside (degrees per watt from the chip to its pads) and max (degrees allowed inside) belong together, from the data sheet." % one["ref"])
    for net in d.get("fast") or []:
        if net not in (d.get("nets") or {}):
            faults.append("fast: there is no net %s." % net)
    for one in d.get("loops") or []:
        lost = [x for x in one.get("pins") or [] if x not in owner]
        if lost or len(one.get("pins") or []) < 3:
            faults.append("loops: give at least three pins in the order the current takes%s." % ("; %s is on no net" % ", ".join(map(str, lost[:4])) if lost else ""))
    faults += voltages(d, parts, owner)
    if faults:
        raise Wrong("\n".join(faults[:30]))
    return {"parts": parts, "owner": owner, "unused": unused, "left": left}


def rated(text: str):
    """The voltage written in a value: "10uF 25V"."""
    m = re.search(r"(?<![\w.])(\d+(?:\.\d+)?)\s*V(?:DC)?\b", text)
    return float(m.group(1)) if m else None


def voltages(d: dict, parts: dict, owner: dict) -> list:
    """The worst case of each net against what its pins take (the idea is PCBL's, github.com/dberget/pcbl): a wrong supply is found
    before a board exists. Only what the design states is compared; report() says how much that was."""
    out, volts = [], {}
    for net, span in (d.get("volts") or {}).items():
        if net not in (d.get("nets") or {}):
            out.append("volts: there is no net %s." % net)
        elif not (isinstance(span, list) and len(span) == 2 and span[0] <= span[1]):
            out.append("volts of %s: give the lowest and the highest voltage." % net)
        else:
            volts[net] = span
    for lim in d.get("limits") or []:
        net = owner.get(lim.get("pin"))
        if not net:
            out.append("limits: pin %s is on no net." % lim.get("pin"))
        elif net in volts:
            lo, hi = volts[net]
            if lo < lim.get("min", -1e9) or hi > lim.get("max", 1e9):
                out.append("%s takes %g to %g V, but net %s is %g to %g V." % (lim["pin"], lim.get("min", 0), lim.get("max", 0), net, lo, hi))
    for ref, p in parts.items():
        most = rated(str(p.get("value", "")))
        on = [volts[n] for n in {owner.get("%s.%s" % (ref, q)) for q in p["pins"]} if n in volts]
        if ref[0] == "C" and most and len(on) == 2:
            across = max(on[0][1] - on[1][0], on[1][1] - on[0][0])
            if across > most * 0.8:
                out.append("%s is a %g V capacitor with up to %g V across it. Take one for at least %g V." % (ref, most, across, math.ceil(across / 0.8)))
    return out


# ----------------------------------------------------------------------------------------------------------- the schematic
def fed(c: dict) -> set:
    """Nets that get their supply from outside through a connector or battery, or from a supplied net through a coil, fuse,
    ferrite, diode or resistor. KiCad must be told; a supply net that nothing feeds stays a fault."""
    nets, by_ref = {}, {}
    for place, net in c["owner"].items():
        ref, _, pin = place.partition(".")
        nets.setdefault(net, []).append(c["parts"][ref]["pins"][pin][2])
        by_ref.setdefault(ref, set()).add(net)
    source = {n for n, kinds in nets.items() if "power_out" in kinds}
    source |= {n for ref, on in by_ref.items() if re.match(r"^(J|P|X|BT|CN|TP)\d", ref) for n in on}
    grown = True
    while grown:
        grown = False
        for ref, on in by_ref.items():
            if re.match(r"^(L|FB|F|D|R|Q|SW)\d", ref) and len(on) <= 4 and on & source and not on <= source:
                source |= on
                grown = True
    return {n for n in source if "power_in" in nets[n] and "power_out" not in nets[n]}


def schematic(d: dict, c: dict, folder: str, name: str) -> None:
    root, items, used = ident(name, "root"), [], {}
    gnd = [n for n in d["nets"] if re.fullmatch(r"(GND|AGND|DGND|PGND|VSS)", n)]
    grid = 2.54
    boxes = []
    for ref, p in c["parts"].items():
        used[p["symbol"]] = p["sym"]
        for unit, pins in p["units"].items():
            xs, ys = [q[3] for q in pins] or [0], [q[4] for q in pins] or [0]
            reach = max([len(c["owner"].get("%s.%s" % (ref, q[0]), "")) for q in pins] or [0]) * 1.1 + 6
            side = reach if any(q[5] in (0, 180) for q in pins) else 6
            right = max(xs) + side
            if len(pins) <= 3 and all(q[5] in (90, 270) for q in pins):
                right = max(right, 6 + 1.15 * len(str(p.get("value") or "")))
            boxes.append([ref, unit, pins, min(xs) - side, right, min(ys) - 12, max(ys) + 12])
    # Big parts first, then the rest in the order of the design; rows that fill a sheet about as wide as the paper.
    area = sum((b[4] - b[3]) * (b[6] - b[5]) for b in boxes)
    paper, W, H = next((x for x in [("A4", 297, 210), ("A3", 420, 297), ("A2", 594, 420), ("A1", 841, 594)] if area * 1.7 < (x[1] - 40) * (x[2] - 70)), ("A0", 1189, 841))
    boxes.sort(key=lambda b: -(b[6] - b[5]))
    x, y, tall, power = 20.0, 22.0, 0.0, 0
    for ref, unit, pins, x0, x1, y0, y1 in boxes:
        if x + x1 - x0 > W - 20:
            x, y, tall = 20.0, y + tall, 0.0
        tall = max(tall, y1 - y0)
        cx, cy = round((x - x0) / grid) * grid, round((y + y1) / grid) * grid
        x += x1 - x0
        p = c["parts"][ref]
        lib = {q[1]: q[2] for q in kids(p["sym"], "property")}
        top, low = cy - max([q[4] for q in pins] or [0]), cy - min([q[4] for q in pins] or [0])
        upright, flat = [q for q in pins if q[5] in (90, 270)], [q for q in pins if q[5] in (0, 180)]
        above = [q for q in upright if q[5] == 270]
        tx, left = cx, True
        if len(pins) <= 3 and upright and not flat:
            tx, up, down = cx + 3.2, cy - 1.27, cy + 1.27
        elif above:
            tx, up, down = cx + max(q[3] for q in above) + 2.2, top - 0.6, top + 1.3
        elif upright:
            tx, up, down = cx + min(q[3] for q in pins) + 2.54, top - 5.8, top - 3.8
        else:
            up, down, left = top - 3.8, low + 3.8, False

        def prop(key, value, dy, hide):
            return ["property", Str(key), Str(value), ["at", float(tx), float(dy), 0], ["effects", ["font", ["size", 1.27, 1.27]], *([["justify", "left"]] if left else [])], *([["hide", "yes"]] if hide else [])]
        items.append(["symbol", ["lib_id", Str(p["symbol"])], ["at", cx, cy, 0], ["unit", unit], ["exclude_from_sim", "no"], ["in_bom", "yes"], ["on_board", "yes"], ["dnp", "no"], ["uuid", Str(ident(ref, unit))],
                      prop("Reference", ref, up, False), prop("Value", str(p.get("value") or p["symbol"].split(":")[1]), down, False), prop("Footprint", p["footprint"], cy, True),
                      prop("Datasheet", lib.get("Datasheet", ""), cy, True), prop("Description", lib.get("Description", ""), cy, True), *([prop("MPN", str(p["mpn"]), cy, True)] if p.get("mpn") else []),
                      *[["pin", Str(q[0]), ["uuid", Str(ident(ref, unit, q[0]))]] for q in pins],
                      ["instances", ["project", Str(name), ["path", Str("/" + root), ["reference", Str(ref)], ["unit", unit]]]]])
        seen = {}
        for number, pname, kind, px, py, angle, hidden in pins:
            place, spot = "%s.%s" % (ref, number), (px, py)
            net = c["owner"].get(place)
            if spot in seen:
                if seen[spot] != net and net:
                    raise Wrong("%s: pins drawn on the same place in %s must be on one net: %s." % (ref, p["symbol"], number))
                continue
            seen[spot] = net
            sx, sy = cx + px, cy - py
            if not net:
                if kind != "no_connect":
                    items.append(["no_connect", ["at", sx, sy], ["uuid", Str(ident("nc", place))]])
                continue
            out = (int(angle) + 180) % 360
            dx, dy = {0: (1, 0), 90: (0, -1), 180: (-1, 0), 270: (0, 1)}[out]
            ex, ey = sx + dx * grid, sy + dy * grid
            items.append(["wire", ["pts", ["xy", sx, sy], ["xy", ex, ey]], ["stroke", ["width", 0], ["type", "default"]], ["uuid", Str(ident("wire", place))]])
            if net == "GND" and gnd:
                power += 1
                used["power:GND"] = symbol("power:GND")
                items.append(["symbol", ["lib_id", Str("power:GND")], ["at", ex, ey, {270: 0, 90: 180, 0: 90, 180: 270}[out]], ["unit", 1], ["exclude_from_sim", "no"], ["in_bom", "yes"], ["on_board", "yes"], ["dnp", "no"], ["uuid", Str(ident("pwr", power))],
                              ["property", Str("Reference"), Str("#PWR%03d" % power), ["at", ex, ey, 0], ["effects", ["font", ["size", 1.27, 1.27]]], ["hide", "yes"]],
                              ["property", Str("Value"), Str("GND"), ["at", ex + dx * 3.6, ey + dy * 3.6, 0], ["effects", ["font", ["size", 1.0, 1.0]]], *([["hide", "yes"]] if out in (0, 180) else [])],
                              ["pin", Str("1"), ["uuid", Str(ident("pwr", power, 1))]], ["instances", ["project", Str(name), ["path", Str("/" + root), ["reference", Str("#PWR%03d" % power)], ["unit", 1]]]]])
            else:
                items.append(["label", Str(net), ["at", ex, ey, out], ["effects", ["font", ["size", 1.27, 1.27]], ["justify", "left" if out in (0, 90) else "right", "bottom"]], ["uuid", Str(ident("label", place))]])
    flags = sorted(fed(c))
    y += tall
    for i, net in enumerate(flags):
        used["power:PWR_FLAG"] = symbol("power:PWR_FLAG")
        fx, fy = round((25 + i * 25.4) / grid) * grid, round((y + 14) / grid) * grid
        items.append(["symbol", ["lib_id", Str("power:PWR_FLAG")], ["at", fx, fy, 0], ["unit", 1], ["exclude_from_sim", "no"], ["in_bom", "yes"], ["on_board", "yes"], ["dnp", "no"], ["uuid", Str(ident("flag", net))],
                      ["property", Str("Reference"), Str("#FLG%02d" % (i + 1)), ["at", fx, fy, 0], ["effects", ["font", ["size", 1.27, 1.27]]], ["hide", "yes"]],
                      ["property", Str("Value"), Str("PWR_FLAG"), ["at", fx, fy - 4.5, 0], ["effects", ["font", ["size", 1.0, 1.0]]]],
                      ["pin", Str("1"), ["uuid", Str(ident("flag", net, 1))]], ["instances", ["project", Str(name), ["path", Str("/" + root), ["reference", Str("#FLG%02d" % (i + 1))], ["unit", 1]]]]])
        if net == "GND":
            items.append(["symbol", ["lib_id", Str("power:GND")], ["at", fx, fy, 0], ["unit", 1], ["exclude_from_sim", "no"], ["in_bom", "yes"], ["on_board", "yes"], ["dnp", "no"], ["uuid", Str(ident("pwr", "flag"))],
                          ["property", Str("Reference"), Str("#PWR999"), ["at", fx, fy, 0], ["effects", ["font", ["size", 1.27, 1.27]]], ["hide", "yes"]], ["property", Str("Value"), Str("GND"), ["at", fx, fy + 3.6, 0], ["effects", ["font", ["size", 1.0, 1.0]]]],
                          ["pin", Str("1"), ["uuid", Str(ident("pwr", "flag", 1))]], ["instances", ["project", Str(name), ["path", Str("/" + root), ["reference", Str("#PWR999")], ["unit", 1]]]]])
        else:
            items.append(["wire", ["pts", ["xy", fx, fy], ["xy", fx, fy + grid]], ["stroke", ["width", 0], ["type", "default"]], ["uuid", Str(ident("wire", "flag", net))]])
            items.append(["label", Str(net), ["at", fx, fy + grid, 270], ["effects", ["font", ["size", 1.27, 1.27]], ["justify", "right", "bottom"]], ["uuid", Str(ident("label", "flag", net))]])
    sheet = ["kicad_sch", ["version", 20250114], ["generator", Str("aro")], ["generator_version", Str("1.0")], ["uuid", Str(root)], ["paper", Str(paper)],
             ["title_block", ["title", Str(d["title"])], ["company", Str("Designed with ARO AI")], ["comment", 1, Str("Checked by KiCad: see the report. Not measured on hardware.")]],
             ["lib_symbols", *used.values()], *items, ["sheet_instances", ["path", Str("/"), ["page", Str("1")]]], ["embedded_fonts", "no"]]
    with open("%s/%s.kicad_sch" % (folder, name), "w", encoding="utf-8") as f:
        f.write("(kicad_sch\n" + "\n".join("  " + write(x) for x in sheet[1:]) + "\n)\n")
    for table, kind, libs in (("sym-lib-table", "sym_lib_table", {x.split(":")[0] for x in used}), ("fp-lib-table", "fp_lib_table", {p["footprint"].split(":")[0] for p in c["parts"].values()} | {"MountingHole"})):
        folder_, end = ("symbols", ".kicad_sym") if table[0] == "s" else ("footprints", ".pretty")
        var = "KICAD10_SYMBOL_DIR" if table[0] == "s" else "KICAD10_FOOTPRINT_DIR"
        with open("%s/%s" % (folder, table), "w") as f:
            f.write("(%s (version 7)\n%s\n)\n" % (kind, "\n".join('  (lib (name "%s")(type "KiCad")(uri "${%s}/%s%s")(options "")(descr ""))' % (x, var, x, end) for x in sorted(libs))))


def rows(report: dict) -> list:
    """The findings of a KiCad report (ERC or DRC), in words with their places."""
    out = []
    for group in [report.get("violations"), report.get("unconnected_items"), report.get("schematic_parity"), *[s.get("violations") for s in report.get("sheets", [])]]:
        for v in group or []:
            items = [i.get("description", "") for i in v.get("items", [])]
            out.append({"type": v.get("type"), "severity": v.get("severity"), "text": "%s: %s" % (v.get("description", ""), " / ".join(items[:3])), "at": [round(i["pos"]["x"], 2) for i in v.get("items", [])[:1] if "pos" in i] + [round(i["pos"]["y"], 2) for i in v.get("items", [])[:1] if "pos" in i]})
    return out


ENV = {"KICAD10_SYMBOL_DIR": SHARE + "/symbols", "KICAD10_FOOTPRINT_DIR": SHARE + "/footprints", "KICAD10_3DMODEL_DIR": os.environ.get("ARO_KICAD_3D", SHARE + "/3dmodels")}
os.environ.update(ENV)


def erc(folder: str, name: str) -> list:
    got = run(["kicad-cli", "sch", "erc", "--format", "json", "--severity-all", "-o", "%s/erc.json" % folder, "%s/%s.kicad_sch" % (folder, name)], 60)
    if not os.path.exists("%s/erc.json" % folder):
        raise RuntimeError("KiCad could not read the schematic: " + (got.stderr or got.stdout)[-600:])
    return rows(json.load(open("%s/erc.json" % folder)))


def netlist(d: dict, c: dict, folder: str, name: str) -> tuple:
    """KiCad's own reading of the schematic, compared with the design pin by pin."""
    path = "%s/%s.net" % (folder, name)
    run(["kicad-cli", "sch", "export", "netlist", "--format", "kicadsexpr", "-o", path, "%s/%s.kicad_sch" % (folder, name)], 60)
    net = parse(open(path, encoding="utf-8").read())
    read, names = {}, {}
    for n in kids(kids(net, "nets")[0], "net"):
        for node in kids(n, "node"):
            place = "%s.%s" % (kid(node, "ref"), kid(node, "pin"))
            read[place] = kid(n, "name").lstrip("/")
            names[place] = [kid(n, "name"), kid(node, "pinfunction", ""), kid(node, "pintype", "")]
    wrong = sorted(p for p, n in c["owner"].items() if read.get(p) != n)
    comps = {kid(x, "ref"): x for x in kids(kids(net, "components")[0], "comp")}
    return {"designed": len(c["owner"]), "same": len(c["owner"]) - len(wrong), "different": wrong[:20]}, names, comps


# ------------------------------------------------------------------------------------------------------------- the board
def width_for(amps: float, warm: float = TRACK_WARM) -> float:
    """IPC-2221, outer copper of 35 um: the width in mm that warms up by this much."""
    return (amps / (0.048 * warm ** 0.44)) ** (1 / 0.725) / 1550.0031 / OZ_MM


def amps_for(area_mm2: float, warm: float = 20) -> float:
    return 0.048 * warm ** 0.44 * (area_mm2 * 1550.0031) ** 0.725


def net_currents(d: dict) -> dict:
    out = {}
    for load in d.get("currents") or []:
        out[load["net"]] = max(out.get(load["net"], 0), sum(abs(float(a)) for a in load["to"].values()))
    return out


def project(folder: str, name: str, d: dict) -> None:
    """The rules of the factory and the widths of the nets, where KiCad and the router both read them."""
    base = json.load(open(SHARE + "/template/kicad.kicad_pro"))
    amps = net_currents(d)
    plain = {"bus_width": 12, "clearance": RULES["clearance"], "diff_pair_gap": 0.2, "diff_pair_via_gap": 0.25, "diff_pair_width": 0.2, "line_style": 0, "microvia_diameter": 0.3, "microvia_drill": 0.1, "name": "Default",
             "pcb_color": "rgba(0, 0, 0, 0.000)", "priority": 2147483647, "schematic_color": "rgba(0, 0, 0, 0.000)", "track_width": RULES["track"], "tuning_profile": "", "via_diameter": RULES["via"], "via_drill": RULES["drill"], "wire_width": 6}
    classes, patterns = [plain], []
    for net, a in sorted(amps.items()):
        # Wider than the heat asks for: a supply track also has to lose little voltage. The router narrows it at fine pins.
        w = max(RULES["track"], min(WIDEST, math.ceil(width_for(a) * 20) / 20), 0.5 if a >= 0.3 else 0.3 if a >= 0.05 else 0)
        if w > RULES["track"]:
            label = "W%g" % w
            if not any(k["name"] == label for k in classes):
                classes.append({**plain, "name": label, "track_width": w, "priority": len(classes), "via_diameter": 0.8 if w > 0.4 else 0.6, "via_drill": 0.4 if w > 0.4 else 0.3})
            for n in (net, "/" + net):
                patterns.append({"netclass": label, "pattern": n})
    base["net_settings"] = {"classes": classes, "meta": {"version": 5}, "net_colors": None, "netclass_assignments": None, "netclass_patterns": patterns}
    rules = base.setdefault("board", {}).setdefault("design_settings", {}).setdefault("rules", {})
    rules.update({"min_clearance": 0.15, "min_track_width": RULES["least_track"], "min_via_diameter": 0.5, "min_through_hole_diameter": 0.2, "min_via_annular_width": 0.1, "min_copper_edge_clearance": RULES["edge"], "min_hole_clearance": 0.2, "min_hole_to_hole": 0.25,
                  "min_text_height": 0.8, "min_text_thickness": 0.08, "solder_mask_to_copper_clearance": 0.0, "min_resolved_spokes": 1})
    base["meta"] = {"filename": name + ".kicad_pro", "version": 3}
    json.dump(base, open("%s/%s.kicad_pro" % (folder, name), "w"), indent=2)


MM = pcbnew.FromMM


def strips(outline, box: list) -> list:
    """A courtyard as a few boxes: an antenna module keeps a T free, not everything around it."""
    if outline.OutlineCount() != 1:
        return [box]
    line = outline.Outline(0)
    pts = [(line.CPoint(i).x / 1e6, line.CPoint(i).y / 1e6) for i in range(line.PointCount())]
    if len(pts) > 24:
        return [box]
    cuts = sorted({round(y, 2) for _, y in pts})
    cuts = [y for i, y in enumerate(cuts) if not i or y - cuts[i - 1] > 0.05]
    out = []
    for y0, y1 in zip(cuts, cuts[1:]):
        m, xs = (y0 + y1) / 2, []
        for (ax, ay), (bx, by) in zip(pts, pts[1:] + pts[:1]):
            if (ay > m) != (by > m):
                xs.append(ax + (bx - ax) * (m - ay) / (by - ay))
        if len(xs) < 2:
            continue
        if out and abs(out[-1][0] - min(xs)) < 0.05 and abs(out[-1][2] - max(xs)) < 0.05:
            out[-1][3] = y1
        else:
            out.append([min(xs), y0, max(xs), y1])
    return out if 1 <= len(out) <= 6 else [box]


def shapes(foot) -> list:
    """For each quarter turn: the box it needs, its body and pads, seen from its own origin (mm)."""
    out = []
    for turn in range(4):
        foot.SetPosition(pcbnew.VECTOR2I(0, 0))
        foot.SetOrientationDegrees(turn * 90)
        foot.BuildCourtyardCaches()
        yard = foot.GetCourtyard(pcbnew.F_CrtYd)
        box = yard.BBox() if yard.OutlineCount() else foot.GetBoundingBox(False)

        def mm(b):
            return [b.GetLeft() / 1e6, b.GetTop() / 1e6, b.GetRight() / 1e6, b.GetBottom() / 1e6]
        box = mm(box)
        drawn = [mm(g.GetBoundingBox()) for g in foot.GraphicalItems() if g.GetLayer() == pcbnew.F_Fab and "TEXT" not in g.GetClass()]
        body = [min(b[0] for b in drawn), min(b[1] for b in drawn), max(b[2] for b in drawn), max(b[3] for b in drawn)] if drawn else box
        pads = [(p.GetNumber(), p.GetPosition().x / 1e6, p.GetPosition().y / 1e6) for p in foot.Pads()]
        through = any(p.GetAttribute() == pcbnew.PAD_ATTRIB_PTH for p in foot.Pads())
        out.append({"box": box, "boxes": strips(yard, box), "body": body, "pads": pads, "through": through})
    foot.SetOrientationDegrees(0)
    return out


SIDES = {"left": 0, "top": 1, "right": 2, "bottom": 3}


def edge_turn(shape: list, side: str) -> int:
    """How a connector stands at its edge: with its opening to the outside, or lying along the edge when it opens upwards."""
    k = SIDES[side]
    def past(s):  # how far the body reaches over the pads on each side
        xs, ys = [q[1] for q in s["pads"]], [q[2] for q in s["pads"]]
        b = s["body"]
        return [min(xs) - b[0], min(ys) - b[1], b[2] - max(xs), b[3] - max(ys)]
    reach = [past(s) for s in shape]
    best = max(range(4), key=lambda t: reach[t][k] - max(reach[t][j] for j in range(4) if j != k))
    if reach[best][k] - sorted(reach[best])[2] > 0.8:
        return best
    along = [(s["box"][3] - s["box"][1]) - (s["box"][2] - s["box"][0]) for s in shape]
    return max(range(4), key=lambda t: along[t] if k in (0, 2) else -along[t])


def place(job: dict) -> dict:
    """Simulated annealing on the real courtyards: short nets (heavier for more current), parts that belong together next to each
    other, connectors at their edge, nothing over anything else."""
    rnd = random.Random(job["seed"])
    W, H, parts, stop = job["W"], job["H"], job["parts"], time.time() + job["seconds"]
    refs = list(parts)
    holes = job["holes"]
    at = {}

    def box(ref, spot):
        x, y, t = spot
        b = parts[ref]["shape"][t]["box"]
        return x + b[0] - MARGIN, y + b[1] - MARGIN, x + b[2] + MARGIN, y + b[3] + MARGIN, [(x + q[0] - MARGIN, y + q[1] - MARGIN, x + q[2] + MARGIN, y + q[3] + MARGIN) for q in parts[ref]["shape"][t]["boxes"]]

    def pin(ref, number, spot):
        for n, px, py in parts[ref]["shape"][spot[2]]["pads"]:
            if n == number:
                return spot[0] + px, spot[1] + py
        return spot[0], spot[1]

    def seat(ref):
        p = parts[ref]
        if p["edge"]:
            t = p["turn"]
            s = p["shape"][t]
            flush, body = p["flush"], s["body"]
            b = [body[0] - 0.5, body[1] - 0.5, body[2] + 0.5, body[3] + 0.5] if flush else s["box"]
            along = rnd.random()
            if p["edge"] in ("left", "right"):
                y = -b[1] + MARGIN + along * max(0, H - (b[3] - b[1]) - 2 * MARGIN)
                return (-body[0] if flush else -b[0] + 0.4, y, t) if p["edge"] == "left" else (W - body[2] if flush else W - b[2] - 0.4, y, t)
            x = -b[0] + MARGIN + along * max(0, W - (b[2] - b[0]) - 2 * MARGIN)
            return (x, -body[1] if flush else -b[1] + 0.4, t) if p["edge"] == "top" else (x, H - body[3] if flush else H - b[3] - 0.4, t)
        t = rnd.randrange(4)
        b = p["shape"][t]["box"]
        return (-b[0] + rnd.random() * max(0.1, W - (b[2] - b[0])), -b[1] + rnd.random() * max(0.1, H - (b[3] - b[1])), t)

    nets = job["nets"]
    of = {r: [] for r in refs}
    for i, (weight, pins) in enumerate(nets):
        for r in {x[0] for x in pins}:
            of[r].append(i)
    close = {r: [] for r in refs}
    for i, (a, r2, n2, own) in enumerate(job["near"]):
        close[a].append(i)
        close[r2].append(i)

    def length(i):
        weight, pins = nets[i]
        xs, ys = zip(*[pin(r, n, at[r]) for r, n in pins])
        return weight * (max(xs) - min(xs) + max(ys) - min(ys))

    def apart(i):
        a, r2, n2, own = job["near"][i]
        x, y = pin(r2, n2, at[r2])
        u, v = pin(a, own, at[a])
        return 6 * math.hypot(x - u, y - v)

    def crowd(ref):
        x0, y0, x1, y1, own = boxes[ref]
        cost = 0.0
        if not parts[ref]["edge"]:
            cost += 60 * (max(0, 0.4 - x0) + max(0, 0.4 - y0) + max(0, x1 - W + 0.4) + max(0, y1 - H + 0.4))
        for other in refs:
            if other != ref:
                a0, b0, a1, b1, theirs = boxes[other]
                if min(x1, a1) > max(x0, a0) and min(y1, b1) > max(y0, b0):
                    for p0, q0, p1, q1 in own:
                        for a0, b0, a1, b1 in theirs:
                            w, h = min(p1, a1) - max(p0, a0), min(q1, b1) - max(q0, b0)
                            if w > 0 and h > 0:
                                cost += 25 * min(w, h) + 12 * w * h
        for a0, b0, a1, b1 in holes:
            for p0, q0, p1, q1 in own:
                w, h = min(p1, a1) - max(p0, a0), min(q1, b1) - max(q0, b0)
                if w > 0 and h > 0:
                    cost += 80 * min(w, h) + 20
        return cost

    for r in refs:
        at[r] = seat(r)
    boxes = {r: box(r, at[r]) for r in refs}
    heat0, heat1, begin, n = 40.0, 0.02, time.time(), 0
    span = max(0.1, stop - begin)
    heat, reach = heat0, max(W, H)
    best, best_cost = dict(at), float("inf")

    def total():
        return sum(length(i) for i in range(len(nets))) + sum(apart(i) for i in range(len(job["near"]))), sum(crowd(r) for r in refs)
    while True:
        n += 1
        if n % 200 == 0:
            done = (time.time() - begin) / span
            if done >= 1:
                break
            heat = heat0 * (heat1 / heat0) ** done
            reach = max(0.4, max(W, H) * (1 - done) ** 2)
        a = rnd.choice(refs)
        pair = None
        roll = rnd.random()
        if roll < 0.08 and len(refs) > 1:
            pair = rnd.choice(refs)
            if pair == a or parts[a]["edge"] or parts[pair]["edge"]:
                continue
        moved = [a] if pair is None else [a, pair]
        lines, ties = {i for r in moved for i in of[r]}, {i for r in moved for i in close[r]}
        old = {r: at[r] for r in moved}
        before = sum(length(i) for i in lines) + sum(apart(i) for i in ties) + sum(crowd(r) for r in moved)
        if pair:
            at[a], at[pair] = (old[pair][0], old[pair][1], old[a][2]), (old[a][0], old[a][1], old[pair][2])
        elif parts[a]["edge"]:
            s = seat(a)
            b, body = parts[a]["shape"][s[2]]["box"], parts[a]["shape"][s[2]]["body"]
            if parts[a]["flush"]:
                b = [body[0] - 0.5, body[1] - 0.5, body[2] + 0.5, body[3] + 0.5]
            if parts[a]["edge"] in ("left", "right"):
                at[a] = (s[0], min(max(old[a][1] + rnd.gauss(0, reach / 3), -b[1] + MARGIN), max(-b[1] + MARGIN, H - b[3] - MARGIN)), s[2])
            else:
                at[a] = (min(max(old[a][0] + rnd.gauss(0, reach / 3), -b[0] + MARGIN), max(-b[0] + MARGIN, W - b[2] - MARGIN)), s[1], s[2])
        elif roll < 0.25:
            at[a] = (old[a][0], old[a][1], rnd.randrange(4))
        elif roll < 0.4 and close[a]:
            x, y = pin(*job["near"][rnd.choice(close[a])][1:3], at[job["near"][close[a][0]][1]]) if job["near"][close[a][0]][0] == a else (old[a][0], old[a][1])
            at[a] = (x + rnd.gauss(0, 2.5), y + rnd.gauss(0, 2.5), rnd.randrange(4))
        else:
            at[a] = (old[a][0] + rnd.gauss(0, reach / 3), old[a][1] + rnd.gauss(0, reach / 3), old[a][2])
        for r in moved:
            boxes[r] = box(r, at[r])
        change = sum(length(i) for i in lines) + sum(apart(i) for i in ties) + sum(crowd(r) for r in moved) - before
        if change > 0 and rnd.random() >= math.exp(-change / heat):
            for r in moved:
                at[r] = old[r]
                boxes[r] = box(r, old[r])
    # On a grid of 0.1 mm, as a person would place them, where that does no harm.
    for r in refs:
        if not parts[r]["edge"]:
            was, worse = at[r], crowd(r)
            at[r] = (round(was[0] * 10) / 10, round(was[1] * 10) / 10, was[2])
            boxes[r] = box(r, at[r])
            if crowd(r) > worse:
                at[r] = was
                boxes[r] = box(r, was)
    wire, over = total()
    return {"at": at, "wire": round(wire, 1), "over": round(over, 2), "moves": n, "seed": job["seed"]}


def layout(d: dict, c: dict, W: float, H: float, seeds: list, seconds: float) -> list:
    amps = net_currents(d)
    parts = {}
    for ref, p in c["parts"].items():
        shape = shapes(footprint(p["footprint"])) if "shape" not in p else p["shape"]
        p["shape"] = shape
        side = p.get("edge") if p.get("edge") in SIDES else None
        turn = int(p["turn"] / 90) % 4 if p.get("turn") is not None else edge_turn(shape, side) if side else 0
        # A connector that opens to the side, or an antenna, stands with its body at the edge.
        parts[ref] = {"shape": shape, "edge": side, "turn": turn, "flush": bool(side) and edge_flush(shape[turn], side)}
    nets = []
    for net, pins in d["nets"].items():
        pins = [tuple(x.split(".", 1)) for x in pins]
        nets.append((0.05 if net == "GND" else 0.6 if len(pins) > 8 else 1 + 4 * min(2, amps.get(net, 0)), pins))
    near = []
    for ref, p in c["parts"].items():
        to = str(p.get("near") or "")
        r2, _, n2 = to.partition(".")
        if r2 in c["parts"] and n2 and r2 != ref:
            net = c["owner"].get(to)
            own = next((n for n in p["pins"] if c["owner"].get("%s.%s" % (ref, n)) == net), next(iter(p["pins"])))
            near.append((ref, r2, n2, own))
    r = 3.4
    holes = [(x - r, y - r, x + r, y + r) for x, y in mounts(d, W, H)]
    jobs = [{"seed": s, "W": W, "H": H, "parts": parts, "nets": nets, "near": near, "holes": holes, "seconds": seconds} for s in seeds]
    with multiprocessing.get_context("fork").Pool(min(len(jobs), os.cpu_count() or 2)) as pool:
        return sorted(pool.map(place, jobs), key=lambda x: (x["over"] > 0.05, x["wire"]))


def edge_flush(s: dict, side: str) -> bool:
    xs, ys = [q[1] for q in s["pads"]], [q[2] for q in s["pads"]]
    b, k = s["body"], SIDES[side]
    reach = [min(xs) - b[0], min(ys) - b[1], b[2] - max(xs), b[3] - max(ys)]
    return reach[k] - sorted(reach)[2] > 0.8 or reach[k] > 1.5


def mounts(d: dict, W: float, H: float) -> list:
    return [(3.6, 3.6), (W - 3.6, 3.6), (3.6, H - 3.6), (W - 3.6, H - 3.6)] if d.get("holes", True) and min(W, H) >= 25 else []


def size(d: dict, c: dict, more: float) -> tuple:
    """The board's size: the user's, or from the room the parts need."""
    if d.get("size"):
        return float(d["size"][0]), float(d["size"][1])
    area, longest, deep, wide, high = 0.0, 10.0, 8.0, 0.0, 0.0
    corner = 14.5 if d.get("holes", True) else 0  # two mounting holes stand on the same side
    for p in c["parts"].values():
        p.setdefault("shape", shapes(footprint(p["footprint"])))
        s = p["shape"][0]
        b = s["body"] if p.get("edge") else s["box"]
        w, h = b[2] - b[0] + 2 * MARGIN, b[3] - b[1] + 2 * MARGIN
        area += w * h if p.get("edge") else sum((q[2] - q[0] + 2 * MARGIN) * (q[3] - q[1] + 2 * MARGIN) for q in s["boxes"])
        longest, deep = max(longest, w, h), max(deep, min(w, h))
        if p.get("edge") in SIDES:
            t = int(p["turn"] / 90) % 4 if p.get("turn") is not None else edge_turn(p["shape"], p["edge"])
            b = p["shape"][t]["box"]
            if p["edge"] in ("top", "bottom"):
                wide = max(wide, b[2] - b[0] + corner)
            else:
                high = max(high, b[3] - b[1] + corner)
    area = area * 1.65 + (4 * 55 if d.get("holes", True) else 0)
    # The board is the heat sink of its parts: on average it may take a good half of the warmth that its hottest place may have.
    watts = sum(float(x["watts"]) for x in d.get("heat") or [])
    area = max(area, watts / (2 * AIR * 0.55 * max(10, BOARD_MAX - float(d.get("ambient", AMBIENT)))) * 1e6) * more
    w = max(math.sqrt(area * 1.35), longest + 4, wide)
    return float(math.ceil(w)), float(math.ceil(max(area / w, deep + 4, high)))


def labels(board, d: dict, c: dict, W: float, H: float, X: float, Y: float) -> int:
    """The printing on the board: each name next to its part, on free board, never on a pad, a part or another name. What finds no
    place is left out and counted."""
    def mm(b, grow=0.0):
        return b.GetLeft() / 1e6 - grow, b.GetTop() / 1e6 - grow, b.GetRight() / 1e6 + grow, b.GetBottom() / 1e6 + grow
    taken = {pcbnew.F_SilkS: [], pcbnew.B_SilkS: []}
    body, left_out = {}, 0
    for f in board.GetFootprints():
        ref, drawn = f.GetReference(), []
        for pad in f.Pads():
            taken[pcbnew.F_SilkS].append(mm(pad.GetBoundingBox(), 0.2))
            if pad.GetAttribute() in (pcbnew.PAD_ATTRIB_PTH, pcbnew.PAD_ATTRIB_NPTH):
                taken[pcbnew.B_SilkS].append(mm(pad.GetBoundingBox(), 0.3))
        for g in f.GraphicalItems():
            if "TEXT" in g.GetClass():
                continue
            if g.GetLayer() == pcbnew.F_Fab:
                drawn.append(mm(g.GetBoundingBox()))
            elif g.GetLayer() == pcbnew.F_SilkS:
                x0, y0, x1, y1 = mm(g.GetBoundingBox(), 0.12)
                if min(x1 - x0, y1 - y0) < 0.6:
                    taken[pcbnew.F_SilkS].append((x0, y0, x1, y1))
                else:
                    taken[pcbnew.F_SilkS] += [(x0, y0, x1, y0 + 0.3), (x0, y1 - 0.3, x1, y1), (x0, y0, x0 + 0.3, y1), (x1 - 0.3, y0, x1, y1)]
        drawn += [mm(pad.GetBoundingBox()) for pad in f.Pads()]
        if drawn:
            body[ref] = (min(b[0] for b in drawn), min(b[1] for b in drawn), max(b[2] for b in drawn), max(b[3] for b in drawn))
            taken[pcbnew.F_SilkS].append(body[ref])

    def put(text, layer, spots, but=None) -> bool:
        for size_, angle, x, y in spots:
            text.SetTextSize(pcbnew.VECTOR2I(MM(size_), MM(size_)))
            text.SetTextThickness(MM(size_ * 0.15))
            text.SetTextAngleDegrees(angle)
            text.SetPosition(pcbnew.VECTOR2I(MM(x), MM(y)))
            x0, y0, x1, y1 = mm(text.GetBoundingBox(), 0.05)
            if x0 < X + 0.5 or y0 < Y + 0.5 or x1 > X + W - 0.5 or y1 > Y + H - 0.5:
                continue
            if all(x1 <= a or x0 >= e or y1 <= b or y0 >= f for a, b, e, f in taken[layer] if (a, b, e, f) != but):
                taken[layer].append((x0, y0, x1, y1))
                return True
        return False

    def around(box, wide):
        x0, y0, x1, y1 = box
        mx, my = (x0 + x1) / 2, (y0 + y1) / 2
        out = []
        for size_ in (1.0, 0.8):
            half = wide * size_ * 0.5
            for gap in (0.3, 0.8, 1.4):
                v, h = gap + size_ * 0.65, gap + half
                for slide in (0, 0.6, -0.6, 1.4, -1.4, (x1 - x0) * 0.3, (x0 - x1) * 0.3):
                    out += [(size_, 0, mx + slide, y0 - v), (size_, 0, mx + slide, y1 + v), (size_, 0, x0 - h, my + slide), (size_, 0, x1 + h, my + slide)]
                    out += [(size_, 90, x0 - v, my + slide), (size_, 90, x1 + v, my + slide)]
        return out
    parts = [f for f in board.GetFootprints() if f.GetReference() in c["parts"]]
    for f in sorted(parts, key=lambda f: (body[f.GetReference()][2] - body[f.GetReference()][0]) * (body[f.GetReference()][3] - body[f.GetReference()][1])):
        text, ref = f.Reference(), f.GetReference()
        text.SetKeepUpright(True)
        text.SetHorizJustify(pcbnew.GR_TEXT_H_ALIGN_CENTER)
        text.SetVertJustify(pcbnew.GR_TEXT_V_ALIGN_CENTER)
        x0, y0, x1, y1 = body[ref]
        inside = [(1.0, 0, (x0 + x1) / 2 + u * (x1 - x0), (y0 + y1) / 2 + v * (y1 - y0)) for u in (0, 0.2, -0.2) for v in (0, 0.2, -0.2, 0.35, -0.35)]
        if not put(text, pcbnew.F_SilkS, around(body[ref], len(ref) * 0.9)) and not put(text, pcbnew.F_SilkS, inside, body[ref]):
            text.SetVisible(False)
            left_out += 1

    def words(value, layer):
        t = pcbnew.PCB_TEXT(board)
        t.SetText(value)
        t.SetLayer(layer)
        t.SetMirrored(layer == pcbnew.B_SilkS)
        return t
    # What a person has to know with a cable in the hand: the signal at each pin of a plug.
    for f in parts:
        pads = list(f.Pads())
        if f.GetReference()[0] not in "JP" or len(pads) < 2 or len(pads) > 40 or any(p.GetAttribute() != pcbnew.PAD_ATTRIB_PTH for p in pads):
            continue
        for pad in pads:
            net = c["owner"].get("%s.%s" % (f.GetReference(), pad.GetNumber()), "")
            if not net or len(net) > 9:
                continue
            x, y = pad.GetPosition().x / 1e6, pad.GetPosition().y / 1e6
            b, half = body[f.GetReference()], len(net) * 0.9 * 0.8 * 0.5
            t = words(net, pcbnew.F_SilkS)
            tall = b[3] - b[1] > b[2] - b[0]
            if put(t, pcbnew.F_SilkS, [q for gap in (0.35, 0.8, 1.6, 2.2) for m in (0, 0.7, -0.7) for q in ([(0.8, 0, b[0] - gap - half, y + m), (0.8, 0, b[2] + gap + half, y + m)] if tall else [(0.8, 90, x + m, b[1] - gap - half), (0.8, 90, x + m, b[3] + gap + half)])]):
                board.Add(t)
    for value, size_, shift in ((d["title"][:48], 1.5, -1.4), ("Designed with ARO AI", 1.0, 1.4)):
        size_ = min(size_, (W - 12) / max(1, len(value)) / 0.95)
        if size_ >= 0.8:
            t = words(value, pcbnew.B_SilkS)
            if put(t, pcbnew.B_SilkS, [(size_, 0, X + W / 2, Y + H / 2 + shift + k * 3 * s_) for k in range(12) for s_ in (1, -1)]):
                board.Add(t)
    return left_out


def make_board(d: dict, c: dict, names: dict, comps: dict, spots: dict, W: float, H: float, folder: str, name: str):
    path = "%s/%s.kicad_pcb" % (folder, name)
    if os.path.exists(path):
        os.remove(path)
    board = pcbnew.NewBoard(path)
    X, Y = 100.0, 60.0
    nets = {}
    for full in sorted({v[0] for v in names.values()}):
        nets[full] = pcbnew.NETINFO_ITEM(board, full)
        board.Add(nets[full])
    for ref, p in c["parts"].items():
        foot = footprint(p["footprint"])
        lib, _, fp = p["footprint"].partition(":")
        foot.SetFPID(pcbnew.LIB_ID(lib, fp))
        foot.SetReference(ref)
        comp = comps[ref]
        foot.SetValue(kid(comp, "value", ""))
        stamp = kids(comp, "tstamps")[0][1:]
        foot.SetPath(pcbnew.KIID_PATH("/" + stamp[0]))
        for f in kids(kids(comp, "fields")[0], "field") if kids(comp, "fields") else []:
            key = kid(f, "name")
            if key not in ("Footprint", "Reference", "Value"):
                foot.SetField(key, f[2] if len(f) > 2 and isinstance(f[2], str) else "")
        for f in foot.GetFields():
            if f.GetName() not in ("Reference",):
                f.SetVisible(False)
        x, y, turn = spots[ref]
        board.Add(foot)
        foot.SetPosition(pcbnew.VECTOR2I(MM(X + x), MM(Y + y)))
        foot.SetOrientationDegrees(turn * 90)
        for pad in foot.Pads():
            got = names.get("%s.%s" % (ref, pad.GetNumber()))
            if got:
                pad.SetNet(nets[got[0]])
                pad.SetPinFunction(got[1])
                pad.SetPinType(got[2])
    for i, (x, y) in enumerate(mounts(d, W, H)):
        hole = pcbnew.FootprintLoad(SHARE + "/footprints/MountingHole.pretty", "MountingHole_3.2mm_M3")
        hole.SetFPID(pcbnew.LIB_ID("MountingHole", "MountingHole_3.2mm_M3"))
        hole.SetReference("H%d" % (i + 1))
        hole.SetAttributes(hole.GetAttributes() | pcbnew.FP_BOARD_ONLY | pcbnew.FP_EXCLUDE_FROM_BOM | pcbnew.FP_EXCLUDE_FROM_POS_FILES)
        for f in hole.GetFields():
            f.SetVisible(False)
        board.Add(hole)
        hole.SetPosition(pcbnew.VECTOR2I(MM(X + x), MM(Y + y)))
    edge = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
    edge.SetLayer(pcbnew.Edge_Cuts)
    edge.SetStart(pcbnew.VECTOR2I(MM(X), MM(Y)))
    edge.SetEnd(pcbnew.VECTOR2I(MM(X + W), MM(Y + H)))
    edge.SetCornerRadius(MM(min(2.0, W / 8, H / 8)))
    edge.SetWidth(MM(0.1))
    board.Add(edge)
    ground = next((n for n in nets if n.lstrip("/") == "GND"), None)
    if ground:
        for layer in (pcbnew.F_Cu, pcbnew.B_Cu):
            z = pcbnew.ZONE(board)
            z.SetLayer(layer)
            z.SetNet(nets[ground])
            z.SetZoneName("GND")
            o = z.Outline()
            o.NewOutline()
            for x, y in ((0.3, 0.3), (W - 0.3, 0.3), (W - 0.3, H - 0.3), (0.3, H - 0.3)):
                o.Append(MM(X + x), MM(Y + y))
            z.SetLocalClearance(MM(0.25))
            z.SetMinThickness(MM(0.2))
            z.SetThermalReliefGap(MM(0.25))
            z.SetThermalReliefSpokeWidth(MM(0.4))
            z.SetPadConnection(pcbnew.ZONE_CONNECTION_THT_THERMAL)
            z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
            board.Add(z)
    c["unnamed"] = labels(board, d, c, W, H, X, Y)
    pcbnew.SaveBoard(path, board)
    return path


def route(folder: str, name: str, seconds: float) -> dict:
    """Freerouting, without any connection to the outside."""
    path = "%s/%s" % (folder, name)
    board = pcbnew.LoadBoard(path + ".kicad_pcb")
    for x in (".dsn", ".ses"):
        if os.path.exists(path + x):
            os.remove(path + x)
    if not pcbnew.ExportSpecctraDSN(board, path + ".dsn"):
        raise RuntimeError("KiCad could not hand the board to the router.")
    env = {"JAVA_TOOL_OPTIONS": "", "_JAVA_OPTIONS": "", "HOME": folder, "HTTPS_PROXY": "", "HTTP_PROXY": "", "https_proxy": "", "http_proxy": ""}
    began = time.time()
    try:
        got = run([JAVA, "-Xmx2g", "-Djava.awt.headless=true", *["-D%s.proxy%s=%s" % (p, k, v) for p in ("http", "https") for k, v in (("Host", "127.0.0.1"), ("Port", "9"))], "-jar", ROUTER, "--gui.enabled=false", "--usage_and_diagnostic_data.disable_analytics=true",
                   "-de", "%s.dsn+%s.kicad_pro+%s.kicad_pcb" % (path, path, path), "-do", path + ".ses", "--router.autorouter.max_passes=60"], seconds, folder, env)
        log = got.stdout + got.stderr
    except subprocess.TimeoutExpired as e:
        log = "The router was stopped after %d seconds." % seconds
    open(folder + "/router.log", "w").write(log)
    if not os.path.exists(path + ".ses"):
        return {"ok": False, "seconds": round(time.time() - began, 1), "log": log[-1500:]}
    board = pcbnew.LoadBoard(path + ".kicad_pcb")
    ok = pcbnew.ImportSpecctraSES(board, path + ".ses")
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(path + ".kicad_pcb", board)
    return {"ok": bool(ok), "seconds": round(time.time() - began, 1), "log": log[-600:]}


def spread_heat(board, d: dict) -> int:
    """A patch of copper around the large pads of the parts that get warm: 4 mm more on each side, on the pad's own net. Not more,
    because the switching net of a supply should stay small. The fill keeps its distance from everything else."""
    warm, made = {x["ref"] for x in d.get("heat") or []}, 0
    for f in board.GetFootprints():
        if f.GetReference() not in warm:
            continue
        area = lambda p: p.GetBoundingBox().GetWidth() / 1e6 * p.GetBoundingBox().GetHeight() / 1e6  # noqa: E731
        most = max([area(p) for p in f.Pads()] or [0])
        for p in f.Pads():
            b = p.GetBoundingBox()
            # Heat leaves through the large pads; copper around thin legs would only cut off their neighbours.
            if p.GetDrillSizeX() or not p.GetNetname() or p.GetNetname().lstrip("/") == "GND" or area(p) < max(3, most * 0.4):
                continue
            z = pcbnew.ZONE(board)
            z.SetLayer(pcbnew.F_Cu)
            z.SetNet(p.GetNet())
            z.SetZoneName("HEAT_%s_%s" % (f.GetReference(), p.GetNumber()))
            z.SetAssignedPriority(10 + made)
            o, far, e = z.Outline(), MM(4), board.GetBoardEdgesBoundingBox()
            o.NewOutline()
            x0, y0, x1, y1 = max(e.GetLeft() + MM(0.5), b.GetLeft() - far), max(e.GetTop() + MM(0.5), b.GetTop() - far), min(e.GetRight() - MM(0.5), b.GetRight() + far), min(e.GetBottom() - MM(0.5), b.GetBottom() + far)
            for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
                o.Append(int(x), int(y))
            z.SetLocalClearance(MM(0.25))
            z.SetMinThickness(MM(0.25))
            z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
            z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
            board.Add(z)
            made += 1
    if made:
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    return made


def straighten(board, d: dict) -> int:
    """The copper added for the heat may already join what the router joined over the back. Then the detour of a fast net goes."""
    def open_():
        board.BuildConnectivity()
        c = board.GetConnectivity()
        c.RecalculateRatsnest()
        return c.GetUnconnectedCount(False)
    gone = 0
    for net in d.get("fast") or []:
        back = [t for t in board.GetTracks() if t.GetNetname().lstrip("/") == net and (t.GetClass() == "PCB_VIA" or t.GetLayer() == pcbnew.B_Cu)]
        if not back:
            continue
        before = open_()
        for t in back:
            board.Remove(t)
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        if open_() > before:
            for t in back:
                board.Add(t)
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        else:
            gone += len(back)
    return gone


def stitch(folder: str, name: str, d: dict) -> int:
    """Joins the ground of the front and the back at many places: a short way back for the current, and the heat of a part with a
    large ground pad gets to the other side. Only where both sides are ground already, so nothing else can be touched."""
    path = "%s/%s.kicad_pcb" % (folder, name)
    board = pcbnew.LoadBoard(path)
    if spread_heat(board, d):
        straighten(board, d)
        pcbnew.SaveBoard(path, board)
    zones = [z for z in board.Zones() if not z.GetIsRuleArea() and z.GetNetname().lstrip("/") == "GND"]
    if len(zones) < 2:
        return 0
    fills = [z.GetFilledPolysList(z.GetFirstLayer()) for z in zones]
    holes, pads, big = [], [], []
    for f in board.GetFootprints():
        for p in f.Pads():
            b = p.GetBoundingBox()
            pads.append((b.GetLeft(), b.GetTop(), b.GetRight(), b.GetBottom()))
            if p.GetDrillSizeX():
                holes.append((p.GetPosition().x, p.GetPosition().y))
            elif p.GetNetname().lstrip("/") == "GND" and b.GetWidth() / 1e6 * b.GetHeight() / 1e6 > 12:
                big.append(b)
    holes += [(t.GetPosition().x, t.GetPosition().y) for t in board.GetTracks() if t.GetClass() == "PCB_VIA"]
    tied = [(p.GetPosition().x, p.GetPosition().y) for f in board.GetFootprints() for p in f.Pads() if p.GetDrillSizeX() and p.GetNetname().lstrip("/") == "GND"]
    tied += [(t.GetPosition().x, t.GetPosition().y) for t in board.GetTracks() if t.GetClass() == "PCB_VIA" and t.GetNetname().lstrip("/") == "GND"]
    ring = [(math.cos(k * math.pi / 6) * MM(0.45), math.sin(k * math.pi / 6) * MM(0.45)) for k in range(12)]
    made = 0

    def via(x, y, apart):
        nonlocal made
        x, y = int(x), int(y)
        if any(math.hypot(x - a, y - b) < apart for a, b in holes) or any(a - MM(0.4) < x < c_ + MM(0.4) and b - MM(0.4) < y < d_ + MM(0.4) for a, b, c_, d_ in pads):
            return
        if not all(f.Contains(pcbnew.VECTOR2I(int(x + u), int(y + v))) for f in fills for u, v in ring + [(0, 0)]):
            return
        t = pcbnew.PCB_VIA(board)
        t.SetPosition(pcbnew.VECTOR2I(x, y))
        t.SetWidth(MM(RULES["via"]))
        t.SetDrill(MM(RULES["drill"]))
        t.SetNet(zones[0].GetNet())
        board.Add(t)
        holes.append((x, y))
        tied.append((x, y))
        made += 1
    others = [(x, x.GetNetname().lstrip("/") == "GND") for x in [p for f in board.GetFootprints() for p in f.Pads()] + list(board.GetTracks())]

    def way_out(line, layer) -> bool:
        """A ground pin between two others has no room for a via beside it: a short track leads out to the next free place."""
        nonlocal made
        for f in board.GetFootprints():
            for p in f.Pads():
                a = p.GetPosition()
                if p.GetNetname().lstrip("/") != "GND" or not p.IsOnLayer(layer) or not line.PointInside(a):
                    continue
                near = [(x, g) for x, g in others if abs(x.GetBoundingBox().Centre().x - a.x) < MM(25) and abs(x.GetBoundingBox().Centre().y - a.y) < MM(25)]
                free = lambda shape, on, gap: not any(x.IsOnLayer(on) and x.GetEffectiveShape(on).Collide(shape, MM(gap)) for x, g in near if not g)  # noqa: E731
                e = board.GetBoardEdgesBoundingBox()
                e.Inflate(-MM(1))
                spots = sorted(((math.hypot(dx, dy), dx, dy) for dx in range(-24, 25) for dy in range(-24, 25)))
                for far, dx, dy in spots:
                    b = pcbnew.VECTOR2I(int(a.x + dx * MM(0.4)), int(a.y + dy * MM(0.4)))
                    if far * 0.4 > 9 or not e.Contains(b) or any(math.hypot(b.x - u, b.y - v) < MM(0.6) for u, v in holes) or any(c0 - MM(0.4) < b.x < c2 + MM(0.4) and c1 - MM(0.4) < b.y < c3 + MM(0.4) for c0, c1, c2, c3 in pads):
                        continue
                    ring_, seg = pcbnew.SHAPE_CIRCLE(b, MM(RULES["via"] / 2)), pcbnew.SHAPE_SEGMENT(a, b, MM(0.4))
                    if free(ring_, pcbnew.F_Cu, 0.25) and free(ring_, pcbnew.B_Cu, 0.25) and free(seg, layer, 0.22):
                        t, v = pcbnew.PCB_TRACK(board), pcbnew.PCB_VIA(board)
                        t.SetStart(a)
                        t.SetEnd(b)
                        t.SetWidth(MM(0.4))
                        t.SetLayer(layer)
                        v.SetPosition(b)
                        v.SetWidth(MM(RULES["via"]))
                        v.SetDrill(MM(RULES["drill"]))
                        for x in (t, v):
                            x.SetNet(zones[0].GetNet())
                            board.Add(x)
                        holes.append((b.x, b.y))
                        tied.append((b.x, b.y))
                        made += 1
                        return True
        return False
    # Every piece of ground that is cut off by tracks or heat copper gets its own way to the other side.
    for z, fill in zip(zones, fills):
        for i in range(fill.OutlineCount()):
            line = fill.Outline(i)
            box, before = line.BBox(), made
            if any(box.Contains(pcbnew.VECTOR2I(int(x), int(y))) and line.PointInside(pcbnew.VECTOR2I(int(x), int(y))) for x, y in tied):
                continue
            step = MM(0.4)
            for y in range(box.GetTop(), box.GetBottom(), step):
                for x in range(box.GetLeft(), box.GetRight(), step):
                    if made == before and line.PointInside(pcbnew.VECTOR2I(x, y)):
                        via(x, y, MM(0.6))
            if made == before:
                way_out(line, z.GetFirstLayer())
    for b in big:
        for far in (0.8, 1.9):
            x0, y0, x1, y1 = b.GetLeft() - MM(far), b.GetTop() - MM(far), b.GetRight() + MM(far), b.GetBottom() + MM(far)
            for k in range(int((x1 - x0) / MM(1.2)) + 1):
                via(x0 + k * MM(1.2), y0, MM(1.0))
                via(x0 + k * MM(1.2), y1, MM(1.0))
            for k in range(int((y1 - y0) / MM(1.2)) + 1):
                via(x0, y0 + k * MM(1.2), MM(1.0))
                via(x1, y0 + k * MM(1.2), MM(1.0))
    e = board.GetBoardEdgesBoundingBox()
    for i in range(int(e.GetHeight() / MM(1.25))):
        for j in range(int(e.GetWidth() / MM(1.25))):
            via(e.GetLeft() + (j + 0.5) * MM(1.25), e.GetTop() + (i + 0.5) * MM(1.25), MM(7))
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(path, board)
    return made


def drc(folder: str, name: str) -> dict:
    out = folder + "/drc.json"
    got = run(["kicad-cli", "pcb", "drc", "--format", "json", "--severity-all", "--schematic-parity", "--refill-zones", "--save-board", "-o", out, "%s/%s.kicad_pcb" % (folder, name)], 120)
    if not os.path.exists(out):
        raise RuntimeError("KiCad could not check the board: " + (got.stderr or got.stdout)[-600:])
    return json.load(open(out))


# ---------------------------------------------------------------------------------------------------- current through the copper
RHO = 1.72e-5      # ohm mm
PLATING = 0.025    # mm, the wall of a plated hole
GRID = 0.1         # mm


def fill(points, w: int, h: int):
    """Which points of a grid lie inside a closed line: (row, column, picture of that corner), or None. KiCad joins the holes of a copper
    area to its edge by cuts, there and back on one line. When such a cut lies exactly on a row of the grid, the polygon of the drawing
    library (Pillow 11.1) fills that row right across the holes: copper that isn't there, and a short that isn't one. Here each row
    counts the edges it crosses; a cut is crossed twice, or not at all."""
    import numpy as np
    p = np.asarray(points, float)
    q = np.roll(p, -1, 0)
    down = (p[:, 1] < q[:, 1])[:, None]
    a, b = np.where(down, p, q), np.where(down, q, p)  # each edge from its upper end, so that both ways of a cut give the same figure
    first, last = np.clip(np.ceil(a[:, 1]), 0, h).astype(int), np.clip(np.ceil(b[:, 1]), 0, h).astype(int)
    many = last - first
    if many.max() <= 0:
        return None
    r0, r1, c0 = int(first[many > 0].min()), int(last.max()), int(np.clip(math.floor(p[:, 0].min()), 0, w))
    c1 = int(np.clip(math.ceil(p[:, 0].max()) + 1, c0, w))
    edge = np.repeat(np.arange(len(p)), many)
    row = np.arange(len(edge)) - np.repeat(np.cumsum(many) - many, many) + first[edge]
    x = a[edge, 0] + (row - a[edge, 1]) * (b[edge, 0] - a[edge, 0]) / (b[edge, 1] - a[edge, 1])
    crossed = np.zeros((r1 - r0, c1 - c0 + 1), np.uint8)
    np.add.at(crossed, (row - r0, np.clip(np.ceil(x), c0, c1).astype(int) - c0), 1)
    return r0, c0, np.bitwise_xor.accumulate(crossed & 1, 1)[:, :-1].astype(bool)


def pour(grid, points, value) -> None:
    """Fills a closed line into a grid of figures."""
    got = fill(points, grid.shape[1], grid.shape[0])
    if got:
        i, j, there = got
        grid[i:i + there.shape[0], j:j + there.shape[1]][there] = value


def flow(board, load: dict, folder: str) -> dict:
    """The direct current through the copper of one net, solved on a grid of 0.1 mm (the approach is that of kicad-power by
    hminhphi, MIT): voltage lost on the way, heat, and each track and via against IPC-2221. Computed, not measured."""
    import numpy as np
    from PIL import Image
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.sparse.linalg import splu
    layers = [pcbnew.F_Cu, pcbnew.B_Cu]
    net = next((str(n) for n in board.GetNetsByName().keys() if str(n).lstrip("/") == load["net"]), None)
    bb = board.GetBoardEdgesBoundingBox()
    ox, oy = bb.GetX() / 1e6 - GRID, bb.GetY() / 1e6 - GRID
    nx, ny = int(bb.GetWidth() / 1e6 / GRID) + 3, int(bb.GetHeight() / 1e6 / GRID) + 3

    fine = 4

    def raster(polys):
        """How much of each cell is copper, from 0 to 1."""
        img = np.zeros((ny * fine, nx * fine), np.uint8)
        for ps in polys:
            for i in range(ps.OutlineCount()):
                for k, line in enumerate([ps.Outline(i)] + [ps.Hole(i, j) for j in range(ps.HoleCount(i))]):
                    pts = [((line.CPoint(j).x / 1e6 - ox) / GRID * fine - 0.5, (line.CPoint(j).y / 1e6 - oy) / GRID * fine - 0.5) for j in range(line.PointCount())]
                    if len(pts) > 2:
                        pour(img, pts, 1 if k == 0 else 0)
        return img.astype(np.float32).reshape(ny, fine, nx, fine).mean((1, 3))

    def strokes(items, layer):
        """The same for tracks and vias, from the distance to their middle line: exact in width."""
        out = np.zeros((ny, nx), np.float32)
        for t in items:
            if not t.IsOnLayer(layer):
                continue
            hole = t.GetClass() == "PCB_VIA"
            ax, ay, bx, by = t.GetStart().x / 1e6, t.GetStart().y / 1e6, t.GetEnd().x / 1e6, t.GetEnd().y / 1e6
            half = (t.GetWidth(layer) if hole else t.GetWidth()) / 2e6
            j0, j1 = max(0, int((min(ax, bx) - half - ox) / GRID) - 1), min(nx, int((max(ax, bx) + half - ox) / GRID) + 2)
            i0, i1 = max(0, int((min(ay, by) - half - oy) / GRID) - 1), min(ny, int((max(ay, by) + half - oy) / GRID) + 2)
            x, y = ox + (np.arange(j0, j1) + 0.5) * GRID - ax, (oy + (np.arange(i0, i1) + 0.5) * GRID - ay)[:, None]
            dx, dy = bx - ax, by - ay
            along = np.clip((x * dx + y * dy) / ((dx * dx + dy * dy) or 1), 0, 1)
            cover = np.clip((half - np.hypot(x - along * dx, y - along * dy)) / GRID + 0.5, 0, 1)
            out[i0:i1, j0:j1] = np.maximum(out[i0:i1, j0:j1], cover)
        return out

    def poly(item, layer):
        s = pcbnew.SHAPE_POLY_SET()
        item.TransformShapeToPolygon(s, layer, 0, MM(0.005), pcbnew.ERROR_INSIDE)
        return s
    pads = {}
    for f in board.GetFootprints():
        for p in f.Pads():
            if p.GetNetname() == net:
                pads.setdefault("%s.%s" % (f.GetReference(), p.GetNumber()), []).append(p)
    mine = [t for t in board.GetTracks() if t.GetNetname() == net]
    poured = [raster([z.GetFilledPolysList(l) for z in board.Zones() if z.GetNetname() == net and z.IsOnLayer(l) and z.HasFilledPolysForLayer(l)]) for l in layers]
    cover = np.array([np.maximum(np.maximum(poured[k], strokes(mine, l)), raster([poly(p, l) for ps in pads.values() for p in ps if p.IsOnLayer(l)])) for k, l in enumerate(layers)])
    mask = cover > 0.05
    thick = board.GetDesignSettings().GetBoardThickness() / 1e6

    def cell(pos):
        return min(ny - 1, max(0, int((pos.y / 1e6 - oy) / GRID))), min(nx - 1, max(0, int((pos.x / 1e6 - ox) / GRID)))

    def barrel(drill):
        return math.pi * drill * PLATING / (RHO * thick)
    links = [(cell(t.GetPosition()), barrel(t.GetDrillValue() / 1e6), t) for t in mine if t.GetClass() == "PCB_VIA"]
    links += [(cell(p.GetPosition()), barrel(p.GetDrillSizeX() / 1e6) + 50, None) for ps in pads.values() for p in ps if p.GetDrillSizeX() > 0]
    for (i, j), _, _ in links:
        mask[:, i, j] = True
        cover[:, i, j] = 1

    def cells(place):
        sel = np.zeros_like(mask)
        for p in pads.get(place, []):
            for k, l in enumerate(layers):
                if p.IsOnLayer(l):
                    sel[k] |= (raster([poly(p, l)]) > 0.5) & mask[k]
        return sel
    source = cells(load["from"])
    if not source.any():
        return {"net": load["net"], "error": "no copper at %s" % load["from"]}
    # Only the copper that hangs together with the source.
    index = np.arange(mask.size).reshape(mask.shape)
    vi, vj = np.array([x[0][0] for x in links], int), np.array([x[0][1] for x in links], int)
    sides = lambda m: ((index[:, :, 1:][m[:, :, 1:] & m[:, :, :-1]], index[:, :, :-1][m[:, :, 1:] & m[:, :, :-1]]), (index[:, 1:][m[:, 1:] & m[:, :-1]], index[:, :-1][m[:, 1:] & m[:, :-1]]))  # noqa: E731
    (xa, xb), (ya, yb) = sides(mask)
    na, nb = np.concatenate([xa, ya, index[0, vi, vj]]), np.concatenate([xb, yb, index[1, vi, vj]])
    _, group = connected_components(coo_matrix((np.ones(len(na)), (na, nb)), shape=(mask.size, mask.size)), directed=False)
    mask = mask & np.isin(group, np.unique(group[source.ravel()])).reshape(mask.shape)
    push, terms = np.zeros(mask.shape), {}
    for place, a in load["to"].items():
        sel = cells(place) & mask
        if not sel.any():
            return {"net": load["net"], "error": "%s is not connected to %s" % (place, load["from"])}
        terms[place] = sel
        push[sel] += -float(a) / sel.sum()
    sheet = OZ_MM / RHO
    pair = lambda a, b, on: np.where(on, sheet * 2 * a * b / np.where(on, a + b, 1), 0)  # noqa: E731
    gx, gy = pair(cover[:, :, 1:], cover[:, :, :-1], mask[:, :, 1:] & mask[:, :, :-1]), pair(cover[:, 1:], cover[:, :-1], mask[:, 1:] & mask[:, :-1])
    vg = np.array([x[1] * bool(mask[0, x[0][0], x[0][1]]) for x in links])
    free = mask & ~source
    # Kirchhoff's law at every cell, solved directly; the copper of the source is at 0 V.
    (xa, xb), (ya, yb) = sides(mask)
    na, nb = np.concatenate([xa, ya, index[0, vi, vj]]), np.concatenate([xb, yb, index[1, vi, vj]])
    g = np.concatenate([gx[mask[:, :, 1:] & mask[:, :, :-1]], gy[mask[:, 1:] & mask[:, :-1]], vg])
    where = np.full(mask.size, -1)
    where[index[free]] = np.arange(int(free.sum()))
    ra, rb, n = where[na], where[nb], int(free.sum())
    both = (ra >= 0) & (rb >= 0)
    diag = np.bincount(ra[ra >= 0], g[ra >= 0], n) + np.bincount(rb[rb >= 0], g[rb >= 0], n)
    law = coo_matrix((np.concatenate([diag, -g[both], -g[both]]), (np.concatenate([np.arange(n), ra[both], rb[both]]), np.concatenate([np.arange(n), rb[both], ra[both]]))), shape=(n, n)).tocsc()
    rhs = push[free]
    got = splu(law, permc_spec="MMD_AT_PLUS_A", options={"SymmetricMode": True}, diag_pivot_thresh=0.0).solve(rhs)
    rest = float(np.abs(law @ got - rhs).sum() / (np.abs(rhs).sum() or 1))
    v = np.zeros(mask.shape)
    v[free] = got
    ix, iy = gx * (v[:, :, :-1] - v[:, :, 1:]), gy * (v[:, :-1] - v[:, 1:])
    jx, jy = np.zeros(mask.shape), np.zeros(mask.shape)
    jx[:, :, 1:] += ix / 2
    jx[:, :, :-1] += ix / 2
    jy[:, 1:] += iy / 2
    jy[:, :-1] += iy / 2
    dense = np.hypot(jx, jy) / GRID
    loss = float((gx * (v[:, :, 1:] - v[:, :, :-1]) ** 2).sum() + (gy * (v[:, 1:] - v[:, :-1]) ** 2).sum() + ((vg * (v[0, vi, vj] - v[1, vi, vj]) ** 2).sum() if len(vg) else 0))

    def across(k, x, y, dx, dy, w):
        """The current through a cut across the track."""
        long = math.hypot(dx, dy) or 1
        ux, uy, room = dx / long, dy / long, min(1.0, long / 4e6)
        steps, cuts = np.meshgrid(np.arange(-w / 2 - 1.5 * GRID, w / 2 + 1.5 * GRID, GRID / 4), np.linspace(-room, room, 21))
        jj, ii = ((x + ux * cuts - uy * steps - ox) / GRID).astype(int), ((y + uy * cuts + ux * steps - oy) / GRID).astype(int)
        ok = (ii >= 0) & (ii < ny) & (jj >= 0) & (jj < nx)
        return abs(float((jx[k, ii[ok], jj[ok]] * ux + jy[k, ii[ok], jj[ok]] * uy).sum())) / 4 / 21
    # Each track outside pads and pours: the current through its middle against what its width may carry at 20 degrees warmer.
    worst = {"percent": 0.0}
    for t in mine:
        if t.GetClass() == "PCB_VIA":
            continue
        k = layers.index(t.GetLayer()) if t.GetLayer() in layers else None
        a, b, w = t.GetStart(), t.GetEnd(), t.GetWidth() / 1e6
        i, j = cell(pcbnew.VECTOR2I((a.x + b.x) // 2, (a.y + b.y) // 2))
        if k is None or not mask[k, i, j] or poured[k][i, j] > 0.5:
            continue
        amps = across(k, (a.x + b.x) / 2e6, (a.y + b.y) / 2e6, b.x - a.x, b.y - a.y, w)
        percent = 100 * amps / amps_for(w * OZ_MM)
        if percent > worst["percent"]:
            worst = {"what": "track", "width": round(w, 2), "amps": round(amps, 2), "percent": round(percent, 1), "at": [round((a.x + b.x) / 2e6, 1), round((a.y + b.y) / 2e6, 1)], "layer": board.GetLayerName(t.GetLayer())}
    for ((i, j), g, t) in links:
        if t is not None and mask[0, i, j]:
            amps = abs(float(g * (v[0, i, j] - v[1, i, j])))
            drill = t.GetDrillValue() / 1e6
            percent = 100 * amps / amps_for(math.pi * drill * PLATING)
            if percent > worst["percent"]:
                worst = {"what": "via", "width": round(drill, 2), "amps": round(amps, 2), "percent": round(percent, 1), "at": [round(t.GetPosition().x / 1e6, 1), round(t.GetPosition().y / 1e6, 1)], "layer": "F.Cu to B.Cu"}
    tone = np.clip(dense / 5, 0, 1)
    pic = np.full((ny, 2 * nx + 12, 3), 255, np.uint8)
    for k in range(2):
        c0, c1, c2 = np.array([205, 222, 208.]), np.array([0, 158, 115.]), np.array([213, 94, 0.])
        t = tone[k][..., None]
        rgb = np.where(t < 0.5, c0 + (c1 - c0) * t * 2, c1 + (c2 - c1) * (t - 0.5) * 2)
        rgb[~mask[k]] = 255
        pic[:, k * (nx + 12):k * (nx + 12) + nx] = rgb.astype(np.uint8)
    safe = re.sub(r"[^A-Za-z0-9]+", "_", load["net"]).strip("_") or "net"
    Image.fromarray(pic).save("%s/current_%s.png" % (folder, safe))
    return {"net": load["net"], "from": load["from"], "amps": round(sum(abs(float(a)) for a in load["to"].values()), 3), "drop_mv": round(1000 * max(float(abs(v[s].mean())) for s in terms.values()), 1), "loss_mw": round(1000 * loss, 1), "worst": worst, "left_over": float("%.1e" % rest)}


# ------------------------------------------------------------------------------------------------------------ heat and layout
K_COPPER, K_BOARD = 400.0, 0.3   # W/(m K); the board material in all directions, the careful value
AIR = 10.0                       # W/(m2 K) on each side: still air and radiation together
BOARD_MAX = 105.0                # degrees, for ordinary FR-4
AMBIENT = 25.0


def heat(board, d: dict, folder: str, step: float = 0.2, air: float = AIR) -> dict:
    """How warm the board gets in still air when the heat of its parts has settled. Two sheets of copper as they really are, with the
    board material between and beside them and every plated hole; the heat of a part enters through its pads and leaves from both
    faces. Where a cell is partly copper, each fine row counts as conductors one after the other, so that a narrow gap keeps heat
    back and no temperature comes out too low for that reason. Heat that a part gives to the air itself is left out, which is the
    careful side. Computed, not measured. (That such a check belongs to a power board is a lesson of OpenPE, Apache-2.0.)"""
    import numpy as np
    from PIL import Image
    from scipy.sparse import coo_matrix
    from scipy.sparse.linalg import splu
    sources, ambient = d.get("heat") or [], float(d.get("ambient", AMBIENT))
    layers, fine = [pcbnew.F_Cu, pcbnew.B_Cu], 4
    bb = board.GetBoardEdgesBoundingBox()
    if bb.GetWidth() / 1e6 * bb.GetHeight() / 1e6 > 6000:
        step *= 2
    ox, oy, dot = bb.GetX() / 1e6, bb.GetY() / 1e6, step / fine
    nx, ny = math.ceil(bb.GetWidth() / 1e6 / step), math.ceil(bb.GetHeight() / 1e6 / step)

    def draw(shapes):
        img = np.zeros((ny * fine, nx * fine), np.uint8)
        for ps in shapes:
            for i in range(ps.OutlineCount()):
                for k, line in enumerate([ps.Outline(i)] + [ps.Hole(i, j) for j in range(ps.HoleCount(i))]):
                    pts = [((line.CPoint(j).x / 1e6 - ox) / dot - 0.5, (line.CPoint(j).y / 1e6 - oy) / dot - 0.5) for j in range(line.PointCount())]
                    if len(pts) > 2:
                        pour(img, pts, 1 if k == 0 else 0)
        return img.astype(bool)

    def poly(item, layer):
        s = pcbnew.SHAPE_POLY_SET()
        item.TransformShapeToPolygon(s, layer, 0, MM(0.005), pcbnew.ERROR_INSIDE)
        return s
    edge = pcbnew.SHAPE_POLY_SET()
    board.GetBoardPolygonOutlines(edge, False)
    solid = draw([edge])
    area = solid.reshape(ny, fine, nx, fine).mean((1, 3))
    here = area > 0.25
    pads = [(f.GetReference(), p) for f in board.GetFootprints() for p in f.Pads()]
    thick = board.GetDesignSettings().GetBoardThickness() / 1e6
    # Heat conductance of one sheet, W/K for a square of any size: the copper and half of the board under it.
    bare = K_BOARD * thick / 2 / 1000
    sheets = []
    for l in layers:
        metal = draw([z.GetFilledPolysList(l) for z in board.Zones() if z.IsOnLayer(l) and z.HasFilledPolysForLayer(l)])
        metal = (metal | draw([poly(t, l) for t in board.GetTracks() if t.IsOnLayer(l)] + [poly(p, l) for _, p in pads if p.IsOnLayer(l)])) & solid
        sheets.append((metal, np.where(metal, bare + K_COPPER * OZ_MM / 1000, bare)))
    index = np.arange(2 * ny * nx).reshape(2, ny, nx)
    a, b, g = [], [], []
    for k, (metal, k2) in enumerate(sheets):
        r2 = 1 / k2
        # From the middle of one cell to the middle of the next: fine squares in a row one after the other, the rows side by side.
        half = fine // 2
        along = r2[:, half:-half].reshape(ny, fine, nx - 1, fine).sum(3)
        gx = (1 / along).sum(1)
        down = r2[half:-half, :].reshape(ny - 1, fine, nx, fine).sum(1)
        gy = (1 / down).sum(2)
        ok = here[:, 1:] & here[:, :-1]
        a.append(index[k][:, 1:][ok]), b.append(index[k][:, :-1][ok]), g.append(gx[ok])
        ok = here[1:] & here[:-1]
        a.append(index[k][1:][ok]), b.append(index[k][:-1][ok]), g.append(gy[ok])
    a.append(index[0][here]), b.append(index[1][here]), g.append(K_BOARD * step * step / thick / 1000 * area[here])
    for item in [t for t in board.GetTracks() if t.GetClass() == "PCB_VIA"] + [p for _, p in pads if p.GetAttribute() == pcbnew.PAD_ATTRIB_PTH and p.GetDrillSizeX() > 0]:
        wide = (item.GetDrillValue() if item.GetClass() == "PCB_VIA" else item.GetDrillSizeX()) / 1e6
        i, j = int((item.GetPosition().y / 1e6 - oy) / step), int((item.GetPosition().x / 1e6 - ox) / step)
        if 0 <= i < ny and 0 <= j < nx and here[i, j]:
            a.append(index[0, i, j:j + 1]), b.append(index[1, i, j:j + 1]), g.append(np.array([K_COPPER * math.pi * wide * PLATING / thick / 1000]))
    a, b, g = np.concatenate(a), np.concatenate(b), np.concatenate(g)
    push, spots, out = np.zeros(2 * ny * nx), {}, []
    for one in sources:
        cover = np.zeros((2, ny, nx))
        for ref, p in pads:
            if ref == one["ref"]:
                for k, l in enumerate(layers):
                    if p.IsOnLayer(l) and (p.GetAttribute() == pcbnew.PAD_ATTRIB_PTH or k == (1 if board.FindFootprintByReference(ref).IsFlipped() else 0)):
                        cover[k] += draw([poly(p, l)]).reshape(ny, fine, nx, fine).mean((1, 3)) * here
        if not cover.sum():
            return {"error": "%s has no pads for its heat." % one["ref"]}
        push += (cover / cover.sum() * float(one["watts"])).ravel()
        spots[one["ref"]] = cover > 0.5 if (cover > 0.5).any() else cover > 0
    leave = np.tile((area * here * step * step * 1e-6 * air).ravel(), 2)
    keep = np.tile(here.ravel(), 2)
    where = np.full(2 * ny * nx, -1)
    n = int(keep.sum())
    where[keep] = np.arange(n)
    ra, rb = where[a], where[b]
    diag = leave[keep] + np.bincount(ra, g, n) + np.bincount(rb, g, n)
    law = coo_matrix((np.concatenate([diag, -g, -g]), (np.concatenate([np.arange(n), ra, rb]), np.concatenate([np.arange(n), rb, ra]))), shape=(n, n)).tocsc()
    warm = splu(law, permc_spec="MMD_AT_PLUS_A", options={"SymmetricMode": True}, diag_pivot_thresh=0.0).solve(push[keep])
    t = np.full(2 * ny * nx, np.nan)
    t[keep] = ambient + warm
    t = t.reshape(2, ny, nx)
    total = sum(float(x["watts"]) for x in sources)
    for one in sources:
        pad = float(t[spots[one["ref"]]].max())
        row = {"ref": one["ref"], "watts": float(one["watts"]), "pads": round(pad, 1)}
        if one.get("inside") is not None:
            row["chip"] = round(pad + float(one["watts"]) * float(one["inside"]), 1)
        if one.get("max") is not None:
            row["max"] = float(one["max"])
        out.append(row)
    k, i, j = np.unravel_index(np.nanargmax(t), t.shape)
    top = max(float(np.nanmax(t)), ambient + 1)
    big = max(2, round(1200 / max(nx, ny)))
    for side, file in enumerate(("heat.png", "heat-back.png")):
        x = np.clip((np.where(here, np.nan_to_num(t[side], nan=ambient), ambient) - ambient) / (top - ambient), 0, 1)
        fine = Image.fromarray((x * 65535).astype(np.float32), "F").resize((nx * big, ny * big), Image.BICUBIC)
        rgb = glow(np.clip(np.asarray(fine) / 65535, 0, 1))
        for line in np.arange(.2, 1, .2):  # lines of the same temperature
            v = np.asarray(fine) / 65535
            gy, gx = np.gradient(v)
            near = np.clip(1 - np.abs(v - line) / (np.hypot(gx, gy) * 1.1 + 1e-6), 0, 1)[..., None]
            rgb = rgb + (255 - rgb) * near * .28
        edge = Image.fromarray((here * 255).astype(np.uint8)).resize((nx * big, ny * big), Image.BICUBIC).point(lambda a: max(0, min(255, (a - 96) * 4)))
        one = Image.fromarray(rgb.astype(np.uint8))
        one.putalpha(edge)
        one.save("%s/%s" % (folder, file))
    spot = {f.GetReference(): f.GetPosition() for f in board.GetFootprints()}
    for row in out:
        row["at"] = [round((spot[row["ref"]].x / 1e6 - ox) / step / nx, 4), round((spot[row["ref"]].y / 1e6 - oy) / step / ny, 4)]
    return {"watts": round(total, 3), "ambient": ambient, "air": air, "hottest": round(float(np.nanmax(t)), 1), "at": [round(float(ox + (j + 0.5) * step), 1), round(float(oy + (i + 0.5) * step), 1)], "side": "front" if k == 0 else "back",
            "mean": round(float(np.nanmean(t)), 1), "parts": out, "balance": float("%.1e" % (abs(float((leave[keep] * warm).sum()) - total) / (total or 1)))}


def glow(x):
    """Colours from cool to hot, each step brighter than the one before."""
    import numpy as np
    c = np.array([[16, 22, 48], [38, 52, 128], [120, 48, 160], [214, 62, 110], [250, 140, 60], [255, 232, 160]], float)
    at = np.clip(x, 0, 1) * (len(c) - 1)
    low = np.minimum(at.astype(int), len(c) - 2)
    return c[low] + (c[low + 1] - c[low]) * (at - low)[..., None]


def times_too_warm(h: dict) -> float:
    """How far the worst place is over what it may have above the air: 1.0 is just right."""
    room = [(h["hottest"] - h["ambient"]) / max(1, BOARD_MAX - h["ambient"])]
    room += [(x["chip"] - h["ambient"]) / max(1, x["max"] - h["ambient"]) for x in h["parts"] if "chip" in x and "max" in x]
    return max(room)


def too_warm(h: dict) -> list:
    if h.get("error"):
        return [h["error"]]
    out = []
    for x in h["parts"]:
        if "chip" in x and "max" in x and x["chip"] > x["max"]:
            out.append("%s gets about %d degrees inside with %g W, and %d is allowed. Give it more copper area (a larger board), spread the heat over more parts, choose a cooler part or design a heat sink." % (x["ref"], round(x["chip"]), x["watts"], round(x["max"])))
    if h["hottest"] > BOARD_MAX:
        out.append("The board gets about %d degrees at %s, and ordinary board material should stay under %d. Less heat, or a larger board." % (round(h["hottest"]), max(h["parts"], key=lambda x: x["pads"])["ref"], BOARD_MAX))
    return out


NEAR_MM, NEAR_BULK_MM = 6.0, 12.0   # from a capacitor to the pin it was put near to, pad to pad; the second for large storage ones


def review(board, d: dict, c: dict) -> dict:
    """What an engineer looks at first on a board with a switcher or a fast line. Geometry only: it finds weak places and says nothing
    about whether the board would pass an emission test. (The kinds of check follow the EMC review of OpenPE, Apache-2.0.)"""
    pads = {}
    for f in board.GetFootprints():
        for p in f.Pads():
            pads.setdefault("%s.%s" % (f.GetReference(), p.GetNumber()), []).append(p)
    gap = lambda a, b: max(0.0, math.hypot(*(max(0, abs(getattr(a.GetPosition(), k) - getattr(b.GetPosition(), k)) - (getattr(a.GetBoundingBox(), s)() + getattr(b.GetBoundingBox(), s)()) / 2) for k, s in (("x", "GetWidth"), ("y", "GetHeight")))) / 1e6)  # noqa: E731
    near, notes = [], []
    for ref, p in c["parts"].items():
        aim = str(p.get("near") or "")
        net = c["owner"].get(aim)
        mine = [q for pin in p["pins"] if c["owner"].get("%s.%s" % (ref, pin)) == net for q in pads.get("%s.%s" % (ref, pin), [])]
        if ref[0] == "C" and net and mine and aim in pads:
            mm = round(min(gap(a, b) for a in mine for b in pads[aim]), 1)
            near.append({"ref": ref, "pin": aim, "mm": mm})
            if mm > (NEAR_BULK_MM if "Polarized" in p["symbol"] else NEAR_MM):
                notes.append("%s is %g mm from pin %s. A capacitor for a supply pin belongs within a few millimetres." % (ref, mm, aim))
    ground = [z for z in board.Zones() if re.fullmatch(r"/?(GND|AGND|DGND|PGND|VSS)", z.GetNetname())]
    fast = []
    for net in d.get("fast") or []:
        mm = over = 0.0
        holes = 0
        for t in board.GetTracks():
            if t.GetNetname().lstrip("/") != net:
                continue
            if t.GetClass() == "PCB_VIA":
                holes += 1
                continue
            other, long = pcbnew.B_Cu if t.GetLayer() == pcbnew.F_Cu else pcbnew.F_Cu, t.GetLength() / 1e6
            steps = max(1, math.ceil(long / 0.25))
            a, b = t.GetStart(), t.GetEnd()
            hit = 0
            for i in range(steps):
                q = (i + 0.5) / steps
                at = pcbnew.VECTOR2I(int(a.x + (b.x - a.x) * q), int(a.y + (b.y - a.y) * q))
                hit += any(z.IsOnLayer(other) and z.HasFilledPolysForLayer(other) and z.GetFilledPolysList(other).Contains(at) for z in ground)
            mm += long
            over += long * hit / steps
        share = round(100 * over / mm) if mm else 100
        fast.append({"net": net, "mm": round(mm, 1), "vias": holes, "over_ground": share})
        if share < 80:
            notes.append("%s runs only %d%% of its %g mm over ground. Its current returns by a detour there, which radiates." % (net, share, round(mm, 1)))
    loops = []
    for one in d.get("loops") or []:
        pts = [pads[x][0].GetPosition() for x in one.get("pins", []) if x in pads]
        if len(pts) > 2:
            mm2 = abs(sum(p.x / 1e6 * q.y / 1e6 - q.x / 1e6 * p.y / 1e6 for p, q in zip(pts, pts[1:] + pts[:1]))) / 2
            loops.append({"name": str(one.get("name", "loop"))[:60], "mm2": round(mm2, 1)})
    return {"near": near, "fast": fast, "loops": loops, "notes": notes[:20]}


# -------------------------------------------------------------------------------------------------------------- factory files
def bom(c: dict, comps: dict, path: str) -> int:
    groups = {}
    for ref, p in c["parts"].items():
        groups.setdefault((str(p.get("value") or ""), p["footprint"], str(p.get("mpn") or "")), []).append(ref)
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["References", "Quantity", "Value", "Footprint", "Manufacturer part number"])
        for (value, foot, mpn), refs in sorted(groups.items(), key=lambda x: x[1][0]):
            w.writerow([" ".join(sorted(refs, key=lambda r: (re.sub(r"\d", "", r), int(re.sub(r"\D", "", r))))), len(refs), value, foot, mpn])
    return len(groups)


def factory(folder: str, name: str, c: dict, comps: dict) -> list:
    pcb, out = "%s/%s.kicad_pcb" % (folder, name), folder + "/factory"
    os.makedirs(out + "/gerber", exist_ok=True)
    jobs = [["kicad-cli", "pcb", "export", "gerbers", "--layers", "F.Cu,B.Cu,F.Paste,B.Paste,F.SilkS,B.SilkS,F.Mask,B.Mask,Edge.Cuts", "--subtract-soldermask", "-o", out + "/gerber/", pcb],
            ["kicad-cli", "pcb", "export", "drill", "--format", "excellon", "--excellon-units", "mm", "--excellon-separate-th", "-o", out + "/gerber/", pcb],
            ["kicad-cli", "pcb", "export", "pos", "--format", "csv", "--units", "mm", "--exclude-dnp", "-o", out + "/positions.csv", pcb]]
    for j in jobs:
        got = run(j, 90)
        if got.returncode:
            raise RuntimeError("KiCad could not write the factory files: " + (got.stderr or got.stdout)[-400:])
    shutil.make_archive(out + "/gerbers", "zip", out + "/gerber")
    bom(c, comps, out + "/parts.csv")
    return sorted(os.path.relpath(x, folder) for x in glob.glob(out + "/**/*", recursive=True) if os.path.isfile(x))


def arc(a, b, centre, clockwise: bool) -> list:
    """Points from a to b around a centre; the same start and end is a full circle."""
    r, u, v = math.dist(a, centre), math.atan2(a[1] - centre[1], a[0] - centre[0]), math.atan2(b[1] - centre[1], b[0] - centre[0])
    turn = (u - v if clockwise else v - u) % (2 * math.pi) or 2 * math.pi
    n = max(2, math.ceil(turn / 0.1))
    return [(centre[0] + r * math.cos(u + (-1 if clockwise else 1) * turn * i / n), centre[1] + r * math.sin(u + (-1 if clockwise else 1) * turn * i / n)) for i in range(1, n)] + [b]


def sums(text: str, given: list) -> float:
    """One figure of an aperture macro: numbers, $1 and + - x / only."""
    t = re.sub(r"\$(\d+)", lambda m: "(%r)" % (given[int(m.group(1)) - 1] if int(m.group(1)) <= len(given) else 0.0), text).replace("x", "*").replace("X", "*")
    if not re.fullmatch(r"[-\d.e+*/() ]+", t):
        raise ValueError("a figure that can't be read: " + text[:40])
    return float(eval(t, {"__builtins__": {}}))  # noqa: S307 - only figures and signs are left


def gerber(path: str, step: float, x0: float, y0: float, w: int, h: int):
    """A Gerber file as a picture, one point for each `step` mm, read by nothing of KiCad: what the factory would see. (0, 0) is top left."""
    from PIL import Image, ImageDraw
    text = open(path).read()
    im = Image.new("1", (w, h))
    pen = ImageDraw.Draw(im)
    at = lambda p: ((p[0] - x0) / step, (y0 - p[1]) / step)  # noqa: E731
    macros, tools, scale, unit = {}, {}, 1e-6, 1.0
    now, pos, dark, mode, inside, line = None, (0.0, 0.0), 1, "G01", False, []

    def dot(p, d):
        (x, y), r = at(p), d / 2 / step
        pen.ellipse((x - r, y - r, x + r, y + r), fill=dark)

    def area(points, turn=0.0, p=(0.0, 0.0)):
        s, c = math.sin(math.radians(turn)), math.cos(math.radians(turn))
        points = [at((p[0] + x * c - y * s, p[1] + x * s + y * c)) for x, y in points]
        if len(points) < 5:
            pen.polygon(points, fill=dark)
            return
        got = fill(points, w, h)
        if got:
            i, j, there = got
            im.paste(dark, (j, i, j + there.shape[1], i + there.shape[0]), Image.fromarray(there.astype("uint8") * 255))

    def stroke(a, b, d):
        long = math.dist(a, b)
        if long > 1e-9 and d > 0:
            nx, ny = (b[1] - a[1]) / long * d / 2, (a[0] - b[0]) / long * d / 2
            area([(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)])

    def flash(p):
        kind, v = tools[now]
        if kind in ("C", "R", "O", "P"):
            wide, high = v[0] * unit, (v[1] if len(v) > 1 else v[0]) * unit
            if kind == "C":
                dot(p, wide)
            elif kind == "R":
                area([(-wide / 2, -high / 2), (wide / 2, -high / 2), (wide / 2, high / 2), (-wide / 2, high / 2)], 0, p)
            elif kind == "O":
                d, far = min(wide, high), abs(wide - high) / 2
                a, b = ((p[0] - far, p[1]), (p[0] + far, p[1])) if wide > high else ((p[0], p[1] - far), (p[0], p[1] + far))
                dot(a, d), dot(b, d), stroke(a, b, d)
            else:
                n = int(v[1])
                area([(wide / 2 * math.cos(2 * math.pi * i / n), wide / 2 * math.sin(2 * math.pi * i / n)) for i in range(n)], v[2] if len(v) > 2 else 0, p)
            return
        nonlocal dark
        for one in macros[kind]:
            f = [sums(x, v) for x in one.split(",")]
            code, on, was = int(f[0]), f[1] if int(f[0]) != 0 else 1, dark
            if code == 0:
                continue
            dark = was if on else 1 - was
            m = lambda i: f[i] * unit  # noqa: E731, B023
            if code == 1:
                s, c = (math.sin(math.radians(f[5])), math.cos(math.radians(f[5]))) if len(f) > 5 else (0.0, 1.0)
                dot((p[0] + m(3) * c - m(4) * s, p[1] + m(3) * s + m(4) * c), m(2))
            elif code == 4:
                n = int(f[2]) + 1
                area([(m(3 + 2 * i), m(4 + 2 * i)) for i in range(n)], f[3 + 2 * n] if len(f) > 3 + 2 * n else 0, p)
            elif code == 20:
                a, b, d = (m(3), m(4)), (m(5), m(6)), m(2)
                long = math.dist(a, b)
                if long:
                    nx, ny = (b[1] - a[1]) / long * d / 2, (a[0] - b[0]) / long * d / 2
                    area([(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)], f[7] if len(f) > 7 else 0, p)
            elif code == 21:
                a, b, x, y = m(2) / 2, m(3) / 2, m(4), m(5)
                area([(x - a, y - b), (x + a, y - b), (x + a, y + b), (x - a, y + b)], f[6] if len(f) > 6 else 0, p)
            else:
                raise ValueError("shape %d in a Gerber file" % code)
            dark = was
    for part in re.findall(r"%(.*?)%|([^*%]+)\*", text, re.S):
        if part[0]:
            for word in [part[0].replace("\n", "").rstrip("*")] if part[0].startswith("AM") else part[0].replace("\n", "").split("*"):
                if word.startswith("FSLA"):
                    scale = 10 ** -int(re.match(r"FSLAX\d(\d)", word).group(1))
                elif word.startswith("MO"):
                    unit = {"MM": 1.0, "IN": 25.4}[word[2:4]]
                elif word.startswith("AM"):
                    name, *rest = word[2:].split("*")
                    macros[name] = [x for x in rest if x and not x.startswith("0")]
                elif word.startswith("AD"):
                    n, kind, v = re.match(r"ADD(\d+)([\w.$-]+)(?:,(.*))?", word).groups()
                    tools[int(n)] = (kind, [float(x) for x in (v or "").split("X") if x])
                elif word.startswith("LP"):
                    dark = 1 if word[2] == "D" else 0
                elif word and word[0] != "T" and word[:2] not in ("LN", "IP"):
                    raise ValueError("the command %s in a Gerber file" % word[:12])
            continue
        word = part[1].strip()
        if not word or word.startswith("G04"):
            continue
        for g in re.findall(r"G(\d+)", word):
            g = int(g)
            if g in (1, 2, 3):
                mode = "G0%d" % g
            elif g == 36:
                inside, line = True, []
            elif g == 37:
                if len(line) > 2:
                    area(line)
                inside, line = False, []
        v = {k: int(n) * scale * unit for k, n in re.findall(r"([XYIJ])([+-]?\d+)", word)}
        d = re.search(r"D(\d+)$", word)
        if d and int(d.group(1)) >= 10:
            now = int(d.group(1))
            continue
        if not v and not d:
            continue
        to = (v.get("X", pos[0]), v.get("Y", pos[1]))
        do = int(d.group(1)) if d else 1
        if do == 3:
            flash(to)
        elif do == 2:
            if inside and len(line) > 2:
                area(line)
            line = [to] if inside else []
        else:
            way = [to] if mode == "G01" else arc(pos, to, (pos[0] + v.get("I", 0.0), pos[1] + v.get("J", 0.0)), mode == "G02")
            if inside:
                line += way
            else:
                kind, size = tools[now]
                if kind != "C":
                    raise ValueError("a line drawn with a shape that isn't round")
                last = pos
                dot(pos, size[0] * unit)
                for p in way:
                    stroke(last, p, size[0] * unit), dot(p, size[0] * unit)
                    last = p
        pos = to
    return im


def holes(path: str) -> list:
    """A drill file: [(x, y, diameter, x at the end, y at the end)] in mm; the end differs for a slot."""
    text, sizes, out, now, down, pos = open(path).read(), {}, [], None, False, (0.0, 0.0)
    if "METRIC" not in text:
        raise ValueError("a drill file that isn't in mm")
    for line in text.split("%", 1)[0].splitlines():
        m = re.match(r"T(\d+)C([\d.]+)", line)
        if m:
            sizes[int(m.group(1))] = float(m.group(2))
    for line in text.split("%", 1)[1].splitlines():
        m = re.fullmatch(r"T(\d+)", line.strip())
        if m:
            now = sizes.get(int(m.group(1)))
            continue
        down = True if line.startswith("M15") else False if line.startswith("M16") else down
        spots = [(float(a), float(b)) for a, b in re.findall(r"X(-?[\d.]+)Y(-?[\d.]+)", line)]
        if not spots:
            continue
        if "G85" in line:
            out.append((*spots[0], now, *spots[1]))
        elif down:
            out.append((*pos, now, *spots[-1]))
        elif not line.startswith("G00"):
            out.append((*spots[0], now, *spots[0]))
        pos = spots[-1]
    return out


def read_back(folder: str, name: str, c: dict) -> dict:
    """The finished factory files, read again by a reader that shares nothing with the program that wrote them, and held against the design:
    does the copper in them join exactly the pins it should, is every hole there, and is every pad free of the green mask? The board in
    KiCad may be right and the files still wrong; only the files are made. (The idea comes from tdaira/copperweft, MIT OR Apache-2.0.)"""
    import numpy as np
    from scipy import ndimage
    board = pcbnew.LoadBoard("%s/%s.kicad_pcb" % (folder, name))
    box, out = board.GetBoardEdgesBoundingBox(), {"problems": []}
    W, H = box.GetWidth() / 1e6, box.GetHeight() / 1e6
    step = 0.025 if W * H < 15_000 else 0.05
    x0, y0 = box.GetX() / 1e6 - 1, -box.GetY() / 1e6 + 1
    w, h = round((W + 2) / step), round((H + 2) / step)
    file = lambda end: "%s/factory/gerber/%s-%s" % (folder, name, end)  # noqa: E731
    read = lambda end: np.array(gerber(file(end), step, x0, y0, w, h))  # noqa: E731
    copper = {"F": read("F_Cu.gtl"), "B": read("B_Cu.gbl")}
    mask = {"F": read("F_Mask.gts"), "B": read("B_Mask.gbs")}
    drilled = [(x, True) for x in holes(file("PTH.drl"))] + ([(x, False) for x in holes(file("NPTH.drl"))] if os.path.exists(file("NPTH.drl")) else [])
    spot = lambda x, y: (min(h - 1, max(0, round((y0 - y) / step))), min(w - 1, max(0, round((x - x0) / step))))  # noqa: E731
    marked = {s: ndimage.label(copper[s])[0] for s in "FB"}
    marked["B"][marked["B"] > 0] += int(marked["F"].max())
    joined = list(range(int(max(marked["F"].max(), marked["B"].max())) + 1))

    def root(i):
        while joined[i] != i:
            joined[i] = joined[joined[i]]
            i = joined[i]
        return i
    for (x, y, size, x1, y1), plated in drilled:
        if not plated:
            continue
        n, reach, touched = max(1, math.ceil(math.dist((x, y), (x1, y1)) / size * 4)), math.ceil(size / 2 / step) + 1, set()
        yy, xx = np.ogrid[-reach:reach + 1, -reach:reach + 1]
        disc = np.argwhere(xx * xx + yy * yy <= reach * reach) - reach
        for i in range(n + 1 if (x, y) != (x1, y1) else 1):
            at = disc + spot(x + (x1 - x) * i / n, y + (y1 - y) * i / n)
            at = at[(at[:, 0] >= 0) & (at[:, 0] < h) & (at[:, 1] >= 0) & (at[:, 1] < w)]
            for s in "FB":
                touched |= set(np.unique(marked[s][at[:, 0], at[:, 1]]).tolist())
        touched = [root(i) for i in touched if i]
        for i in touched[1:]:
            joined[root(i)] = root(touched[0])
    # Spot by spot, the copper of the files against that of the board which went through the checks of rules, current and heat.
    unlike = []
    for s, layer in (("F", pcbnew.F_Cu), ("B", pcbnew.B_Cu)):
        polys = pcbnew.SHAPE_POLY_SET()
        board.ConvertBrdLayerToPolygonalContours(layer, polys)
        polys.Fracture()  # no holes any more: each piece is one line around, so that no piece wipes out another one inside it
        there = np.zeros((h, w), bool)
        for i in range(polys.OutlineCount()):
            ring = polys.Outline(i)
            pour(there, [((ring.CPoint(j).x / 1e6 - x0) / step, (y0 + ring.CPoint(j).y / 1e6) / step) for j in range(ring.PointCount())], True)
        # Two programs round an edge differently by a point or two, and by a few at a sharp tip. What is still left and at least half as wide as
        # the thinnest track is really missing, or really too much.
        solid = np.ones((3, 3) if step < 0.03 else (2, 2))
        for one, other, words in ((there, copper[s], "missing"), (copper[s], there, "too much")):
            for at in ndimage.find_objects(ndimage.label(ndimage.binary_opening(one & ~ndimage.binary_dilation(other, iterations=2), solid))[0]):
                unlike.append("%s on the %s near %.1f, %.1f mm" % (words, {"F": "front", "B": "back"}[s], at[1].start * step - 1, at[0].start * step - 1))
    # Which piece of copper each pin sits on, in the files; which net it belongs to, in the design.
    pieces, nets, covered, bare, pads = {}, {}, [], [], 0
    wanted = {(round(v.GetPosition().x / 1e6, 2), round(-v.GetPosition().y / 1e6, 2), round(v.GetDrill() / 1e6, 2)) for v in board.GetTracks() if v.GetClass() == "PCB_VIA"}
    for f in board.GetFootprints():
        for p in f.Pads():
            q, pin = p.GetPosition(), "%s.%s" % (f.GetReference(), p.GetNumber())
            x, y = q.x / 1e6, -q.y / 1e6
            if p.GetDrillSizeX():
                size = min(p.GetDrillSizeX(), p.GetDrillSizeY() or p.GetDrillSizeX())
                wanted.add((round(x, 2), round(y, 2), round(size / 1e6, 2)))
            if p.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH or not p.GetNumber():
                continue
            net = c["owner"].get(pin) or "nothing (%s)" % pin
            for s, layer, front in (("F", pcbnew.F_Cu, pcbnew.F_Mask), ("B", pcbnew.B_Cu, pcbnew.B_Mask)):
                if not p.IsOnLayer(layer):
                    continue
                pads += 1
                at = spot(x, y)
                if not copper[s][at]:
                    bare.append(pin)
                    continue
                piece = root(int(marked[s][at]))
                pieces.setdefault(piece, {}).setdefault(net, pin)
                nets.setdefault(net, {}).setdefault(piece, pin)
                if p.IsOnLayer(front) and not mask[s][at]:
                    covered.append(pin)
    some = lambda x: ", ".join(sorted(set(x))[:5]) + (" and more" if len(set(x)) > 5 else "")  # noqa: E731
    shorts = [" with ".join("%s (%s)" % (n, pin) for n, pin in sorted(v.items())[:3]) for v in pieces.values() if len(v) > 1]
    opens = ["%s (%s)" % (n, " / ".join(sorted(v.values())[:3])) for n, v in sorted(nets.items()) if len(v) > 1 and not n.startswith("nothing (")]
    mine = {(round((a + a1) / 2, 2), round((b + b1) / 2, 2), round(size, 2)) for (a, b, size, a1, b1), _ in drilled}
    close = lambda a, b: all(abs(i - j) <= 0.021 for i, j in zip(a, b))  # noqa: E731
    gone = [x for x in wanted if x not in mine and not any(close(x, y) for y in mine)]
    extra = [x for x in mine if x not in wanted and not any(close(x, y) for y in wanted)]
    line = read("Edge_Cuts.gm1")
    edge, around = np.argwhere(line), ndimage.label(~line)[0]
    shape = pcbnew.SHAPE_POLY_SET()
    board.GetBoardPolygonOutlines(shape, False)
    inside, due = float((around != around[0, 0]).sum()) * step * step, sum(shape.Outline(i).Area() for i in range(shape.OutlineCount())) / 1e12
    size = [round(float(v), 1) for v in (edge.max(0) - edge.min(0))[::-1] * step] if len(edge) else [0, 0]
    for bad, words in ((shorts, "join nets that must stay apart: "), (opens, "leave a net in pieces: "), (bare, "have no copper at "), (covered, "cover pads with the solder mask: "), (unlike, "have other copper than the board that was checked: ")):
        if bad:
            out["problems"].append("The factory files " + words + some(bad) + ".")
    if gone or extra:
        out["problems"].append("The drill files lack %d holes and have %d that the board doesn't have." % (len(gone), len(extra)))
    if abs(size[0] - W) > 0.3 or abs(size[1] - H) > 0.3 or abs(inside - due) > 0.02 * due + 0.2 * (W + H):
        out["problems"].append("The outline in the factory files is %g × %g mm and closes in %d mm²; the board is %g × %g mm with %d mm²." % (*size, inside, round(W, 1), round(H, 1), due))
    return {**out, "nets": len([n for n in nets if not n.startswith("nothing (")]), "pads": pads, "holes": len(drilled), "mm": size}


def studio(folder: str, name: str, d: dict, seconds: float) -> list:
    """The board photographed with its parts on it (board_studio.py). Nothing here says whether the board is right."""
    path = "%s/%s.kicad_pcb" % (folder, name)
    board = pcbnew.LoadBoard(path)
    box = board.GetBoardEdgesBoundingBox()
    cx, cy, parts, marks = box.GetCenter().x / 1e6, box.GetCenter().y / 1e6, [], {}
    said = {p["ref"]: p for p in d["parts"]}
    for f in board.GetFootprints():
        ref, full = f.GetReference(), f.GetFPID().GetUniStringLibId()
        lib, _, kind = full.partition(":")
        shapes3d = [m.m_Filename.replace("${KICAD10_3DMODEL_DIR}", SHARE + "/3dmodels") for m in f.Models()]
        near = pcbnew.BOX2I()  # the body as drawn for assembly, else what its pads take
        for g in f.GraphicalItems():
            if g.GetLayer() in (pcbnew.F_Fab, pcbnew.B_Fab) and g.GetClass() == "PCB_SHAPE":
                near.Merge(g.GetBoundingBox())
        if near.GetWidth() <= 0:
            for p in f.Pads():
                near.Merge(p.GetBoundingBox())
        m = near.GetCenter()
        parts.append({"ref": ref, "lib": lib, "name": kind, "model": any(os.path.exists(x) for x in shapes3d), "side": "back" if f.IsFlipped() else "front",
                      "x": m.x / 1e6 - cx, "y": cy - m.y / 1e6, "w": near.GetWidth() / 1e6, "h": near.GetHeight() / 1e6,
                      "pads": [[p.GetPosition().x / 1e6 - cx, cy - p.GetPosition().y / 1e6] for p in f.Pads()][:80] if "Pin" in kind else []})
        text = (said.get(ref) or {}).get("mpn") or (said.get(ref) or {}).get("value") or ""
        if re.match(r"(U|Q|L)\d", ref) and re.fullmatch(r"[\w.+/\- ]{2,24}", text):
            marks[ref] = text
    got = run(["kicad-cli", "pcb", "export", "glb", "-f", "--subst-models", "--include-tracks", "--include-pads", "--include-zones", "--include-silkscreen", "--include-soldermask",
               "--user-origin=%.4fx%.4fmm" % (cx, cy), "-o", folder + "/board.glb", path], 60, env={**os.environ, "KICAD10_3DMODEL_DIR": SHARE + "/3dmodels"})
    if not os.path.exists(folder + "/board.glb"):
        print("no 3D board: " + (got.stderr or got.stdout)[-300:])
        return []
    W, H = box.GetWidth() / 1e6, box.GetHeight() / 1e6
    flat = (1200, max(200, round(1200 * H / W))) if W >= H else (max(200, round(1200 * W / H)), 1200)
    font = FONTS + "/Inter-Medium.otf"
    job = {"glb": folder + "/board.glb", "out": folder, "look": d.get("colour") or "black", "parts": parts, "marks": marks, "seconds": seconds, "font": font if os.path.exists(font) else None,
           "views": [{"file": "hero.png", "view": "hero", "w": 1800, "h": 1060, "share": 2, "up": -0.04}] +
                    [{"file": v + ".png", "view": v, "w": flat[0], "h": flat[1], "share": 1, "samples": 48} for v in ("front", "back")]}
    json.dump(job, open(folder + "/studio-job.json", "w"))
    try:
        got = run([BLENDER, "-b", "--factory-startup", "--python-exit-code", "3", "--python", STUDIO, "--", folder + "/studio-job.json"], seconds * 1.3 + 15)
        said = got.stderr or got.stdout
    except subprocess.TimeoutExpired:  # what it has taken by then is still good: a picture is written when it is finished
        said = "stopped after %d s" % (seconds * 1.3 + 15)
    made = [v["file"] for v in job["views"] if os.path.exists("%s/%s" % (folder, v["file"]))]
    if len(made) < 3:
        print("the studio took %d of 3 pictures: %s" % (len(made), said[-600:]))
    return made


def pictures(folder: str, name: str, plain: bool = True) -> list:
    pcb, sch, made = "%s/%s.kicad_pcb" % (folder, name), "%s/%s.kicad_sch" % (folder, name), []
    jobs = [(["kicad-cli", "sch", "export", "pdf", "-o", folder + "/schematic.pdf", sch], "schematic.pdf"),
            (["kicad-cli", "pcb", "render", "--side", "top", "--quality", "high", "--background", "transparent", "--zoom", "1.25", "-w", "1600", "--height", "1100", "-o", folder + "/top.png", pcb], "top.png"),
            (["kicad-cli", "pcb", "render", "--side", "bottom", "--quality", "high", "--background", "transparent", "--zoom", "1.25", "-w", "1600", "--height", "1100", "-o", folder + "/bottom.png", pcb], "bottom.png"),
            (["kicad-cli", "pcb", "export", "svg", "--mode-single", "--page-size-mode", "2", "--exclude-drawing-sheet", "--layers", "B.Cu,F.Cu,F.Courtyard,Edge.Cuts", "-o", folder + "/copper.svg", pcb], "copper.svg")]
    if not plain:  # the studio takes them
        jobs = [j for j in jobs if j[1] not in ("top.png", "bottom.png")]
    from concurrent.futures import ThreadPoolExecutor

    def take(args) -> bool:
        try:
            return run(args, 100).returncode == 0
        except subprocess.TimeoutExpired:
            return False  # a picture less, not a board less
    with ThreadPoolExecutor(4) as pool:
        for got, file in pool.map(lambda j: (take(j[0]), j[1]), jobs):
            if got and os.path.exists("%s/%s" % (folder, file)):
                made.append(file)
    return made + [x for x in ("heat.png", "heat-back.png") if os.path.exists("%s/%s" % (folder, x))]


def sheet(folder: str) -> None:
    """The board on one page: photographed with its parts, its figures, both sides, and how warm it gets."""
    from PIL import Image, ImageDraw, ImageFont
    r, d = json.load(open(folder + "/result.json")), json.load(open(folder + "/design.json"))
    wide, gap, pad = 1800, 40, 70
    dark, card, line, ink, soft, accent = (9, 11, 15), (17, 20, 27), (38, 44, 56), (240, 243, 248), (146, 156, 173), (94, 200, 255)

    def font(size, weight="Regular"):
        path = "%s/Inter-%s.otf" % (FONTS, weight)
        return ImageFont.truetype(path, size) if os.path.exists(path) else ImageFont.load_default(size)

    def there(file):
        path = "%s/%s" % (folder, file)
        if not os.path.exists(path):
            return None
        one = Image.open(path).convert("RGBA")
        if file in ("top.png", "bottom.png"):  # without the shadow that KiCad draws around the board
            one.putalpha(one.getchannel("A").point(lambda v: 255 if v > 200 else 0))
        box = one.getchannel("A").getbbox()
        return one.crop(box) if box else one

    def fit(text, size, weight, room):
        while size > 18 and font(size, weight).getlength(text) > room:
            size -= 2
        f = font(size, weight)
        while text and f.getlength(text) > room:
            text = text[:-2].rstrip() + "…" if len(text) > 2 else ""
        return text, f

    hero, page = there("hero.png"), Image.new("RGB", (wide, 6000), dark)
    pen, y = ImageDraw.Draw(page), pad
    if hero:
        h = round(wide * hero.height / hero.width)
        fade = Image.linear_gradient("L").resize((wide, h)).point(lambda v: 255 if v < 190 else round(255 * (255 - v) / 65))
        shade = Image.linear_gradient("L").resize((wide, 330)).point(lambda v: round((255 - v) * .62))
        page.paste(hero.convert("RGB").resize((wide, h), Image.LANCZOS), (0, 0), fade)
        page.paste(Image.new("RGB", (wide, 330), dark), (0, 0), shade)
        y = h - 60
    title, f = fit(str(d.get("title") or "Circuit board"), 62, "SemiBold", wide - 2 * pad)
    pen.text((pad, pad - 10), title, font=f, fill=ink)
    size = (r.get("board") or {}).get("size") or [0, 0]
    state = "Passed all software checks. Not built or measured yet." if r.get("passed") else "Not finished: the checks found faults."
    pen.ellipse((pad, pad + 88, pad + 14, pad + 102), fill=(72, 214, 150) if r.get("passed") else (255, 176, 66))
    pen.text((pad + 28, pad + 78), state, font=font(27), fill=(198, 206, 220))
    if not hero:
        y = pad + 150

    b, hot = r.get("board") or {}, r.get("heat") or {}
    facts = [("%g × %g mm" % tuple(size), "Size"), (str((r.get("design") or {}).get("parts", "")), "Parts"), (str((r.get("design") or {}).get("nets", "")), "Connections"),
             ("%d" % b.get("layers", 2), "Copper layers"), ("%g m" % round(b.get("track_mm", 0) / 1000, 2), "Tracks"), (str(b.get("vias", "")), "Vias")]
    if hot.get("hottest"):
        facts.append(("%d °C" % round(hot["hottest"]), "Hottest place"))
    if b:
        each = (wide - 2 * pad) / len(facts)
        for i, (value, name) in enumerate(facts):
            x = pad + i * each
            if i:
                pen.line((x - 14, y + 8, x - 14, y + 84), fill=line, width=2)
            text, f = fit(value, 40, "SemiBold", each - 34)
            pen.text((x + (10 if i else 0), y), text, font=f, fill=ink)
            pen.text((x + (10 if i else 0), y + 56), name, font=font(23), fill=soft)
        y += 84 + gap + 14

    def cards(items, y):
        """Pictures beside each other in rounded cards, or below each other when they are long and narrow."""
        rows = [[x] for x in items] if items[0][1].width > 2.6 * items[0][1].height else [items]
        for row in rows:
            each = (wide - 2 * pad - gap * (len(row) - 1)) / len(row)
            grow = min(min((each - 90) / i.width, 760 / i.height) for _, i, *_ in row)
            high = round(max(i.height for _, i, *_ in row) * grow) + 150
            for n, (name, i, *more) in enumerate(row):
                x0 = round(pad + n * (each + gap))
                pen.rounded_rectangle((x0, y, x0 + each, y + high), 28, fill=card, outline=line, width=2)
                pen.text((x0 + 36, y + 28), name, font=font(26, "Medium"), fill=ink)
                one = i.resize((max(1, round(i.width * grow)), max(1, round(i.height * grow))), Image.LANCZOS)
                at = (round(x0 + (each - one.width) / 2), y + 94 + (high - 150 - one.height) // 2)
                page.paste(one, at, one)
                taken = []
                for ref, u, v, degrees in (more[0] if more else []):
                    f, text = font(24, "SemiBold"), "%s  %d °C" % (ref, round(degrees))
                    w, px, py = f.getlength(text) + 28, at[0] + u * one.width, at[1] + v * one.height
                    x1 = min(max(px - w / 2, x0 + 14), x0 + each - w - 14)
                    y1 = next((q for q in (py - 21 + s * 48 for s in (0, -1, 1, -2, 2, -3, 3)) if not any(abs(q - ty) < 46 and x1 < tx + tw and tx < x1 + w for tx, ty, tw in taken)), py - 21)
                    taken.append((x1, y1, w))
                    pen.rounded_rectangle((x1, y1, x1 + w, y1 + 42), 21, fill=(12, 14, 20), outline=(255, 255, 255), width=1)
                    pen.text((x1 + w / 2, y1 + 21), text, font=f, fill=(255, 255, 255), anchor="mm")
            y += high + gap
        return y

    sides = [(name, there(a) or there(z)) for name, a, z in (("Front", "front.png", "top.png"), ("Back", "back.png", "bottom.png"))]
    sides = [s for s in sides if s[1]]
    if sides:
        y = cards(sides, y)
    maps = [(name, there(file)) for name, file in (("Heat, front", "heat.png"), ("Heat, back (seen through the board)", "heat-back.png"))]
    if maps[0][1] and hot.get("hottest"):
        tags = [(q["ref"], *q["at"], q["pads"]) for q in sorted(hot["parts"], key=lambda q: -q["pads"])[:8] if q.get("at")]
        y = cards([(*maps[0], tags)] + [m for m in maps[1:] if m[1]], y)
        bar = Image.fromarray(ramp(520, 16))
        round_ = Image.new("L", bar.size, 0)
        ImageDraw.Draw(round_).rounded_rectangle((0, 0, 519, 15), 8, fill=255)
        page.paste(bar, (pad, y + 8), round_)
        pen.text((pad + 545, y), "%d to %d °C at full load, in still air of %d °C. Computed, not measured." % (round(hot["ambient"]), round(hot["hottest"]), round(hot["ambient"])), font=font(24), fill=soft)
        y += 32 + gap
    pen.text((pad, y), "Designed with ARO AI", font=font(24, "Medium"), fill=accent)
    # Some shapes come from KiCad's library, others are plain ones of the right size, and the library itself is not complete.
    pen.text((wide - pad, y), "Part shapes are for illustration", font=font(24), fill=soft, anchor="ra")
    page = page.crop((0, 0, wide, y + 30 + pad // 2))
    page.save(folder + "/sheet.jpg", quality=90, optimize=True, progressive=True, subsampling=0)


def ramp(w: int, h: int):
    import numpy as np
    return np.repeat(glow(np.linspace(0, 1, w))[None], h, 0).astype(np.uint8)


README = """This board was designed by ARO and checked by software (KiCad's rules, the current in its copper, its heat).
It was NOT built or measured. Have an engineer look at it before money is spent on it. Not for mains voltage.

board.kicad_pro     open this with KiCad 10
schematic.pdf       the schematic
sheet.jpg           the board with its parts, both sides, and its temperatures at full load
result.json         everything the tools found
factory/gerbers.zip what a board factory needs: two layers, 1.6 mm, 35 um copper
factory/parts.csv   the parts to buy
factory/positions.csv  where a machine places them

The Gerber files carry no colour. The pictures show {} with gold pads (ENIG): choose that when you order, or any other.
{}
KiCad's symbols and footprints: CC BY-SA 4.0, with an exception that leaves your own board free of that licence.
"""


def pack(folder: str) -> None:
    """The two files for the user, as texts: the way back from the machine carries nothing else."""
    try:
        sheet(folder)
    except Exception as e:  # noqa: BLE001 - a board without its picture is still a board
        print("no sheet: %s" % e)
    ready = os.path.exists(folder + "/factory/gerbers.zip")
    names = ["board.kicad_pro", "board.kicad_pcb", "board.kicad_sch", "sym-lib-table", "fp-lib-table", "schematic.pdf", "sheet.jpg", "result.json", "design.json"]
    with zipfile.ZipFile(folder + "/files.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr("READ ME.txt", README.format(json.load(open(folder + "/design.json")).get("colour") or "black", "" if ready else "\nNOT FINISHED: the tools found faults (see result.json), so there are no factory files.\n"))
        for f in names + ["factory/gerbers.zip", "factory/parts.csv", "factory/positions.csv"]:
            if os.path.exists("%s/%s" % (folder, f)):
                z.write("%s/%s" % (folder, f), f)
    for f in ("sheet.jpg", "files.zip"):
        if os.path.exists("%s/%s" % (folder, f)):
            # The machine gives back texts of up to 1 MB each.
            text = base64.b64encode(pathlib.Path("%s/%s" % (folder, f)).read_bytes()).decode()
            for i in range(0, len(text), 900_000):
                pathlib.Path("%s/%s.%d.b64" % (folder, f.split(".")[0], i // 900_000)).write_text(text[i:i + 900_000])


# ---------------------------------------------------------------------------------------------------------------- the whole job
def router_version() -> str:
    try:
        return pathlib.Path(ROUTER).with_name("freerouting.version").read_text().strip()
    except OSError:
        return ""


def main(source: str, folder: str, budget: float) -> dict:
    folder = os.path.abspath(folder)
    os.makedirs(folder, exist_ok=True)
    shutil.rmtree(folder + "/factory", ignore_errors=True)  # of an earlier run: factory files only ever belong to a board that passed
    for old in ("heat.png", "heat-back.png", "hero.png", "front.png", "back.png", "top.png", "bottom.png"):
        pathlib.Path("%s/%s" % (folder, old)).unlink(missing_ok=True)
    d, name = json.load(open(source)), "board"
    r = {"tools": {"KiCad": pcbnew.Version(), "Freerouting": os.environ.get("ARO_FREEROUTING_VERSION") or router_version()}, "stage": "design", "passed": False, "problems": []}
    left = lambda: budget - (time.time() - START)  # noqa: E731
    try:
        c = check(d)
        r["footprints"] = {ref: p["footprint"] for ref, p in c["parts"].items()}
        r["design"] = {"left_open": c["left"], "parts": len(c["parts"]), "nets": len(d["nets"]), "volts_stated": len(d.get("volts") or {}), "limits_stated": len(d.get("limits") or [])}
        r["stage"] = "schematic"
        project(folder, name, d)
        schematic(d, c, folder, name)
        found = erc(folder, name)
        r["erc"] = {"errors": [x["text"] for x in found if x["severity"] == "error"][:20], "warnings": [x["text"] for x in found if x["severity"] != "error"][:20]}
        same, names, comps = netlist(d, c, folder, name)
        r["netlist"] = same
        if r["erc"]["errors"] or same["different"]:
            r["problems"] = r["erc"]["errors"] or ["KiCad reads these pins on another net than designed: " + ", ".join(same["different"])]
            return r
        r["stage"], best, tries, more = "board", None, [], 1.0
        for attempt in range(4):
            if attempt and left() < 90:
                break
            W, H = size(d, c, more)
            more += 0.18
            got = layout(d, c, W, H, [11 * attempt + s for s in range(4)], min(14, max(5, left() * 0.08)))
            spots = got[0]
            if spots["over"] > 0.05:
                tries.append({"size": [W, H], "placed": False, "over": spots["over"]})
                if d.get("size") and attempt:
                    break
                continue
            make_board(d, c, names, comps, spots["at"], W, H, folder, name)
            project(folder, name, d)
            routed = route(folder, name, min(240, max(40, left() * 0.45)))
            tied = stitch(folder, name, d) if routed["ok"] else 0
            rep = drc(folder, name)
            errors, open_ = [x for x in rows(rep) if x["severity"] == "error" and x["type"] != "unconnected_items"], len(rep.get("unconnected_items", []))
            one = {"size": [W, H], "placed": True, "wire_mm": spots["wire"], "router_seconds": routed["seconds"], "ground_ties": tied, "errors": len(errors), "open": open_}
            tries.append(one)
            need = 0.0
            if not open_ and not errors and d.get("heat"):
                h = heat(pcbnew.LoadBoard("%s/%s.kicad_pcb" % (folder, name)), d, folder)
                need = 0.0 if h.get("error") else times_too_warm(h)
                one["hottest"] = h.get("hottest")
            score = (open_, len(errors), max(1.0, need), W * H)
            if best is None or score < best[0]:
                best = (score, one, rep)
                for ext in (".kicad_pcb", ".kicad_pro"):
                    shutil.copy("%s/%s%s" % (folder, name, ext), "%s/best%s" % (folder, ext))
            if not open_ and not errors and need <= 1:
                break
            if need > 1:
                # The board itself is the heat sink: more of it, as much as the heat asks for.
                if d.get("size") or W * H > 16000:
                    break
                more = (more - 0.18) * min(3.0, need ** 1.5 * 1.1)
        r["tries"] = tries
        if best is None:
            r["problems"] = ["The parts do not fit on %g x %g mm." % tuple(tries[-1]["size"])]
            return r
        for ext in (".kicad_pcb", ".kicad_pro"):
            shutil.move("%s/best%s" % (folder, ext), "%s/%s%s" % (folder, name, ext))
        (_, one, rep) = best
        found = rows(rep)
        r["drc"] = {"errors": [x["text"] for x in found if x["severity"] == "error" and x["type"] != "unconnected_items"][:20], "open": [x["text"] for x in found if x["type"] == "unconnected_items"][:20],
                    "warnings": [x["type"] for x in found if x["severity"] == "warning"], "parity": len(rep.get("schematic_parity", []))}
        r["drc"]["warnings"] = {k: r["drc"]["warnings"].count(k) for k in sorted(set(r["drc"]["warnings"]))}
        r["parity"] = [x["text"] for x in rows({"schematic_parity": rep.get("schematic_parity", [])})][:10]
        board = pcbnew.LoadBoard("%s/%s.kicad_pcb" % (folder, name))
        tracks = list(board.GetTracks())
        r["board"] = {"size": one["size"], "layers": 2, "vias": sum(t.GetClass() == "PCB_VIA" for t in tracks), "track_mm": round(sum(t.GetLength() for t in tracks if t.GetClass() != "PCB_VIA") / 1e6), "names_left_out": c.get("unnamed", 0), "narrowest": min([round(t.GetWidth() / 1e6, 3) for t in tracks if t.GetClass() != "PCB_VIA"] or [0])}
        r["problems"] = r["drc"]["open"] + r["drc"]["errors"]
        if not r["problems"]:
            r["stage"] = "current"
            r["current"] = [flow(board, load, folder) for load in d.get("currents") or []]
            for x in r["current"]:
                if x.get("error"):
                    r["problems"].append("%s: %s" % (x["net"], x["error"]))
                elif x["worst"]["percent"] > 100:
                    w = x["worst"]
                    r["problems"].append("%s: %s A through a %s of %g mm at %s is %d%% of what it may carry." % (x["net"], w["amps"], w["what"], w["width"], w["at"], w["percent"]))
            r["layout"] = review(board, d, c)
            if d.get("heat") and not r["problems"]:
                r["stage"] = "heat"
                r["heat"] = heat(board, d, folder)
                r["problems"] = too_warm(r["heat"])
        sound = not r["problems"] and not r["parity"]
        r["pictures"] = pictures(folder, name, not sound or left() < 60 or not os.path.exists(BLENDER))
        if not r["problems"] and not r["parity"]:
            r["stage"] = "factory"
            r["factory"] = factory(folder, name, c, comps)
            try:
                r["read_back"] = read_back(folder, name, c)
            except Exception as e:  # noqa: BLE001 - files that can't be read are not files to send away
                r["read_back"] = {"problems": ["The factory files could not be read back: %s" % str(e)[:200]]}
            r["problems"] = r["read_back"]["problems"]
        if r.get("factory") and r["problems"]:
            shutil.rmtree(folder + "/factory")  # nobody may send these to a factory
            del r["factory"]
        elif r.get("factory"):
            r["passed"], r["stage"] = True, "done"
            if "top.png" not in r["pictures"]:
                try:
                    r["pictures"] += studio(folder, name, d, min(110, (left() - 30) / 1.3))
                except Exception as e:  # noqa: BLE001 - the board is finished, with or without its photograph
                    print("no studio: %s" % str(e)[-300:])
                if not {"front.png", "back.png"} <= set(r["pictures"]):  # KiCad's own picture for each side that the studio did not finish
                    r["pictures"] = pictures(folder, name) + [x for x in r["pictures"] if x in ("hero.png", "front.png", "back.png")]
        elif r["parity"] and not r["problems"]:
            r["problems"] = r["parity"]
        return r
    except Wrong as e:
        r["problems"] = str(e).split("\n")
        return r
    except Exception as e:
        r["passed"], r["problems"] = False, r["problems"] or ["The board tool itself failed at the step \"%s\": %s" % (r["stage"], str(e)[:300])]
        raise
    finally:
        r["seconds"] = round(time.time() - START, 1)
        json.dump(r, open(folder + "/result.json", "w"), indent=1)


if __name__ == "__main__":
    args = [x for x in sys.argv[1:] if x != "--pack"]
    done = main(args[0], args[1], float(args[2]) if len(args) > 2 else 280)
    if "--pack" in sys.argv:
        shutil.copy(args[0], args[1] + "/design.json")
        pack(os.path.abspath(args[1]))
    print(json.dumps({k: done[k] for k in ("passed", "stage", "problems", "seconds") if k in done}))
