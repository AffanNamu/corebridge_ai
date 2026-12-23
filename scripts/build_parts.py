#!/usr/bin/env python3
"""ARO's parts library (docs/PARTS_LIBRARY.md) from the KiCad symbol library.

  curl -LO https://gitlab.com/kicad/libraries/kicad-symbols/-/archive/10.0.9/kicad-symbols-10.0.9.tar.gz
  python3 -I scripts/build_parts.py kicad-symbols-10.0.9.tar.gz parts/

Writes SQL files for the tables of 20270124000000_aro_parts.sql, each small enough for one request; they can be run again. For
each part: name, library, what it is, search words, data sheet, package and pins. Everything is taken as it is in
the source; nothing is added or guessed. The source is CC BY-SA 4.0 with an exception for designs made with it, and so is the
output (THIRD_PARTY_NOTICES.md)."""
import collections
import json
import os
import re
import sys
import tarfile

# Drawings, power flags and shapes that are no parts.
SKIP = {'power', 'Graphic', 'Simulation_SPICE', 'Mechanical', 'Jumper', 'Connector_Generic', 'Connector_Generic_MountingPin', 'Connector_Generic_Shielded', 'Device', '4xxx_IEEE', '74xx_IEEE'}
SQL_BYTES = 1_500_000
TOKEN = re.compile(r'"((?:[^"\\]|\\.)*)"|([()])|([^\s()"]+)')
KINDS = {'power_in': 'power in', 'power_out': 'power out', 'input': 'in', 'output': 'out', 'bidirectional': 'in/out', 'tri_state': 'three-state', 'passive': 'passive',
         'open_collector': 'open collector', 'open_emitter': 'open emitter', 'no_connect': 'not connected', 'free': 'free', 'unspecified': ''}


def tree(text):
    """The nested lists of a KiCad file."""
    stack = [[]]
    for m in TOKEN.finditer(text):
        if m.group(2) == '(':
            stack.append([])
        elif m.group(2) == ')':
            done = stack.pop()
            stack[-1].append(done)
        else:
            stack[-1].append(re.sub(r'\\(.)', r'\1', m.group(1)) if m.group(1) is not None else m.group(3))
    return stack[0][0]


def named(node, name):
    return [x for x in node if isinstance(x, list) and x and x[0] == name]


def pins_of(symbol):
    """[number, name, kind], once for each pin, in the order of the numbers. A second drawing style of the same part doesn't count."""
    found = {}
    for unit in named(symbol, 'symbol'):
        style = unit[1].rsplit('_', 1)[-1]
        if style not in ('0', '1'):
            continue
        for p in named(unit, 'pin'):
            number, name = named(p, 'number')[0][1], named(p, 'name')[0][1]
            others = [a[1] for a in named(p, 'alternate')]
            found.setdefault(number, [number, '' if name == '~' else name, KINDS.get(p[1], p[1])] + ([others] if others else []))
    order = lambda n: [int(x) if x.isdigit() else x for x in re.findall(r'\d+|\D+', n)]
    try:
        return sorted(found.values(), key=lambda p: order(p[0]))
    except TypeError:
        return sorted(found.values(), key=lambda p: p[0])


def key(name):
    return re.sub(r'[^A-Z0-9]', '', name.upper())


def stem(name):
    """Without the package after a low line, and without the open places at the end: LM317_TO-220 -> LM317, STM32F103C8Tx -> STM32F103C8T."""
    short = re.sub(r'x+$', '', name.split('_')[0])
    return key(short) if len(key(short)) >= 4 and re.search(r'\d', short) else key(name)


def quoted(v):
    return str(v) if isinstance(v, int) else "'" + v.replace('\0', '').replace("'", "''") + "'"


def write(target, number, table, rows, update):
    """The rows as numbered files of at most SQL_BYTES. Returns the next number."""
    chunk, size = [], 0
    def flush():
        with open(os.path.join(target, f'{number:03}.sql'), 'w', encoding='utf-8') as out:
            out.write(f'insert into public.{table} values\n' + ',\n'.join(chunk) + f'\non conflict (id) do update set {update};\n')
    for row in rows:
        line = '(' + ','.join(map(quoted, row)) + ')'
        if chunk and size + len(line.encode()) > SQL_BYTES:
            flush()
            number, chunk, size = number + 1, [], 0
        chunk.append(line)
        size += len(line.encode())
    flush()
    return number + 1


def main(source, target):
    libs = collections.defaultdict(dict)
    with tarfile.open(source) as tar:
        for f in tar:
            m = re.search(r'/([^/]+)\.kicad_symdir/[^/]+\.kicad_sym$', f.name)
            if not f.isfile() or not m or m.group(1) in SKIP:
                continue
            for s in named(tree(tar.extractfile(f).read().decode('utf-8')), 'symbol'):
                libs[m.group(1)][s[1]] = s
    parts, pin_sets = [], {}
    for lib in sorted(libs):
        for name, s in sorted(libs[lib].items()):
            props, base = {}, s
            for _ in range(4):  # a variant takes what it doesn't say from its base
                for p in named(base, 'property'):
                    props.setdefault(p[1], p[2])
                up = named(base, 'extends')
                if not up or up[0][1] not in libs[lib]:
                    break
                base = libs[lib][up[0][1]]
            pins = pins_of(base)
            if not pins:
                continue
            sheet = props.get('Datasheet', '')
            pins_id = pin_sets.setdefault(json.dumps(pins, ensure_ascii=False, separators=(',', ':')), len(pin_sets) + 1)
            parts.append([len(parts) + 1, name, key(name), stem(name), lib, props.get('Description', '').strip(), props.get('ki_keywords', '').strip(),
                          sheet if re.match(r'https?://', sheet) else '', props.get('Footprint', '').split(':')[-1], pins_id, len(pins)])
    os.makedirs(target, exist_ok=True)
    files = write(target, 1, 'aro_part_pins (id, pins)', [[i, p] for p, i in pin_sets.items()], 'pins = excluded.pins')
    columns = ['name', 'key', 'stem', 'lib', 'about', 'words', 'sheet', 'package', 'pins_id', 'pin_count']
    files = write(target, files, f"aro_parts (id, {', '.join(columns)})", parts, ', '.join(f'{c} = excluded.{c}' for c in columns))
    with open(os.path.join(target, f'{files:03}.sql'), 'w') as out:  # what an older, longer library left behind
        out.write(f'delete from public.aro_parts where id > {len(parts)};\ndelete from public.aro_part_pins where id > {len(pin_sets)};\n')
    print(len(parts), 'parts from', len(libs), 'libraries,', len(pin_sets), 'sets of pins,', files, 'files')


if __name__ == '__main__':
    main(*sys.argv[1:3])
