/// Flutter's widgets, with texts that follow the app's language. Screens import this in place of `material.dart`: a [Text]
/// looks its words up when it is drawn, so no screen has to know about languages. For the words of a person or a file
/// there is [PlainText].
library;

import 'package:flutter/material.dart' as m;

import 'tr.dart';

export 'package:flutter/material.dart' hide InputDecoration, Text;
export 'tr.dart' show tr;

/// Flutter's own text: always shown as it is written.
typedef PlainText = m.Text;

class Text extends m.StatelessWidget {
  final String? data;
  final m.InlineSpan? span;
  final m.TextStyle? style;
  final m.TextAlign? textAlign;
  final m.TextDirection? textDirection;
  final bool? softWrap;
  final m.TextOverflow? overflow;
  final int? maxLines;
  final String? semanticsLabel;
  const Text(String this.data, {super.key, this.style, this.textAlign, this.textDirection, this.softWrap, this.overflow, this.maxLines, this.semanticsLabel}) : span = null;
  const Text.rich(m.InlineSpan this.span, {super.key, this.style, this.textAlign, this.textDirection, this.softWrap, this.overflow, this.maxLines, this.semanticsLabel}) : data = null;

  @override
  m.Widget build(m.BuildContext context) {
    final label = semanticsLabel == null ? null : tr(semanticsLabel!);
    return data != null
        ? m.Text(tr(data!), style: style, textAlign: textAlign, textDirection: textDirection, softWrap: softWrap, overflow: overflow, maxLines: maxLines, semanticsLabel: label)
        : m.Text.rich(_span(span!), style: style, textAlign: textAlign, textDirection: textDirection, softWrap: softWrap, overflow: overflow, maxLines: maxLines, semanticsLabel: label);
  }

  static m.InlineSpan _span(m.InlineSpan s) => s is! m.TextSpan
      ? s
      : m.TextSpan(
          text: s.text == null ? null : tr(s.text!), children: s.children?.map(_span).toList(), style: s.style, recognizer: s.recognizer, mouseCursor: s.mouseCursor,
          semanticsLabel: s.semanticsLabel);
}

class InputDecoration extends m.InputDecoration {
  const InputDecoration({
    super.icon, super.iconColor, super.label, super.labelText, super.labelStyle, super.floatingLabelStyle,
    super.helper, super.helperText, super.helperStyle, super.helperMaxLines, super.hintText, super.hint,
    super.hintStyle, super.hintTextDirection, super.hintMaxLines, super.hintFadeDuration, super.maintainHintSize, super.maintainLabelSize,
    super.error, super.errorText, super.errorStyle, super.errorMaxLines, super.floatingLabelBehavior, super.floatingLabelAlignment,
    super.isCollapsed, super.isDense, super.contentPadding, super.prefixIcon, super.prefixIconConstraints, super.prefix,
    super.prefixText, super.prefixStyle, super.prefixIconColor, super.suffixIcon, super.suffix, super.suffixText,
    super.suffixStyle, super.suffixIconColor, super.suffixIconConstraints, super.counter, super.counterText, super.counterStyle,
    super.filled, super.fillColor, super.focusColor, super.hoverColor, super.errorBorder, super.focusedBorder,
    super.focusedErrorBorder, super.disabledBorder, super.enabledBorder, super.border, super.enabled, super.semanticCounterText,
    super.alignLabelWithHint, super.constraints, super.visualDensity,
  });

  @override
  String? get labelText => super.labelText == null ? null : tr(super.labelText!);

  @override
  String? get helperText => super.helperText == null ? null : tr(super.helperText!);

  @override
  String? get hintText => super.hintText == null ? null : tr(super.hintText!);

  @override
  String? get errorText => super.errorText == null ? null : tr(super.errorText!);
}
