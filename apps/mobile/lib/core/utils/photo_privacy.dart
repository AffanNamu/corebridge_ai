import 'dart:typed_data';

/// A JPEG without what the camera wrote about the place, the time and the phone (EXIF, XMP, IPTC). Which way up it is
/// stays, in the smallest EXIF block there is. Other files come back as they are. The server does the same again
/// (supabase/functions/_shared/vision/image_info.ts).
Uint8List withoutCameraData(Uint8List b) {
  if (b.length < 4 || b[0] != 0xff || b[1] != 0xd8) return b;
  final keep = <Uint8List>[];
  var at = 2, turned = 1, removed = false;
  while (at + 4 <= b.length && b[at] == 0xff) {
    final marker = b[at + 1];
    if (marker == 0xda) break; // the picture itself
    final next = at + 2 + ((b[at + 2] << 8) | b[at + 3]);
    if (next <= at + 3 || next > b.length) return b;
    if (marker == 0xe1 || marker == 0xed) {
      if (marker == 0xe1 && turned == 1) turned = _orientation(b, at + 4, next);
      removed = true;
    } else {
      keep.add(Uint8List.sublistView(b, at, next));
    }
    at = next;
  }
  if (!removed) return b;
  final out = BytesBuilder(copy: false)..add(const [0xff, 0xd8]);
  if (turned != 1) {
    out.add([
      0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, //
      1, 0x12, 0, 3, 0, 0, 0, 1, 0, turned, 0, 0, 0, 0, 0, 0,
    ]);
  }
  keep.forEach(out.add);
  out.add(Uint8List.sublistView(b, at));
  return out.takeBytes();
}

int _orientation(Uint8List b, int start, int end) {
  if (start + 14 > end || String.fromCharCodes(b, start, start + 4) != 'Exif') return 1;
  final tiff = start + 6;
  final v = ByteData.sublistView(b);
  final endian = b[tiff] == 0x49 ? Endian.little : Endian.big;
  final ifd = tiff + v.getUint32(tiff + 4, endian);
  if (ifd + 2 > end) return 1;
  final count = v.getUint16(ifd, endian);
  for (var i = 0; i < count && i < 64; i++) {
    final at = ifd + 2 + i * 12;
    if (at + 12 > end) break;
    if (v.getUint16(at, endian) == 0x0112) {
      final o = v.getUint16(at + 8, endian);
      return o >= 1 && o <= 8 ? o : 1;
    }
  }
  return 1;
}
