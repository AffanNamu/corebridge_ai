import 'dart:convert';
import 'dart:io';

import 'package:corebridge_mobile/core/l10n/pcm.dart';
import 'package:corebridge_mobile/core/l10n/speech_choice.dart';
import 'package:corebridge_mobile/core/l10n/ui.dart';
import 'package:corebridge_mobile/core/services/live_voice.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/widgets/speech_choice_sheet.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Controller extends StateNotifier<SpeechChoice> implements SpeechChoiceController {
  _Controller(super.state);
  @override
  Future<void> choose(SpeechChoice choice) async => state = SpeechChoice.current = choice;
}

class _Voice implements LiveVoice {
  final List<Map<String, String>> have;
  final said = <String>[];
  _Voice(this.have);
  @override
  bool get call => false;
  @override
  Future<void> warm() async {}
  @override
  Future<List<Map<String, String>>> voices() async => have;
  @override
  Future<bool> say(String text, {String lang = ''}) async {
    said.add('$lang $text');
    return true;
  }

  @override
  Future<void> stop() async {}
}

Map<String, String> _v(String name, String locale, [String? gender]) => {'name': name, 'locale': locale, if (gender != null) 'gender': gender};

void main() {
  tearDown(() => SpeechChoice.current = const SpeechChoice());

  test('the choice is kept as it was made; a damaged one falls back to the phone', () {
    for (final c in const [SpeechChoice(), SpeechChoice(woman: true, accent: 'NG'), SpeechChoice(woman: false, pidgin: true)]) {
      expect(SpeechChoice.fromMap(c.toMap()), c);
    }
    expect(SpeechChoice.fromMap({'who': 7, 'accent': 'nigeria', 'language': 'xx'}), const SpeechChoice());
    expect(const SpeechChoice(pidgin: true).forServer, {'answer_in': 'pcm'});
    expect(const SpeechChoice().forServer, isEmpty);
    expect(const SpeechChoice(woman: false, accent: 'GB').toVoice, {'gender': 'male', 'accent': 'GB'});
  });

  test('Pidgin is read by the African voice that is there, of the chosen kind', () {
    final all = [_v('Sam', 'en-US', 'female'), _v('Dan', 'en-GB', 'male'), _v('Tessa', 'en-ZA', 'female'), _v('Ezinne', 'en-NG', 'female'), _v('Abeo', 'en-NG', 'male'), _v('Marie', 'fr-FR', 'female')];
    expect(pickVoice(all, 'pcm', female: null)!['locale'], 'en-NG');
    expect(pickVoice(all, 'pcm', female: false)!['name'], 'Abeo');
    expect(pickVoice(all.take(3).toList(), 'pcm', female: true)!['name'], 'Tessa');
    expect(pickVoice(all, 'en', female: false, accents: const ['GB'])!['name'], 'Dan');
    expect(pickVoice(all, 'fr', female: null, accents: const ['NG'])!['name'], 'Marie');
    expect(pickVoice([all.last], 'pcm', female: null), isNull);
    expect(englishAccents(all), ['NG', 'ZA', 'GB', 'US']);
  });

  test('an Asian or African accent is the nearest one the phone has; the exact one goes first', () {
    final all = [_v('Sam', 'en-US', 'female'), _v('Rishi', 'en-IN', 'male'), _v('Isha', 'en-IN', 'female'), _v('Rosa', 'en-PH', 'female'), _v('Tessa', 'en-ZA', 'female')];
    String? best(String accent, [bool? woman]) => pickVoice(all, 'en', female: woman, accents: SpeechChoice(accent: accent).accentsFor('en'))?['name'];
    expect([best('XS', false), best('XS', true), best('PH'), best('XF')], ['Rishi', 'Isha', 'Rosa', 'Tessa']);
    expect(englishAccents(all), ['ZA', 'IN', 'PH', 'US']);
    expect(SpeechChoice.fromMap(const SpeechChoice(accent: 'XS').toMap()).accent, 'XS');
    expect(const SpeechChoice(accent: 'XS').accentsFor('pcm').take(5), ['IN', 'SG', 'PH', 'HK', 'MY'], reason: 'the user chose it');
  });

  testWidgets('Asian is always offered, and the phone says plainly when it has no such voice', (t) async {
    final voice = _Voice([_v('Sam', 'en-US', 'female'), _v('Tessa', 'en-ZA', 'female')]);
    await t.pumpWidget(ProviderScope(
      overrides: [speechChoiceProvider.overrideWith((_) => _Controller(const SpeechChoice())), previewVoiceProvider.overrideWith((_) => voice)],
      child: MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: SingleChildScrollView(child: SpeechChoicePanel()))),
    ));
    await t.pumpAndSettle();
    await t.tap(find.text('Asian'));
    await t.pumpAndSettle();
    expect(SpeechChoice.current.accent, 'XS');
    expect(find.textContaining('Your phone has no Asian voice, so ARO speaks with one that is'), findsOneWidget);
    await t.tap(find.text('African'));
    await t.pumpAndSettle();
    expect(find.textContaining('Your phone has no'), findsNothing);
  });

  test('texts, texts with changing parts, and several texts in one line', () {
    expect(tr('New name'), 'New name');
    SpeechChoice.current = const SpeechChoice(pidgin: true);
    expect(tr('New chat'), 'New chat');
    expect(tr('Delete "My truck" and all its versions?'), 'Delete "My truck" and all im versions?');
    expect(tr('Your phone has no Nigerian voice, so ARO speaks Pidgin with a voice that is British.'), 'Your phone no get Nigerian voice, so ARO go talk Pidgin with British voice.');
    expect(tr('Nothing yet · Not now'), '${tr('Nothing yet')} · ${tr('Not now')}');
    expect(tr('A sentence nobody translated.'), 'A sentence nobody translated.');
    for (final (en, pcmText) in const [('', ''), ('ARO', 'ARO'), ('42', '42')]) {
      expect(tr(en), pcmText);
    }
  });

  test('the app and the website share one list, and no changing part gets lost', () {
    final web = (jsonDecode(File('../web/src/lib/pcm.json').readAsStringSync()) as Map).cast<String, String>();
    expect(pcm.length, web.length);
    expect([for (final e in web.entries) if (pcm[e.key] != e.value) e.key], isEmpty, reason: 'run scripts/build_pidgin.py');
    final wrong = <String>[];
    for (final e in pcm.entries) {
      final parts = '{}'.allMatches(e.key).length;
      final used = [for (final m in RegExp(r'\{(\d?)\}').allMatches(e.value)) m[1]!];
      // A plural "s" has no place in Pidgin and may go.
      if (used.where((u) => u.isEmpty).length > parts || used.any((u) => u.isNotEmpty && int.parse(u) > parts) || (used.length < parts && !RegExp(r'[a-z]\{\}').hasMatch(e.key))) wrong.add(e.key);
      if (e.value.trim().isEmpty) wrong.add(e.key);
    }
    expect(wrong, isEmpty);
  });

  testWidgets('choosing the language and the voice, and hearing it', (t) async {
    final voice = _Voice([_v('Sam', 'en-US', 'female'), _v('Tessa', 'en-ZA', 'female')]);
    await t.pumpWidget(ProviderScope(
      overrides: [speechChoiceProvider.overrideWith((_) => _Controller(const SpeechChoice())), previewVoiceProvider.overrideWith((_) => voice)],
      child: Consumer(builder: (_, ref, __) {
        ref.watch(speechChoiceProvider);
        return MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: SingleChildScrollView(child: SpeechChoicePanel(key: UniqueKey()))));
      }),
    ));
    await t.pumpAndSettle();
    expect(find.text('Who speaks'), findsOneWidget);
    expect(find.text('South African'), findsOneWidget);

    await t.tap(find.text('Naijá (Pidgin)'));
    await t.pumpAndSettle();
    expect(SpeechChoice.current.pidgin, isTrue);
    expect(find.text('Who go talk'), findsOneWidget);
    expect(find.text('Your phone no get Nigerian voice, so ARO go talk Pidgin with South African voice.'), findsOneWidget);

    await t.tap(find.text('Man'));
    await t.pumpAndSettle();
    expect(SpeechChoice.current.woman, isFalse);
    expect(find.textContaining('low small'), findsOneWidget);

    await t.ensureVisible(find.byKey(const ValueKey('speech-hear')));
    await t.tap(find.byKey(const ValueKey('speech-hear')));
    await t.pumpAndSettle();
    expect(voice.said.single, startsWith('pcm How far!'));
  });
}
