"""ARO's schematic drawer (docs/ELECTRONICS_AND_CHIPS.md). Runs in the sandbox next to eda_runner.py.

It draws the circuit that was simulated: from the netlist, not from the model's words. The drawing is an xschem file
(https://xschem.sourceforge.io, the file format only; every symbol here is ARO's own), so an engineer can open, change and simulate it.
A drawing can lie, so it is read back from its own lines, and only shown when it says exactly the same circuit as the netlist.

supabase/functions/_shared/electronics/schematic.ts holds a copy of this file (scripts/build_eda_runner.ts; a test compares them).
"""
import heapq
import math
import os
import random
import re
import time
from concurrent.futures import ProcessPoolExecutor

G = 20                       # the grid of the drawing; pins are always on it
MOST = 60                    # more parts than this are no longer a drawing anyone can read
GROUND = ("0", "gnd")

# ---------------------------------------------------------------------------------------------------------------------- netlist

NODES = {"R": 2, "C": 2, "L": 2, "D": 2, "V": 2, "I": 2, "B": 2, "F": 2, "H": 2, "Q": 3, "J": 3, "Z": 3, "M": 4, "E": 4, "G": 4, "S": 4, "T": 4, "W": 2, "O": 4, "U": 3}


def joined(netlist: str) -> list:
    out = []
    for line in netlist.splitlines():
        line = line.strip()
        if line.startswith("+") and out:
            out[-1] += " " + line[1:].strip()
        elif line and not line.startswith("*"):
            out.append(line)
    return out


def words(line: str) -> list:
    """The words of a line; what stands in brackets, braces or quotes stays together."""
    out, depth, now, quote = [], 0, "", ""
    for c in line:
        if quote:
            quote = "" if c == quote else quote
        elif c in "\"'":
            quote = c
        elif c in "({":
            depth += 1
        elif c in ")}":
            depth = max(0, depth - 1)
        if c.isspace() and not depth and not quote:
            if now:
                out.append(now)
            now = ""
        else:
            now += c
    return out + ([now] if now else [])


def read(netlist: str) -> dict:
    """{parts: [{ref, kind, nodes, value}], other: [lines that are no parts], subs: {name: ports}, models: {name: type}}. Parts inside a .subckt are its own affair."""
    parts, other, subs, models, depth = [], [], {}, {}, 0
    for line in joined(netlist):
        w = words(line)
        head = w[0].lower()
        if head == ".subckt":
            if not depth and len(w) > 1:
                subs[w[1].lower()] = [x for x in w[2:] if "=" not in x and x.lower() != "params:"]
            depth += 1
        if depth or head.startswith(".") or head[0] == "k":
            m = re.match(r"\.model\s+(\S+)\s+(\w+)", line, re.I)
            if m and not depth:
                models[m.group(1).lower()] = m.group(2).lower()
            other.append(line)
            if head == ".ends":
                depth -= 1
            continue
        parts.append(w)
    out = []
    for w in parts:
        kind = w[0][0].upper()
        if kind == "X":
            named = [x for x in w[1:] if "=" not in x and x.lower() != "params:"]
            count = len(named) - 1
        else:
            count = NODES.get(kind, 0)
            if kind == "Q" and len(w) > 5 and w[4].lower() not in models and w[5].lower() in models:
                count = 4
        if not count or len(w) < count + 1:
            raise ValueError("can't be drawn: " + " ".join(w)[:60])
        out.append({"ref": w[0], "kind": kind, "nodes": [x.lower() for x in w[1:count + 1]], "value": " ".join(w[count + 1:])})
    return {"parts": out, "other": other, "subs": subs, "models": models}


# ---------------------------------------------------------------------------------------------------------------------- symbols
# Pins in the order of the netlist, on the grid; strokes as ("l", x, y, x, y, ...), ("f", ...) filled, ("c", x, y, r), ("a", x, y, r, start, sweep), ("t", x, y, text).

def two(*strokes, half=14) -> dict:
    return {"pins": [(0, -40), (0, 40)], "draw": list(strokes), "box": (-half, -40, half, 40)}


SYMBOLS = {
    "res": two(("l", 0, -40, 0, -25), ("l", 0, 40, 0, 25), ("l", -8, -25, 8, -25, 8, 25, -8, 25, -8, -25)),
    "cap": two(("l", 0, -40, 0, -5), ("l", 0, 40, 0, 5), ("w", -13, -5, 13, -5), ("w", -13, 5, 13, 5)),
    "ind": two(("l", 0, -40, 0, -28), ("l", 0, 40, 0, 28), ("a", 0, -21, 7, 270, 180), ("a", 0, -7, 7, 270, 180), ("a", 0, 7, 7, 270, 180), ("a", 0, 21, 7, 270, 180)),
    "diode": two(("l", 0, -40, 0, -11), ("l", 0, 40, 0, 11), ("f", -11, -11, 11, -11, 0, 11), ("w", -11, 11, 11, 11)),
    "zener": two(("l", 0, -40, 0, -11), ("l", 0, 40, 0, 11), ("f", -11, -11, 11, -11, 0, 11), ("w", -15, 16, -11, 11, 11, 11, 15, 6)),
    "led": two(("l", 0, -40, 0, -11), ("l", 0, 40, 0, 11), ("f", -11, -11, 11, -11, 0, 11), ("w", -11, 11, 11, 11), ("l", 13, 2, 22, -7), ("f", 24, -9, 18, -7, 22, -3), ("l", 13, 11, 22, 2), ("f", 24, 0, 18, 2, 22, 6)),
    "vdc": two(("l", 0, -40, 0, -20), ("l", 0, 40, 0, 20), ("c", 0, 0, 20), ("l", -5, -10, 5, -10), ("l", 0, -15, 0, -5), ("l", -5, 11, 5, 11), half=22),
    "vac": two(("l", 0, -40, 0, -20), ("l", 0, 40, 0, 20), ("c", 0, 0, 20), ("a", -5, 0, 5, 0, 180), ("a", 5, 0, 5, 180, 180), ("l", 25, -30, 25, -22), ("l", 21, -26, 29, -26), half=22),
    "vpulse": two(("l", 0, -40, 0, -20), ("l", 0, 40, 0, 20), ("c", 0, 0, 20), ("l", -11, 6, -5, 6, -5, -6, 5, -6, 5, 6, 11, 6), ("l", 25, -30, 25, -22), ("l", 21, -26, 29, -26), half=22),
    "isrc": two(("l", 0, -40, 0, -20), ("l", 0, 40, 0, 20), ("c", 0, 0, 20), ("l", 0, -12, 0, 6), ("f", 0, 13, -5, 4, 5, 4), half=22),
    "bsrc": two(("l", 0, -40, 0, -20), ("l", 0, 40, 0, 20), ("l", 0, -20, 20, 0, 0, 20, -20, 0, 0, -20), ("l", -4, -8, 4, -8), ("l", 0, -12, 0, -4), ("l", -4, 9, 4, 9), half=22),
    "npn": {"pins": [(20, -40), (-40, 0), (20, 40)], "box": (-40, -40, 32, 40), "draw": [("l", -40, 0, -4, 0), ("w", -4, -17, -4, 17), ("l", -4, -7, 20, -22, 20, -40), ("l", -4, 7, 20, 22, 20, 40), ("f", 17, 20, 6, 19, 11, 11), ("c", 4, 0, 27)]},
    "pnp": {"pins": [(20, 40), (-40, 0), (20, -40)], "box": (-40, -40, 32, 40), "draw": [("l", -40, 0, -4, 0), ("w", -4, -17, -4, 17), ("l", -4, -7, 20, -22, 20, -40), ("l", -4, 7, 20, 22, 20, 40), ("f", 0, -10, 11, -11, 6, -19), ("c", 4, 0, 27)]},
    "nmos": {"pins": [(20, -40), (-40, 0), (20, 40)], "box": (-40, -40, 25, 40), "draw": [("l", -40, 0, -10, 0), ("w", -10, -15, -10, 15), ("w", -4, -19, -4, -9), ("w", -4, -5, -4, 5), ("w", -4, 9, -4, 19), ("l", -4, -14, 20, -14, 20, -40), ("l", -4, 14, 20, 14, 20, 40), ("l", -4, 0, 20, 0, 20, 14), ("f", -3, 0, 7, -5, 7, 5)]},
    "pmos": {"pins": [(20, 40), (-40, 0), (20, -40)], "box": (-40, -40, 25, 40), "draw": [("l", -40, 0, -10, 0), ("w", -10, -15, -10, 15), ("w", -4, -19, -4, -9), ("w", -4, -5, -4, 5), ("w", -4, 9, -4, 19), ("l", -4, -14, 20, -14, 20, -40), ("l", -4, 14, 20, 14, 20, 40), ("l", -4, 0, 20, 0, 20, -14), ("f", 8, 0, -2, -5, -2, 5)]},
    # A bulk that is not joined to the source has a pin of its own.
    "nmos4": {"pins": [(20, -40), (-40, 0), (20, 40), (40, 0)], "box": (-40, -40, 40, 40), "draw": [("l", -40, 0, -10, 0), ("w", -10, -15, -10, 15), ("w", -4, -19, -4, -9), ("w", -4, -5, -4, 5), ("w", -4, 9, -4, 19), ("l", -4, -14, 20, -14, 20, -40), ("l", -4, 14, 20, 14, 20, 40), ("l", -4, 0, 40, 0), ("f", -3, 0, 7, -5, 7, 5)]},
    "pmos4": {"pins": [(20, 40), (-40, 0), (20, -40), (40, 0)], "box": (-40, -40, 40, 40), "draw": [("l", -40, 0, -10, 0), ("w", -10, -15, -10, 15), ("w", -4, -19, -4, -9), ("w", -4, -5, -4, 5), ("w", -4, 9, -4, 19), ("l", -4, -14, 20, -14, 20, -40), ("l", -4, 14, 20, 14, 20, 40), ("l", -4, 0, 40, 0), ("f", 8, 0, -2, -5, -2, 5)]},
    "njf": {"pins": [(20, -40), (-40, 0), (20, 40)], "box": (-40, -40, 25, 40), "draw": [("l", -40, 0, -4, 0), ("w", -4, -17, -4, 17), ("l", -4, -10, 20, -10, 20, -40), ("l", -4, 10, 20, 10, 20, 40), ("f", -5, 0, -15, -5, -15, 5)]},
    "pjf": {"pins": [(20, 40), (-40, 0), (20, -40)], "box": (-40, -40, 25, 40), "draw": [("l", -40, 0, -4, 0), ("w", -4, -17, -4, 17), ("l", -4, -10, 20, -10, 20, -40), ("l", -4, 10, 20, 10, 20, 40), ("f", -16, 0, -6, -5, -6, 5)]},
}
ROLE = [("plus", r"(?:v?in|v)?_?(?:p|\+|plus|pos|ninv|noninv|nin|inp)|\+in"), ("minus", r"(?:v?in|v)?_?(?:n|m|-|minus|neg|inv|inn|inm)|-in"), ("top", r"vcc|vdd|v\+|vpos|vs\+?|avdd|vp|vsp|vccp?"),
        ("bottom", r"vee|vss|v-|vneg|gnd|vs-|avss|vsn"), ("out", r"v?o(?:ut)?(?:put)?")]


def opamp(ports: list):
    """The place of each port when the block is an operational amplifier or comparator, else None."""
    roles = []
    for p in ports:
        r = next((name for name, pattern in ROLE if re.fullmatch(pattern, p, re.I)), None)
        if r is None or r in roles:
            return None
        roles.append(r)
    if not {"plus", "minus", "out"} <= set(roles):
        return None
    return roles


def triangle(roles: list) -> dict:
    at = {"plus": (-60, 20), "minus": (-60, -20), "out": (60, 0), "top": (0, -40), "bottom": (0, 40)}
    draw = [("l", -40, -40, 40, 0, -40, 40, -40, -40), ("l", -60, -20, -40, -20), ("l", -60, 20, -40, 20), ("l", 40, 0, 60, 0), ("l", -34, -20, -26, -20), ("l", -34, 20, -26, 20), ("l", -30, 16, -30, 24)]
    draw += [("l", 0, -40, 0, -20)] if "top" in roles else []
    draw += [("l", 0, 40, 0, 20)] if "bottom" in roles else []
    return {"pins": [at[r] for r in roles], "draw": draw, "box": (-60, -40, 60, 40)}


def block(names: list) -> dict:
    """A box: inputs on the left, outputs on the right, supply above and ground below."""
    side = {"left": [], "right": [], "top": [], "bottom": []}
    for k, n in enumerate(names):
        n = n.lower()
        if re.fullmatch(r"gnd|vss|vee|ground|0|agnd|pgnd|com", n):
            side["bottom"].append(k)
        elif re.fullmatch(r"vcc|vdd|vbat|avdd|v\+", n):
            side["top"].append(k)
        elif re.match(r"v?o(?:ut)?|sw|lx|q", n) and not re.match(r"osc|on", n):
            side["right"].append(k)
        else:
            side["left"].append(k)
    while len(side["left"]) > len(side["right"]) + 2:
        side["right"].append(side["left"].pop())
    w = max(60, 20 * math.ceil((9 * (max([len(names[k]) for k in side["left"]] or [0]) + max([len(names[k]) for k in side["right"]] or [0])) + 30) / 40), 20 * max(len(side["top"]), len(side["bottom"])))
    h = 20 * max(2, len(side["left"]), len(side["right"]))
    pins, draw = [None] * len(names), [("l", -w, -h, w, -h, w, h, -w, h, -w, -h)]
    for s, sign in (("left", -1), ("right", 1)):
        for n, k in enumerate(side[s]):
            y = -20 * (len(side[s]) - 1) + 40 * n
            pins[k] = (sign * (w + 20), y)
            draw += [("l", sign * w, y, sign * (w + 20), y), ("t", sign * (w - 6), y, names[k], "l" if sign < 0 else "r")]
    for s, sign in (("top", -1), ("bottom", 1)):
        for n, k in enumerate(side[s]):
            x = -20 * (len(side[s]) - 1) + 40 * n
            pins[k] = (x, sign * (h + 20))
            draw += [("l", x, sign * h, x, sign * (h + 20)), ("t", x, sign * (h - 9), names[k], "m")]
    return {"pins": pins, "draw": draw, "box": (-w - 20, -h - (20 if side["top"] else 0), w + 20, h + (20 if side["bottom"] else 0))}


def symbol(p: dict, circuit: dict) -> tuple:
    """(name, symbol, the nodes at its pins)."""
    k, value, nodes = p["kind"], p["value"], p["nodes"]
    first = value.split()[0].lower() if value else ""
    model = circuit["models"].get(first, "")
    if k in "RCL":
        return {"R": "res", "C": "cap", "L": "ind"}[k], None, nodes
    if k == "D":
        what = "led" if re.search(r"led", p["ref"] + first, re.I) else "zener" if re.search(r"zen|tvs|\bdz", p["ref"] + first, re.I) or any(re.match(r"\.model\s+%s\s.*\bbv\s*=\s*(\d+(\.\d+)?)\b" % re.escape(first), x, re.I) and float(re.search(r"\bbv\s*=\s*(\d+(?:\.\d+)?)", x, re.I).group(1)) < 28 for x in circuit["other"]) else "diode"
        return what, None, nodes
    if k == "V":
        return ("vac" if re.search(r"\bsin", value, re.I) or re.fullmatch(r"(?:dc\s+\S+\s+)?ac\s+.*", value, re.I) else "vpulse" if re.search(r"pulse|pwl|exp\b", value, re.I) else "vdc"), None, nodes
    if k in "IF":
        return "isrc", None, nodes
    if k in "BHW":
        return "bsrc", None, nodes
    if k == "Q" and len(nodes) == 3:
        return ("pnp" if model == "pnp" else "npn"), None, nodes
    if k in "JZ":
        return ("pjf" if model in ("pjf", "pmf") else "njf"), None, nodes
    if k == "M":
        kind = "pmos" if model in ("pmos", "vdmosp") or re.search(r"\.model\s+%s\s+vdmos\s*\(?.*\bpchan\b" % re.escape(first), "\n".join(circuit["other"]), re.I) else "nmos"
        return (kind, None, nodes) if nodes[3] == nodes[2] else (kind + "4", None, nodes)
    if k == "X":
        ports = circuit["subs"].get(first)
        names = [re.sub(r"[^\w+-]", "", n) for n in ports] if ports and len(ports) == len(nodes) else ["%d" % (n + 1) for n in range(len(nodes))]
        roles = opamp(names)
        return "x_" + re.sub(r"\W", "_", first), triangle(roles) if roles else block(names), nodes
    names = {"E": ["out+", "out-", "in+", "in-"], "G": ["out+", "out-", "in+", "in-"], "S": ["out1", "out2", "on+", "on-"], "T": ["1+", "1-", "out+", "out-"], "Q": ["C", "B", "E", "S"], "U": ["1", "2", "3"], "O": ["1+", "1-", "out+", "out-"]}[k]
    return "box_" + k.lower(), block(names), nodes


def turned(x: float, y: float, rot: int, flip: int) -> tuple:
    """xschem's rule: first mirrored, then turned."""
    x = -x if flip else x
    return ((x, y), (-y, x), (-x, -y), (y, -x))[rot]


# ------------------------------------------------------------------------------------------------------------------------ places

UP, DOWN = -1, 1


class Plan:
    """The parts of one circuit, their places, and how good a drawing that makes."""

    def __init__(self, circuit: dict):
        self.circuit, self.parts = circuit, []
        for p in circuit["parts"]:
            name, own, nodes = symbol(p, circuit)
            s = own or SYMBOLS[name]
            self.parts.append({**p, "symbol": name, "shape": s, "at": nodes[:len(s["pins"])], "tied": len(nodes) > len(s["pins"])})
        self.flags = self.supplies()
        self.nets = {}
        for k, p in enumerate(self.parts):
            for n, net in enumerate(p["at"]):
                if net not in GROUND and net not in self.flags:
                    self.nets.setdefault(net, []).append((k, n))
        self.rank = self.flow()
        self.ways = [self.allowed(p) for p in self.parts]

    def supplies(self) -> dict:
        """Nets shown as a flag at every pin, not as a wire: a supply with many users. {net: is it above ground}"""
        count = {}
        for p in self.parts:
            for n in p["at"]:
                count[n] = count.get(n, 0) + 1
        out = {}
        for p in self.parts:
            if p["kind"] == "V" and p["at"][1] in GROUND and p["at"][0] not in GROUND and re.fullmatch(r"(?:dc\s*=?\s*)?[-+]?[\d.]+\w*(?:\s+ac\s+0)?", p["value"], re.I) and \
                    (count[p["at"][0]] >= 5 or (count[p["at"][0]] >= 2 and re.fullmatch(r"v?(?:a|d|p)?(?:cc|dd|ee|ss|bat|sup|supply|bus|pos|neg|plus|minus)[pn+-]?|\+?v?\d+v\d*|v[+-]", p["at"][0]))):
                out[p["at"][0]] = not p["value"].lower().replace("dc", "").strip(" =").startswith("-")
        for n, c in count.items():
            if n not in GROUND and n not in out and c > 9:
                out[n] = True
        return out

    def flow(self) -> dict:
        """How far each net is from the source of the signal: that far to the right it belongs."""
        far, todo = {}, []
        for p in sorted(self.parts, key=lambda p: (p["kind"] not in "VI", p["symbol"] == "vdc")):
            if p["kind"] in "VI" and any(n in GROUND for n in p["at"]):
                for n in p["at"]:
                    if n in self.nets and n not in far:
                        far[n] = 0
                        todo.append((0, n))
        if not todo and self.nets:
            n = next(iter(self.nets))
            far[n], todo = 0, [(0, n)]
        heapq.heapify(todo)
        while True:
            while todo:
                d, n = heapq.heappop(todo)
                if d > far[n]:
                    continue
                for k, pin in self.nets[n]:
                    p = self.parts[k]
                    for j, other in enumerate(p["at"]):
                        if other == n or other not in self.nets:
                            continue
                        # Not backwards into a gate, a base or an input.
                        step = 3 if (p["kind"] in "MQJ" and j == 1) or (p["kind"] == "X" and p["shape"]["pins"][j][0] < 0) else 1
                        if d + step < far.get(other, 99):
                            far[other] = d + step
                            heapq.heappush(todo, (d + step, other))
            left = [n for n in self.nets if n not in far]
            if not left:
                return far
            far[left[0]] = 0
            todo = [(0, left[0])]

    def allowed(self, p: dict) -> list:
        """The ways a part may lie, each with a penalty: ground and the lower supply below, the current from top to bottom."""
        low = lambda n: n in GROUND or self.flags.get(n) is False
        high = lambda n: self.flags.get(n) is True
        ways = []
        if len(p["shape"]["pins"]) == 2:
            a, b = p["at"]
            hung = any(low(n) or high(n) for n in (a, b)) or p["kind"] in "VI"
            for rot in range(4):
                (_, y0), (_, y1) = (turned(x, y, rot, 0) for x, y in p["shape"]["pins"])
                if y0 == y1:
                    left = turned(*p["shape"]["pins"][0], rot, 0)[0] < 0
                    back = self.rank.get(a, 0) > self.rank.get(b, 0)
                    ways.append((rot, 0, (900 if hung else 0) + (0 if left != back else 170)))
                else:
                    top, bottom = (a, b) if y0 < y1 else (b, a)
                    if p["kind"] in "VI" and a in self.flags:        # a supply always stands upright, also a negative one
                        ways.append((rot, 0, 0 if y0 < y1 else 900))
                        continue
                    ways.append((rot, 0, (0 if hung else 70) + (900 if low(top) or high(bottom) else 0) + (300 if p["kind"] in "V" and y0 > y1 and not low(a) else 0)))
        else:
            for flip in (0, 1):
                ways.append((0, flip, 0 if not flip else 150))
            if p["symbol"].startswith("x_") and len(p["shape"]["pins"]) == 3 or p["symbol"].startswith("x_") and opamp(self.circuit["subs"].get(p["value"].split()[0].lower(), [])):
                ways += [(2, 1, 25)]  # an amplifier with its plus input above
        out = []
        for rot, flip, bad in ways:
            pins = [turned(x, y, rot, flip) for x, y in p["shape"]["pins"]]
            x0, y0, x1, y1 = p["shape"]["box"]
            corners = [turned(x, y, rot, flip) for x, y in ((x0, y0), (x1, y1))]
            box = [min(c[0] for c in corners), min(c[1] for c in corners), max(c[0] for c in corners), max(c[1] for c in corners)]
            lying = len(pins) == 2 and pins[0][1] == pins[1][1]
            body = list(box)
            text = 7.2 * max(len(p["ref"]), len(told(p)))
            if len(pins) == 2 and lying:
                box = [min(box[0], -text / 2), box[1] - 30, max(box[2], text / 2), box[3]]
            elif len(pins) == 2 or p["kind"] in "MQJZ":
                box[2] += 10 + text
            else:
                box[1] -= 32
            for (x, y), n in zip(pins, p["at"]):
                if low(n) or high(n):
                    way = self.points(n, y)
                    box[1], box[3] = (box[1], max(box[3], y + 36)) if way > 0 else (min(box[1], y - 36), box[3])
            out.append({"rot": rot, "flip": flip, "bad": bad, "pins": pins, "box": box, "body": body, "lying": lying})
        best = min(w["bad"] for w in out)
        return [w for w in out if w["bad"] < best + 600]

    def points(self, net: str, y: float) -> int:
        """1: the flag at this pin hangs down, -1: it stands up. `y` is the height of the pin on its part."""
        return 1 if net in GROUND or y > 0 else -1 if y < 0 else 1 if self.flags.get(net) is False else -1

    # What a place costs.
    def of_net(self, net: str) -> float:
        pts = {(self.x[k] + self.ways[k][self.way[k]]["pins"][n][0], self.y[k] + self.ways[k][self.way[k]]["pins"][n][1]) for k, n in self.nets[net]}
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        wide, high_ = max(xs) - min(xs), max(ys) - min(ys)
        # Straight wires read best: pins of one net on one line.
        line = min(sum(abs(y - m) for y in ys) for m in set(ys)) if ys else 0
        off = min(len({y for y in ys if y != m}) for m in set(ys))
        return wide + 1.3 * high_ + 0.5 * line + 45 * off

    def of_part(self, k: int) -> float:
        w = self.ways[k][self.way[k]]
        near = [self.rank[n] for n in self.parts[k]["at"] if n in self.rank]
        want = 170 * (sum(near) / len(near)) if near else -170
        cost = w["bad"] + 0.25 * abs(self.x[k] - want) + 0.12 * abs(self.y[k])
        ax0, ay0, ax1, ay1 = (w["box"][0] + self.x[k], w["box"][1] + self.y[k], w["box"][2] + self.x[k], w["box"][3] + self.y[k])
        for j in range(len(self.parts)):
            if j != k:
                b = self.ways[j][self.way[j]]["box"]
                dx = min(ax1, b[2] + self.x[j]) - max(ax0, b[0] + self.x[j]) + 24
                dy = min(ay1, b[3] + self.y[j]) - max(ay0, b[1] + self.y[j]) + 24
                if dx > 0 and dy > 0:
                    cost += 250 + 4 * min(dx, dy)
        return cost

    def settle(self, seed: int, steps: int, until: float) -> float:
        dice, count = random.Random(seed), len(self.parts)
        self.way = [min(range(len(w)), key=lambda i: w[i]["bad"]) for w in self.ways]
        self.x, self.y, used = [0] * count, [0] * count, {}
        for k, p in enumerate(self.parts):
            near = [self.rank[n] for n in p["at"] if n in self.rank]
            column = round(sum(near) / len(near)) if near else -1
            self.x[k] = G * round((170 * (sum(near) / len(near) if near else -1)) / G)
            self.y[k] = 120 * used.get(column, 0)
            used[column] = used.get(column, 0) + 1
        mine = [sorted({n for n in p["at"] if n in self.nets}) for p in self.parts]

        def around(ks) -> float:
            return sum(self.of_part(k) for k in ks) + sum(self.of_net(n) for n in {n for k in ks for n in mine[k]})
        best, kept = None, None
        for step in range(steps):
            if step % 200 == 0 and time.time() > until:
                break
            heat = 260 * (1 - step / steps) ** 2 + 0.5
            k = dice.randrange(count)
            ks = [k]
            if count > 1 and dice.random() < 0.12:
                ks.append(dice.choice([j for j in range(count) if j != k]))
            old = [(j, self.x[j], self.y[j], self.way[j]) for j in ks]
            before = around(ks)
            if len(ks) == 2:
                a, b = ks
                self.x[a], self.x[b], self.y[a], self.y[b] = self.x[b], self.x[a], self.y[b], self.y[a]
            else:
                move = dice.random()
                if move < 0.15 and len(self.ways[k]) > 1:
                    self.way[k] = dice.randrange(len(self.ways[k]))
                elif move < 0.45 and mine[k]:
                    # Onto the line of a neighbour's pin.
                    net = dice.choice(mine[k])
                    j, n = dice.choice(self.nets[net])
                    pin = next(i for i, v in enumerate(self.parts[k]["at"]) if v == net)
                    if j != k:
                        a, b = self.ways[j][self.way[j]]["pins"][n], self.ways[k][self.way[k]]["pins"][pin]
                        if dice.random() < 0.7:
                            self.y[k] = self.y[j] + a[1] - b[1]
                        else:
                            self.x[k] = self.x[j] + a[0] - b[0]
                else:
                    far = max(1, int(8 * heat / 260) + 1)
                    self.x[k] += G * dice.randint(-far, far)
                    self.y[k] += G * dice.randint(-far, far)
            change = around(ks) - before
            if change > 0 and dice.random() >= math.exp(-change / heat):
                for j, x, y, w in old:
                    self.x[j], self.y[j], self.way[j] = x, y, w
            if step > steps * 0.7 and step % 50 == 0:
                now = self.total()
                if best is None or now < best:
                    best, kept = now, (list(self.x), list(self.y), list(self.way))
        now = self.total()
        if best is not None and best < now:
            self.x, self.y, self.way = kept
        return min(now, best if best is not None else now)

    def gather(self):
        """Parts with no wire between them, such as a supply and its flag, stand next to each other, the largest group first."""
        up = list(range(len(self.parts)))

        def top(k):
            while up[k] != k:
                k = up[k]
            return k
        for pins in self.nets.values():
            for k, _ in pins:
                up[top(k)] = top(pins[0][0])
        groups = {}
        for k in range(len(self.parts)):
            groups.setdefault(top(k), []).append(k)

        def frame(ks):
            b = [(self.ways[k][self.way[k]]["box"], self.x[k], self.y[k]) for k in ks]
            return min(q[0] + x for q, x, _ in b), min(q[1] + y for q, _, y in b), max(q[2] + x for q, x, _ in b), max(q[3] + y for q, _, y in b)
        order = sorted(groups.values(), key=lambda ks: (-len(ks), ks))
        x0, y0, x1, y1 = frame(order[0])
        right, low, column = x1 + 60, y0, 0
        for ks in order[1:]:
            a0, b0, a1, b1 = frame(ks)
            if low > y0 and low + b1 - b0 > max(y1, y0 + 260):    # the column is full
                right, low, column = right + column + 50, y0, 0
            dx, dy = G * math.ceil((right - a0) / G), G * math.ceil((low - b0) / G)
            for k in ks:
                self.x[k] += dx
                self.y[k] += dy
            low, column = b1 + dy + 40, max(column, a1 + dx - right)

    def total(self) -> float:
        return sum(self.of_part(k) for k in range(len(self.parts))) + sum(map(self.of_net, self.nets))


# ------------------------------------------------------------------------------------------------------------------------- wires

def route(plan: Plan) -> dict:
    """Wires on the grid, one net after another. A wire may cross another one at a right angle, never touch it. A net that finds no way gets
    its name at each pin instead, which joins it just as well."""
    parts, taken, solid = plan.parts, {}, {}
    pins = {}
    for k, p in enumerate(parts):
        w = plan.ways[k][plan.way[k]]
        for (x, y), net in zip(w["pins"], p["at"]):
            pins[(plan.x[k] + x, plan.y[k] + y)] = net
        x0, y0, x1, y1 = (v + (plan.x[k] if i % 2 == 0 else plan.y[k]) for i, v in enumerate(w["body"]))
        # The edge with the pins stays free, so that a wire can turn there.
        for gx in range(math.ceil((x0 + 1) / G) * G, math.floor((x1 - 1) / G) * G + 1, G):
            for gy in range(math.ceil((y0 + 1) / G) * G, math.floor((y1 - 1) / G) * G + 1, G):
                solid[(gx, gy)] = 1000
        x0, y0, x1, y1 = (v + (plan.x[k] if i % 2 == 0 else plan.y[k]) for i, v in enumerate(w["box"]))
        for gx in range(math.ceil(x0 / G) * G, int(x1) + 1, G):
            for gy in range(math.ceil(y0 / G) * G, int(y1) + 1, G):
                solid.setdefault((gx, gy), 120)
    for (x, y), net in pins.items():              # the ground sign hangs below its pin
        if net in GROUND:
            solid.setdefault((x, y + G), 400)
    xs, ys = [p[0] for p in pins], [p[1] for p in pins]
    x0, x1, y0, y1 = min(xs) - 100, max(xs) + 100, min(ys) - 100, max(ys) + 100
    steps = ((G, 0), (0, G), (-G, 0), (0, -G))
    wires, named = {}, {}

    def reach(sources: set, goals: set, net: str):
        """The cheapest way from any point of the net so far to one of its other pins."""
        todo = [(0, p, -1) for p in sources]
        cost, back = {(p, -1): 0 for p in sources}, {}
        while todo:
            c, p, d = heapq.heappop(todo)
            if c > cost.get((p, d), 1e9):
                continue
            if p in goals:
                path, at = [p], (p, d)
                while at in back:
                    at = back[at]
                    path.append(at[0])
                return path
            for nd, (dx, dy) in enumerate(steps):
                q = (p[0] + dx, p[1] + dy)
                if not (x0 <= q[0] <= x1 and y0 <= q[1] <= y1) or (d >= 0 and nd == (d + 2) % 4):
                    continue
                if q in pins and pins[q] != net:
                    continue
                way = nd % 2
                there, here = taken.get(q, {}), taken.get(p, {})
                # On a foreign wire only straight across, and never with a corner there.
                if any(n != net and (w != 1 - way) for n, w in there.items()):
                    continue
                if d != nd and any(n != net for n in here):
                    continue
                if q in goals and any(n != net for n in there):
                    continue
                add = G + (55 if d >= 0 and nd != d else 0) + (70 if any(n != net for n in there) else 0) + (0 if q in goals else solid.get(q, 0))
                if solid.get(p) == 1000 and solid.get(q) == 1000:
                    add += 1000
                if c + add < cost.get((q, nd), 1e9):
                    cost[(q, nd)] = c + add
                    back[(q, nd)] = (p, d)
                    heapq.heappush(todo, (c + add, q, nd))
        return None

    bends = crossings = 0
    for net in sorted(plan.nets, key=lambda n: (plan.of_net(n), n)):
        mine = sorted({p for p, n in pins.items() if n == net})
        if len(mine) < 2:
            named[net] = mine
            continue
        tree, left, ways = {mine[0]}, set(mine[1:]), []
        while left:
            path = reach(tree, left, net)
            if path is None or sum(solid.get(p, 0) >= 1000 for p in path[1:-1]) > 0:
                ways = None
                break
            ways.append(path)
            tree |= set(path)
            left -= set(path)
        if ways is None:
            named[net] = mine
            continue
        edges = set()
        for path in ways:
            for a, b in zip(path, path[1:]):
                edges.add((min(a, b), max(a, b)))
        joints = {}
        for a, b in edges:
            way = 0 if a[1] == b[1] else 1
            for p in (a, b):
                joints.setdefault(p, []).append(way)
        for p, w in joints.items():
            if any(n != net for n in taken.get(p, {})):
                crossings += 1
            taken.setdefault(p, {})[net] = w[0] if len(w) == 2 and w[0] == w[1] else 2  # 2: an end, a corner or a branch, where nothing may cross
            bends += len(w) == 2 and w[0] != w[1]
        wires[net] = straight(edges, joints, set(mine))
    return {"wires": wires, "named": named, "bends": bends, "crossings": crossings, "pins": pins}


def straight(edges: set, joints: dict, pins: set) -> list:
    """Unit steps joined to straight wires, cut where another wire of the net or a pin meets them."""
    out, left = [], set(edges)
    stop = {p for p, w in joints.items() if len(w) != 2 or w[0] != w[1] or p in pins}
    while left:
        a, b = min(left)
        left.discard((a, b))
        dx, dy = b[0] - a[0], b[1] - a[1]
        while a not in stop and ((a[0] - dx, a[1] - dy), a) in left:
            left.discard(((a[0] - dx, a[1] - dy), a))
            a = (a[0] - dx, a[1] - dy)
        while b not in stop and (b, (b[0] + dx, b[1] + dy)) in left:
            left.discard((b, (b[0] + dx, b[1] + dy)))
            b = (b[0] + dx, b[1] + dy)
        out.append((*a, *b))
    return out


# -------------------------------------------------------------------------------------------------------------------- the drawing

def figure(v: str, unit: str) -> str:
    """4.7k -> 4.7 kΩ, 0.01 -> 10 mΩ, as an engineer writes it."""
    m = re.match(r"([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(meg|mil|[tgkmunpf])?", v, re.I)
    if not m:
        return v
    x = float(m.group(1)) * {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "mil": 25.4e-6, "m": 1e-3, "u": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15}.get((m.group(2) or "").lower(), 1)
    if not x:
        return "0 " + unit
    for size, name in ((1e9, "G"), (1e6, "M"), (1e3, "k"), (1, ""), (1e-3, "m"), (1e-6, "µ"), (1e-9, "n"), (1e-12, "p"), (1e-15, "f")):
        # Farads go from 1000 µF to 1 F, and 0.1 Ω stays 0.1 Ω.
        if abs(x) >= size * 0.99999 and not (name == "m" and unit == "F") or name == "" and unit in ("Ω", "V", "A") and abs(x) >= 0.0999:
            break
    return "%s %s%s" % (("%.4g" % (x / size)).replace("e+03", "000"), name, unit)


def told(p: dict) -> str:
    """The value as it is written next to the part."""
    v, unit = p["value"], {"R": "Ω", "C": "F", "L": "H", "V": "V", "I": "A"}.get(p["kind"])
    f = re.search(r"\b(pulse|sin|pwl|exp)\s*\(?\s*([^)]*)", v, re.I) if p["kind"] in "VI" else None
    if f:
        w, name = f.group(2).split(), f.group(1).lower()
        if name == "pulse" and len(w) > 1:
            return "pulse %s to %s" % (figure(w[0], unit), figure(w[1], unit))
        return "sine %s, %s" % (figure(w[1], unit), figure(w[2], "Hz")) if name == "sin" and len(w) > 2 else {"pwl": "steps", "sin": "sine", "exp": "curve"}.get(name, name)
    bare = re.sub(r"^dc\s*=?\s*", "", v, flags=re.I)
    if unit and re.match(r"[-+]?\.?\d", bare):
        return figure(bare, unit)
    if p["kind"] in "VI":
        return "signal" if v else ""
    if p["kind"] in "MQDJZX":
        return v.split()[0][:18] if v else ""
    return (v[:17] + "…") if len(v) > 18 else v


def quoted(v: str) -> str:
    """A value inside the attributes of an xschem object."""
    return '"%s"' % re.sub(r'([\\"{}])', lambda m: "\\\\" + m.group(1) if m.group(1) in '\\"' else "\\" + m.group(1), v)


def embedded(name: str, s: dict, kind: str) -> str:
    """One symbol, written into the drawing itself, so that the file needs no library. Its pins are in the order of the netlist."""
    n = len(s["pins"])
    names = ["P%d" % (k + 1) for k in range(n)]
    tied = kind == "M" and n == 3
    pins = " ".join("@@" + x for x in names) + (" @@P3" if tied else "")
    out = ["[", "v {xschem version=3.4.4 file_version=1.2}", "G {}", 'K {type=%s\nformat="@name %s @value"\ntemplate="name=%s1 value=1"}' % ("aro_part", pins, kind), "V {}", "S {}", "E {}"]
    for k, (x, y) in enumerate(s["pins"]):
        out.append("B 5 %g %g %g %g {name=%s dir=inout}" % (x - 2.5, y - 2.5, x + 2.5, y + 2.5, names[k]))
    for d in s["draw"]:
        if d[0] in "lw":
            out += ["L 4 %g %g %g %g {}" % (*d[k:k + 2], *d[k + 2:k + 4]) for k in range(1, len(d) - 3, 2)]
        elif d[0] == "f":
            p = [*d[1:], d[1], d[2]]
            out.append("P 4 %d %s {fill=true}" % (len(p) // 2, " ".join("%g" % v for v in p)))
        elif d[0] == "c":
            out.append("A 4 %g %g %g 0 360 {}" % d[1:])
        elif d[0] == "a":
            out.append("A 4 %g %g %g %g %g {}" % d[1:])
        elif d[0] == "t":
            out.append("T {%s} %g %g 0 %d 0.2 0.2 {}" % (d[3], d[1], d[2] - 5, d[4] == "r"))
    x, y = s["box"][2] - (0 if n == 3 else 0) + 5, -14
    out += ["T {@name} %g %g 0 0 0.2 0.2 {}" % (x, y), "T {@value} %g %g 0 0 0.2 0.2 {}" % (x, y + 14), "]"]
    return "\n".join(out)


LABEL = """[
v {xschem version=3.4.4 file_version=1.2}
G {}
K {type=label
format="*.alias @lab"
template="name=l1 lab=x"}
V {}
S {}
E {}
B 5 -2.5 -2.5 2.5 2.5 {name=p dir=in}
%s
]"""
LABELS = {"aro_ground.sym": "L 4 0 0 0 12 {}\nL 4 -12 12 12 12 {}\nL 4 -8 16 8 16 {}\nL 4 -4 20 4 20 {}", "aro_supply.sym": "L 4 0 0 0 -14 {}\nL 4 -10 -14 10 -14 {}\nT {@lab} -10 -30 0 0 0.2 0.2 {}", "aro_lower.sym": "L 4 0 0 0 14 {}\nL 4 -10 14 10 14 {}\nT {@lab} -10 18 0 0 0.2 0.2 {}", "aro_net.sym": "T {@lab} 3 -14 0 0 0.2 0.2 {}"}
LINES = """[
v {xschem version=3.4.4 file_version=1.2}
G {}
K {type=netlist_commands
format="@value"
template="name=s1 value=x"}
V {}
S {}
E {}
T {Models and settings} 0 0 0 0 0.3 0.3 {}
T {@value} 0 25 0 0 0.2 0.2 {}
]"""


def xschem(plan: Plan, found: dict, title: str) -> tuple:
    """(the .sch file, the places of the names of the nets)."""
    out = ["v {xschem version=3.4.4 file_version=1.2", "* Drawn by ARO from the netlist that was simulated.}", "G {}", "K {}", "V {}", "S {}", "E {}",
           "T {%s} %d %d 0 0 0.5 0.5 {}" % (re.sub(r"[{}\\]", "", title)[:80], min(plan.x) - 60, min(plan.y) - 160)]
    for net, lines in found["wires"].items():
        out += ["N %d %d %d %d {lab=%s}" % (*w, net) for w in lines]
    seen, count, labels = set(), 0, []

    def put(name: str, x: int, y: int, rot: int, flip: int, attributes: str, body):
        first = name not in seen
        seen.add(name)
        out.append("C {%s} %d %d %d %d {%s%s}" % (name, x, y, rot, flip, attributes, " embed=true" if first else ""))
        if first:
            out.append(body())
    for k, p in enumerate(plan.parts):
        w = plan.ways[k][plan.way[k]]
        put("aro_%s.sym" % p["symbol"], plan.x[k], plan.y[k], w["rot"], w["flip"], "name=%s value=%s" % (p["ref"], quoted(p["value"])), lambda p=p: embedded(p["symbol"], p["shape"], p["kind"]))
    flags = {}
    for k, p in enumerate(plan.parts):
        for (x, y), net in zip(plan.ways[k][plan.way[k]]["pins"], p["at"]):
            if net in GROUND or net in plan.flags:
                flags[(plan.x[k] + x, plan.y[k] + y)] = ("ground" if net in GROUND else "supply" if plan.points(net, y) < 0 else "lower", net)
    flags = [(x, y, *v) for (x, y), v in flags.items()]
    places = {net: name_place(lines, found) for net, lines in found["wires"].items()}
    for net, (x, y) in places.items():
        flags.append((x, y, "net", net))
    for net, pts in found["named"].items():
        flags += [(x, y, "net", net) for x, y in pts]
    for x, y, kind, net in flags:
        count += 1
        name = "aro_%s.sym" % kind
        put(name, x, y, 0, 0, "name=l%d lab=%s" % (count, net), lambda name=name: LABEL % LABELS[name])
        labels.append((x, y, kind, net))
    if plan.circuit["other"]:
        put("aro_lines.sym", min(plan.x) - 60, max(plan.y) + 160, 0, 0, "name=models value=%s" % quoted("\n".join(plan.circuit["other"])), lambda: LINES)
    return "\n".join(out) + "\n", labels


def name_place(lines: list, found: dict) -> tuple:
    """The longest level wire of a net has room for its name, a little away from its left end when that is a pin."""
    level = [w for w in lines if w[1] == w[3]] or lines
    w = max(level, key=lambda w: (abs(w[2] - w[0]) + abs(w[3] - w[1]), -w[0]))
    if w[1] == w[3] and w[2] - w[0] >= 2 * G:
        return (w[0] + G if w[2] - w[0] > 2 * G or True else w[0], w[1])
    return (w[0], w[1])


# --------------------------------------------------------------------------------------------------------------------- read back

def read_back(sch: str) -> list:
    """The parts and connections the drawing really shows, from its text alone: [(name, [net of each pin], value)]. A wire joins what its ends
    touch; two wires that only cross are not joined."""
    objects, i = [], 0
    text = sch
    while i < len(text):                       # objects: a letter, then fields; {...} may hold anything, with \{ \} escaped
        if text[i].isspace():
            i += 1
            continue
        start, depth = i, 0
        while i < len(text):
            c = text[i]
            if c == "\\":
                i += 2
                continue
            depth += (c == "{") - (c == "}")
            i += 1
            if c == "\n" and depth == 0:
                break
        objects.append(text[start:i].strip())
    symbols, inside, wires, placed, last = {}, None, [], [], None
    for o in objects:
        if o == "[":
            inside = symbols.setdefault(last, [])
        elif o == "]":
            inside = None
        elif inside is not None:
            m = re.match(r"B 5 (\S+) (\S+) (\S+) (\S+) \{name=(\S+)", o)
            if m:
                a, b, c, d = map(float, m.groups()[:4])
                inside.append(((a + c) / 2, (b + d) / 2))
            if o.startswith("K ") and "type=" in o:
                symbols[(last, "type")] = re.search(r"type=(\w+)", o).group(1)
                symbols[(last, "tied")] = "@@P3 @@P3" in o
        elif o.startswith("N "):
            wires.append(tuple(map(float, o.split()[1:5])))
        elif o.startswith("C "):
            m = re.match(r"C \{([^}]*)\} (\S+) (\S+) (\d) (\d) \{(.*)\}$", o, re.S)
            last = m.group(1)
            placed.append((last, float(m.group(2)), float(m.group(3)), int(m.group(4)), int(m.group(5)), m.group(6)))
    up = {}

    def top(p):
        up.setdefault(p, p)
        while up[p] != p:
            up[p] = up[up[p]]
            p = up[p]
        return p
    ends = {(x, y) for w in wires for x, y in (w[:2], w[2:])}
    pins = []
    for name, x, y, rot, flip, attributes in placed:
        pins.append([(x + dx, y + dy) for dx, dy in (turned(px, py, rot, flip) for px, py in symbols.get(name, []))])
    points = ends | {p for ps in pins for p in ps}
    for x0, y0, x1, y1 in wires:
        for p in points:
            if min(x0, x1) <= p[0] <= max(x0, x1) and min(y0, y1) <= p[1] <= max(y0, y1):
                up[top(p)] = top((x0, y0))
    names, parts = {}, []
    for (name, *_, attributes), at in zip(placed, pins):
        if symbols.get((name, "type")) == "label":
            lab = re.search(r"\blab=(\S+)", attributes).group(1)
            old = names.setdefault(top(at[0]), lab)
            if old != lab:
                raise ValueError("the nets %s and %s touch in the drawing" % (old, lab))
    for (name, *_, attributes), at in zip(placed, pins):
        if symbols.get((name, "type")) == "aro_part":
            m = re.match(r'name=(\S+) value="(.*)"(?: embed=true)?$', attributes, re.S)
            nets = [names.get(top(p), "?") for p in at]
            value = re.sub(r"\\([{}])", r"\1", re.sub(r'\\\\([\\"])', r"\1", m.group(2)))
            parts.append((m.group(1), nets + ([nets[2]] if symbols[(name, "tied")] else []), value))
    return parts


def differences(circuit: dict, shown: list) -> list:
    """Where the drawing and the netlist are not the same circuit."""
    want = {p["ref"].lower(): (["0" if n in GROUND else n for n in p["nodes"]], p["value"]) for p in circuit["parts"]}
    have = {ref.lower(): (["0" if n in GROUND else n for n in nets], value) for ref, nets, value in shown}
    out = ["%s is not in the drawing" % r for r in want if r not in have] + ["%s is only in the drawing" % r for r in have if r not in want]
    return out + ["%s is at %s, not at %s" % (r, " ".join(have[r][0]), " ".join(want[r][0])) for r in want if r in have and have[r][0] != want[r][0]] + \
        ["the value of %s differs" % r for r in want if r in have and have[r][1] != want[r][1]]


def worth(plan: Plan, found: dict) -> float:
    """How a finished drawing reads: fewer corners, crossings and names in the place of wires are better."""
    return plan.total() + 60 * found["bends"] + 90 * found["crossings"] + 260 * sum(len(p) > 1 for p in found["named"].values())


def straighten(plan: Plan, seed: int, until: float) -> dict:
    """Small moves with the real wires in view take out the last kinks."""
    dice, found = random.Random(seed + 99), route(plan)
    now, idle = worth(plan, found), 0
    while idle < 60 + 12 * len(plan.parts) and time.time() < until and found["bends"]:
        idle += 1
        k = dice.randrange(len(plan.parts))
        ks = {k}
        # Often the parts that hang on it have to move along: those in its column or its row.
        for net in plan.parts[k]["at"]:
            if dice.random() < 0.5:
                ks |= {j for j, _ in plan.nets.get(net, []) if dice.random() < 0.7}
        way = dice.choice([(G, 0), (-G, 0), (0, G), (0, -G), (2 * G, 0), (-2 * G, 0), (0, 2 * G), (0, -2 * G)])
        for j in ks:
            plan.x[j] += way[0]
            plan.y[j] += way[1]
        if plan.total() < now:                    # not worth routing when the places alone are worse already
            other = route(plan)
            value = worth(plan, other)
            if value < now:
                now, found, idle = value, other, 0
                continue
        for j in ks:
            plan.x[j] -= way[0]
            plan.y[j] -= way[1]
    return found


def attempt(job: tuple):
    """A first drawing from one seed."""
    circuit, seed, until = job
    if seed and time.time() > until:
        return None
    plan = Plan(circuit)
    plan.settle(seed, 4000 + 1800 * len(circuit["parts"]), until)
    plan.gather()
    return worth(plan, route(plan)), seed, plan


def finish(job: tuple) -> dict:
    """The same drawing with its kinks taken out, written as a file and read back."""
    circuit, title, seed, plan, until = job
    found = straighten(plan, seed, until)
    sch, labels = xschem(plan, found, title)
    try:
        wrong = differences(circuit, read_back(sch))
    except ValueError as e:
        wrong = [str(e)]
    return {"score": worth(plan, found), "wrong": wrong, "sch": sch, "plan": plan, "found": found, "labels": labels,
            "parts": len(circuit["parts"]), "nets": len({n for p in circuit["parts"] for n in p["nodes"]})}


def make(netlist: str, title: str, seconds: float = 12) -> dict:
    """The best of several drawings: {sch, plan, wires, labels, parts, nets}. Raises when there is none that is right."""
    circuit = read(netlist)
    if not circuit["parts"]:
        raise ValueError("there is nothing to draw")
    if len(circuit["parts"]) > MOST:
        raise ValueError("%d parts are too many for one sheet" % len(circuit["parts"]))
    began, cores = time.time(), min(4, os.cpu_count() or 1)
    # Several drawings at once: each starts from other dice. The best ones are then straightened, and the one that reads best is kept.
    with ProcessPoolExecutor(cores) as pool:
        first = sorted((x for x in pool.map(attempt, [(circuit, seed, began + seconds * 0.6) for seed in range(16)]) if x), key=lambda x: x[:2])
        made = list(pool.map(finish, [(circuit, title, seed, plan, began + seconds) for _, seed, plan in first[:max(2, cores)]]))
    good = [x for x in made if not x["wrong"]]
    best, wrong = min(good, key=lambda x: x["score"], default=None), [w for x in made for w in x["wrong"]]
    if not best:
        raise ValueError("the drawing was not the same circuit: " + "; ".join(wrong)[:300])
    return best


# ------------------------------------------------------------------------------------------------------------------- the picture

def size(made: dict) -> tuple:
    plan, xs, ys = made["plan"], [], []
    for k in range(len(plan.parts)):
        b = plan.ways[k][plan.way[k]]["box"]
        xs += [plan.x[k] + b[0], plan.x[k] + b[2]]
        ys += [plan.y[k] + b[1], plan.y[k] + b[3]]
    for lines in made["found"]["wires"].values():
        for w in lines:
            xs += [w[0], w[2]]
            ys += [w[1] - 12, w[3]]
    return min(xs), min(ys), max(xs), max(ys)


def paint(s, made: dict, x0: float, y0: float, k: float, volts: dict, colours: tuple, wire: str):
    """Onto a Sheet of eda_runner.py, with the upper left corner at (x0, y0). `volts`: what the simulation measured at each net."""
    ink, soft, _ = colours
    busy = []                                # what is drawn already, for the names of the nets: (x0, y0, x1, y1)

    def write(text, x, y, c, size_, kind="Sans-Regular", anchor="ls"):
        if text:
            wide = s.width(text, size_, kind)
            left = x - (wide / 2 if anchor[0] == "m" else wide if anchor[0] == "r" else 0)
            busy.append((left - 2, y - size_ * (0.5 if anchor[1] == "m" else 0.85), left + wide + 2, y + size_ * (0.5 if anchor[1] == "m" else 0.25)))
            s.text(text, x, y, c, size_, kind, anchor=anchor)
    plan, found = made["plan"], made["found"]
    ox, oy, _, _ = size(made)
    at = lambda x, y: (x0 + (x - ox) * k, y0 + (y - oy) * k)
    letter = max(9.5, 12.5 * min(1, k * 1.05))
    for lines in found["wires"].values():
        for w in lines:
            s.line([at(w[0], w[1]), at(w[2], w[3])], wire, 1.6)
            busy.append((*at(w[0], w[1]), *at(w[2], w[3])))
    ends = {}
    for net, lines in found["wires"].items():
        for w in lines:
            for p in (w[:2], w[2:]):
                ends[p] = ends.get(p, 0) + 1
    for p, net in found["pins"].items():
        if net in found["wires"] and p in ends:
            ends[p] += 1
    for p, n in ends.items():
        if n > 2:
            x, y = at(*p)
            s.d.ellipse(((x - 3.2) * 2, (y - 3.2) * 2, (x + 3.2) * 2, (y + 3.2) * 2), fill=wire)
    for n, p in enumerate(plan.parts):
        w = plan.ways[n][plan.way[n]]
        to = lambda x, y: at(plan.x[n] + turned(x, y, w["rot"], w["flip"])[0], plan.y[n] + turned(x, y, w["rot"], w["flip"])[1])
        corners = (at(plan.x[n] + w["body"][0], plan.y[n] + w["body"][1]), at(plan.x[n] + w["body"][2], plan.y[n] + w["body"][3]))
        busy.append((*corners[0], *corners[1]))
        for d in p["shape"]["draw"]:
            if d[0] in "lw":
                s.line([to(d[i], d[i + 1]) for i in range(1, len(d), 2)], ink, 1.6 if d[0] == "l" else 2.6)
            elif d[0] == "f":
                s.d.polygon([(x * 2, y * 2) for x, y in (to(d[i], d[i + 1]) for i in range(1, len(d), 2))], fill=ink)
            elif d[0] == "c":
                x, y = to(d[1], d[2])
                r = d[3] * k
                s.d.ellipse(((x - r) * 2, (y - r) * 2, (x + r) * 2, (y + r) * 2), outline=ink, width=3)
            elif d[0] == "a":
                s.line([to(d[1] + d[3] * math.cos(math.radians(d[4] + d[5] * i / 12)), d[2] - d[3] * math.sin(math.radians(d[4] + d[5] * i / 12))) for i in range(13)], ink, 1.6)
            elif d[0] == "t":
                x, y = to(d[1], d[2])
                side = {"l": "l", "r": "r", "m": "m"}[d[4]]
                s.text(d[3], x, y, soft, letter * 0.85, "SansMono-Regular", anchor=({"l": "r", "r": "l"}.get(side, side) if w["flip"] else side) + "m")
        x1, y1, x2, y2 = w["body"]
        value = told(p)
        if w["lying"]:
            x, y = at(plan.x[n], plan.y[n] + y1)
            write(p["ref"], x, y - 6 - (letter + 2 if value else 0), ink, letter, "Sans-Bold", "ms")
            write(value, x, y - 6, soft, letter, "Sans-Regular", "ms")
        elif len(p["shape"]["pins"]) == 2 or p["kind"] in "MQJZ":
            x, y = at(plan.x[n] + x2, plan.y[n] - (26 if p["symbol"].endswith("4") else 0))
            write(p["ref"], x + 7, y - 2, ink, letter, "Sans-Bold")
            write(value, x + 7, y + letter, soft, letter)
        else:
            top_pin = any(b[1] == y1 for b in w["pins"])
            x, y = at(plan.x[n] + (18 if top_pin else 0), plan.y[n] + y1)
            write(p["ref"], x, y - 5 - letter - 2, ink, letter, "Sans-Bold", "ls" if top_pin else "ms")
            write(value, x, y - 5, soft, letter, "Sans-Regular", "ls" if top_pin else "ms")
    for x, y, kind, net in made["labels"]:
        px, py = at(x, y)
        if kind == "ground":
            for a, b, c in ((0, 12, 0), (12, 12, 1), (8, 16, 1), (4, 20, 1)):
                s.line([(px, py), (px, py + 12 * k)] if not c else [(px - a * k, py + b * k), (px + a * k, py + b * k)], ink, 1.6)
        elif kind != "net":
            way = 1 if kind == "lower" else -1
            s.line([(px, py), (px, py + 14 * k * way)], ink, 1.6)
            s.line([(px - 10 * k, py + 14 * k * way), (px + 10 * k, py + 14 * k * way)], ink, 2.2)
            s.text(net, px, py + (18 * k * way if way < 0 else 18 * k + letter), ink, letter, "Sans-Bold", anchor="ms")
    for x, y, kind, net in made["labels"]:
        px, py = at(x, y)
        if kind == "ground":
            busy.append((px - 12 * k, py, px + 12 * k, py + 25 * k))
        elif kind != "net":
            busy.append((px - 12, py - 32 * k if kind == "supply" else py, px + 12, py if kind == "supply" else py + 32 * k))
    mono, small = "SansMono-Regular", letter * 0.92
    for net in plan.nets:
        lines = found["wires"].get(net)
        for text, v in ((net + "  " + volts[net], volts[net]), (net, "")) if volts.get(net) else ((net, ""),):
            wide, spots = s.width(text, small, mono), []
            for w in sorted(lines or [], key=lambda w: -abs(w[2] - w[0]) - 0.5 * abs(w[3] - w[1])):
                (ax, ay), (bx, by) = at(*w[:2]), at(*w[2:])
                if ay == by:
                    steps = max(1, int((bx - ax - wide - 8) / 6))
                    spots += [(ax + 5 + 6 * i, ay - 5) for i in sorted(range(steps), key=lambda i: abs(i - steps / 4))] + [(ax + 5 + 6 * i, ay + letter + 2) for i in range(steps)]
                else:
                    top_, low = min(ay, by), max(ay, by)
                    spots += [(ax + 5, y) for y in range(int(top_ + letter + 2), max(int(top_ + letter + 3), int(low - 3)), 6)] + [(ax - 5 - wide, y) for y in range(int(top_ + letter + 2), max(int(top_ + letter + 3), int(low - 3)), 6)]
            for x, y in found["named"].get(net, []):
                ax, ay = at(x, y)
                spots += [(ax + 4, ay - 4), (ax - 4 - wide, ay - 4), (ax + 4, ay + letter), (ax - 4 - wide, ay + letter)]
            free = [q for q in spots if not any(q[0] - 3 < b[2] and q[0] + wide + 3 > b[0] and q[1] - small * 0.8 < b[3] and q[1] + small * 0.22 > b[1] for b in busy)]
            if free or not v:
                break
        # A name that finds no room is left out of the picture, unless it is what joins the pins; it is in the xschem file in any case.
        for x, y in ([free[0]] if lines and free else [] if lines else [(at(*q)[0] + 4, at(*q)[1] - 4) for q in found["named"].get(net, [])]):
            write(net, x, y, wire, small, mono)
            if v:
                write(v, x + s.width(net + "  ", small, mono), y, soft, small, mono)
