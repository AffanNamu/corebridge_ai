import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/text_direction.dart';

/// A Markdown report to read: headings, lists and code, and tables that keep their columns and scroll sideways on a
/// phone instead of being squeezed.
class ReportText extends StatelessWidget {
  final String text;
  const ReportText(this.text, {super.key});

  @override
  Widget build(BuildContext context) {
    final body = TextStyle(color: AppColors.textPrimary, fontSize: 14.5, height: 1.45);
    TextStyle heading(double size) => TextStyle(color: AppColors.textPrimary, fontSize: size, fontWeight: FontWeight.w700, height: 1.35);
    final sheet = MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
      p: body, listBullet: body, h1: heading(20), h2: heading(17), h3: heading(15), h4: heading(14.5),
      a: TextStyle(color: AppColors.accentText, decoration: TextDecoration.underline),
      code: TextStyle(color: AppColors.textPrimary, backgroundColor: AppColors.surfaceRaised, fontFamily: 'monospace', fontSize: 12.5),
      codeblockPadding: const EdgeInsets.all(12),
      codeblockDecoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.sm), border: Border.all(color: AppColors.border)),
      h2Padding: const EdgeInsets.only(top: 12), h3Padding: const EdgeInsets.only(top: 6),
    );
    return Directionality(
      textDirection: directionOf(text),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        for (final part in reportParts(text))
          if (part.table case final rows?)
            _ReportTable(rows)
          else
            MarkdownBody(
              data: part.text, selectable: true, styleSheet: sheet,
              onTapLink: (_, href, __) {
                final uri = href == null ? null : Uri.tryParse(href);
                if (uri != null && (uri.scheme == 'https' || uri.scheme == 'http')) launchUrl(uri, mode: LaunchMode.externalApplication);
              },
            ),
      ]),
    );
  }
}

/// A part of a report: Markdown, or a table (the first row is its head).
class ReportPart {
  final String text;
  final List<List<String>>? table;
  const ReportPart(this.text, [this.table]);
}

final _rule = RegExp(r'^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$');

List<String> _cells(String row) {
  var s = row.trim();
  if (s.startsWith('|')) s = s.substring(1);
  if (s.endsWith('|') && !s.endsWith(r'\|')) s = s.substring(0, s.length - 1);
  final out = <StringBuffer>[StringBuffer()];
  var code = false;
  for (var i = 0; i < s.length; i++) {
    if (s[i] == r'\' && i + 1 < s.length && s[i + 1] == '|') {
      out.last.write('|');
      i++;
    } else if (s[i] == '|' && !code) {
      out.add(StringBuffer());
    } else {
      if (s[i] == '`') code = !code;
      out.last.write(s[i]);
    }
  }
  return [for (final c in out) c.toString().trim()];
}

/// The report cut where its tables are.
List<ReportPart> reportParts(String text) {
  final lines = text.replaceAll('\r\n', '\n').split('\n'), out = <ReportPart>[], now = <String>[];
  void flush() {
    if (now.any((l) => l.trim().isNotEmpty)) out.add(ReportPart(now.join('\n')));
    now.clear();
  }

  var fenced = false;
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].trimLeft().startsWith('```')) fenced = !fenced;
    if (!fenced && lines[i].contains('|') && i + 1 < lines.length && lines[i + 1].contains('|') && _rule.hasMatch(lines[i + 1])) {
      flush();
      final head = _cells(lines[i]), rows = [head];
      for (i += 2; i < lines.length && lines[i].contains('|'); i++) {
        final row = _cells(lines[i]);
        rows.add([for (var k = 0; k < head.length; k++) k < row.length ? row[k] : '']);
      }
      i--;
      out.add(ReportPart('', rows));
    } else {
      now.add(lines[i]);
    }
  }
  flush();
  return out;
}

class _ReportTable extends StatelessWidget {
  final List<List<String>> rows;
  const _ReportTable(this.rows);

  /// **bold** and `code` in a cell.
  static List<TextSpan> _spans(String cell) {
    final out = <TextSpan>[];
    var at = 0;
    for (final m in RegExp(r'\*\*(.+?)\*\*|`([^`]+)`').allMatches(cell)) {
      if (m.start > at) out.add(TextSpan(text: cell.substring(at, m.start)));
      out.add(m[1] != null
          ? TextSpan(text: m[1]!.replaceAll('`', ''), style: const TextStyle(fontWeight: FontWeight.w700))
          : TextSpan(text: m[2], style: const TextStyle(fontFamily: 'monospace', fontSize: 12)));
      at = m.end;
    }
    if (at < cell.length) out.add(TextSpan(text: cell.substring(at)));
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final line = BorderSide(color: AppColors.border);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: LayoutBuilder(
        builder: (context, box) => SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: box.maxWidth),
            child: Table(
              // As wide as its text, at most 240, so a long sentence wraps and a number keeps one line.
              defaultColumnWidth: const MinColumnWidth(IntrinsicColumnWidth(flex: 1), FixedColumnWidth(240)),
              border: TableBorder(horizontalInside: line, top: line, bottom: line),
              children: [
                for (final (i, row) in rows.indexed)
                  TableRow(
                    decoration: i == 0 ? BoxDecoration(color: AppColors.surfaceRaised) : null,
                    children: [
                      for (final cell in row)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                          child: Text.rich(
                            TextSpan(children: _spans(cell)),
                            style: TextStyle(color: AppColors.textPrimary, fontSize: 13, height: 1.35, fontWeight: i == 0 ? FontWeight.w700 : FontWeight.w400),
                          ),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
