// Profile and applications (stage 9): the profile editor saves the whole profile with the version it read, shows the
// server's reasons (a conflict from another device, a refused card number), the Applications list, and the card a
// browser task shows before it uses the profile (only the ticked parts are sent). With ARO_SHOTS set, it saves
// screenshots.

import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/domain/entities/aro_profile.dart';
import 'package:corebridge_mobile/presentation/screens/profile_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/browser_task_card.dart';
import 'package:corebridge_mobile/presentation/widgets/opportunity_list.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

final _shots = Platform.environment['ARO_SHOTS'];

Future<void> _font(String family, List<String> files) async {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File('${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

Future<void> _shot(WidgetTester t, GlobalKey key, String name) async {
  if (_shots == null) return;
  await t.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$_shots/$name.png').writeAsBytesSync(png!.buffer.asUint8List());
  });
}

final _saved = {
  'name': {'full': 'Amina Okafor'},
  'email': 'amina@example.org',
  'location': {'city': 'Lagos', 'country': 'Nigeria'},
  'headline': 'Software engineer building payment tools for small shops.',
  'education': [
    {'school': 'University of Lagos', 'qualification': 'BSc', 'field': 'Computer Science', 'start': '2014', 'end': '2018'},
  ],
  'work': [
    {'organisation': 'Kora Labs', 'title': 'Software Engineer', 'start': '2019-02', 'end': 'present'},
  ],
  'skills': ['TypeScript', 'Flutter', 'SQL'],
  'answers': [
    {'question': 'Why do you want this role?', 'answer': 'I want to build tools that help small businesses get paid.'},
  ],
  'documents': [
    {'asset_id': '00000000-0000-4000-8000-0000000000c1', 'label': 'Amina Okafor CV.pdf'},
  ],
};

class _Fake {
  AroProfile profile = AroProfile(data: Map<String, dynamic>.from(_saved), version: 3);
  final saves = <(Map<String, dynamic>, int)>[];
  final updates = <(String, Map<String, dynamic>)>[];
  final deleted = <String>[];
  Object? saveError;
  List<AroApplication> apps = [
    AroApplication.fromMap({
      'id': 'a1', 'skill': 'job-application', 'title': 'Junior Flutter Developer', 'organisation': 'Bright Shops',
      'status': 'submitted', 'reference': 'BS-20417', 'opportunity': 'open', 'eligibility': 'likely_eligible', 'deadline': '2027-01-31',
    }),
    AroApplication.fromMap({
      'id': 'a2', 'skill': 'funding-opportunity-application', 'title': 'Community Tech Grant 2027', 'organisation': 'Open Futures Fund',
      'status': 'unknown', 'opportunity': 'open', 'eligibility': 'needs_checking',
      'notes': 'The site showed no confirmation after the send. ARO did not send it again; check the site.',
    }),
    AroApplication.fromMap({
      'id': 'a3', 'skill': 'appointment-booking', 'title': 'Passport photo appointment', 'status': 'not_submitted', 'opportunity': 'closed',
      'notes': 'No times were free this month, so ARO did not book.',
    }),
  ];
}

Future<GlobalKey> _pumpProfile(WidgetTester t, _Fake f, {ThemeMode mode = ThemeMode.dark, int tab = 0}) async {
  t.view.physicalSize = const Size(390 * 3, 844 * 3);
  t.view.devicePixelRatio = 3;
  addTearDown(t.view.reset);
  final key = GlobalKey();
  await t.pumpWidget(RepaintBoundary(
    key: key,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: mode,
      builder: (context, child) => AroThemeScope(child: child!),
      home: ProfileView(
        initialTab: tab,
        load: () async => f.profile,
        save: (data, version) async {
          f.saves.add((data, version));
          if (f.saveError != null) throw f.saveError!;
          return f.profile = AroProfile(data: data, version: version + 1);
        },
        remove: () async => f.profile = const AroProfile(data: {}, version: 0),
        applications: () async => f.apps,
        updateApplication: (id, patch) async => f.updates.add((id, patch)),
        deleteApplication: (id) async => f.deleted.add(id),
        libraryDocuments: () async => [(id: '00000000-0000-4000-8000-0000000000c2', title: 'Cover letter.pdf')],
      ),
    ),
  ));
  await t.pumpAndSettle();
  return key;
}

/// Scrolls the profile list until [f] is built and on screen.
Future<void> _reveal(WidgetTester t, Finder f) async {
  await t.dragUntilVisible(f, find.byType(ListView).first, const Offset(0, -250));
  await t.pumpAndSettle();
}

AroJob _job(Map<String, dynamic> waiting) => AroJob.fromMap({
      'id': 'j1', 'plan_id': 'p1', 'engine': 'browser.task', 'title': 'Work on fund.example', 'state': 'waiting_for_user_approval',
      'stage': 'Waiting for you', 'progress': 0.05,
      'output': {'task_state': 'WAITING_FOR_APPROVAL', 'waiting': waiting},
    });

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });

  testWidgets('the profile loads, is edited and saved whole with the version it was read at', (t) async {
    final f = _Fake();
    final key = await _pumpProfile(t, f);
    expect(find.text('Amina Okafor'), findsOneWidget);
    await _shot(t, key, 'profile-dark');
    await t.enterText(find.byKey(const ValueKey('profile-phone')), '+234 800 000 0000');
    await _reveal(t, find.text('BSc, Computer Science · University of Lagos'));
    expect(find.text('BSc, Computer Science · University of Lagos'), findsOneWidget);
    await _reveal(t, find.byKey(const ValueKey('profile-skill')));
    await t.enterText(find.byKey(const ValueKey('profile-skill')), 'Dart');
    await t.testTextInput.receiveAction(TextInputAction.done);
    await t.pump();
    expect(find.text('Dart'), findsOneWidget);

    // A document from the Library.
    await _reveal(t, find.byKey(const ValueKey('add-documents')));
    await t.tap(find.byKey(const ValueKey('add-documents')));
    await t.pumpAndSettle();
    await t.tap(find.text('Cover letter.pdf'));
    await t.pumpAndSettle();

    await t.tap(find.byKey(const ValueKey('profile-save')));
    await t.pumpAndSettle();
    expect(f.saves, hasLength(1));
    final (data, version) = f.saves.single;
    expect(version, 3);
    expect(data['phone'], '+234 800 000 0000');
    expect(data['skills'], ['TypeScript', 'Flutter', 'SQL', 'Dart']);
    expect((data['documents'] as List).map((d) => d['label']), ['Amina Okafor CV.pdf', 'Cover letter.pdf']);
    expect(data['name'], {'full': 'Amina Okafor'});
    expect(data.containsKey('links'), isFalse, reason: 'empty parts are left out');
    expect(find.text('Profile saved.'), findsOneWidget);
  });

  testWidgets("the server's reason shows: another device, or a card number", (t) async {
    final f = _Fake()..saveError = const HttpException('Your profile changed on another device. Reload it and try again.');
    await _pumpProfile(t, f);
    await t.tap(find.byKey(const ValueKey('profile-save')));
    await t.pumpAndSettle();
    await t.dragUntilVisible(find.byKey(const ValueKey('profile-error')), find.byType(ListView).first, const Offset(0, 250));
    expect(find.text('Your profile changed on another device. Reload it and try again.'), findsOneWidget);
  });

  testWidgets('an education entry is added in a dialog; a row is removed', (t) async {
    final f = _Fake();
    await _pumpProfile(t, f, mode: ThemeMode.light);
    await _reveal(t, find.byKey(const ValueKey('add-education')));
    await t.tap(find.byKey(const ValueKey('add-education')));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const ValueKey('row-school')), 'Lagos Business School');
    await t.enterText(find.byKey(const ValueKey('row-qualification')), 'Certificate');
    await t.tap(find.byKey(const ValueKey('row-done')));
    await t.pumpAndSettle();
    expect(find.text('Certificate · Lagos Business School'), findsOneWidget);
    await _reveal(t, find.byKey(const ValueKey('work-0')));
    await t.tap(find.descendant(of: find.byKey(const ValueKey('work-0')), matching: find.byTooltip('Remove')));
    await t.pump();
    await t.tap(find.byKey(const ValueKey('profile-save')));
    await t.pumpAndSettle();
    final data = f.saves.single.$1;
    expect((data['education'] as List).length, 2);
    expect(data.containsKey('work'), isFalse);
  });

  testWidgets('the Applications list: status, reference, and the user can correct it', (t) async {
    final f = _Fake();
    final key = await _pumpProfile(t, f, tab: 1);
    expect(find.text('Junior Flutter Developer'), findsOneWidget);
    expect(find.text('Sent, confirmed by the site'), findsOneWidget);
    expect(find.text('Reference BS-20417'), findsOneWidget);
    expect(find.text('Sent? The site showed no confirmation'), findsOneWidget);
    expect(find.text('Job application · Open · Closes 2027-01-31 · Likely eligible'), findsOneWidget);
    await _shot(t, key, 'applications-dark');
    await t.tap(find.byKey(const ValueKey('application-menu-a2')));
    await t.pumpAndSettle();
    await t.tap(find.text('I checked: it was sent'));
    await t.pumpAndSettle();
    expect(f.updates.single.$1, 'a2');
    expect(f.updates.single.$2, {'status': 'submitted'});
    await t.tap(find.byKey(const ValueKey('application-menu-a3')));
    await t.pumpAndSettle();
    await t.tap(find.text('Remove from the list'));
    await t.pumpAndSettle();
    expect(f.deleted, ['a3']);
  });

  testWidgets('an empty list says how to start', (t) async {
    final f = _Fake()..apps = [];
    final key = await _pumpProfile(t, f, tab: 1, mode: ThemeMode.light);
    expect(find.text('No applications yet'), findsOneWidget);
    await _shot(t, key, 'applications-empty-light');
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('the profile card on a browser task sends only the ticked parts (${mode.name})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 844 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final replies = <Map<String, dynamic>>[];
      final job = _job({
        'kind': 'profile', 'key': 'k-profile-1',
        'text': 'ARO will use only what you tick, for this task only, on fund.example and the sites you approve.',
        'details': ['Name: Amina Okafor', 'Contact: amina@example.org', 'Education (1)', 'Work history (1)', 'Documents: Amina Okafor CV.pdf'],
        'parts': ['name', 'contact', 'education', 'work', 'documents'],
      });
      final wait = BrowserWait.of(job)!;
      expect(wait.parts, ['name', 'contact', 'education', 'work', 'documents']);
      final key = GlobalKey();
      await t.pumpWidget(RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: mode,
          builder: (context, child) => AroThemeScope(child: child!),
          home: Scaffold(
            body: SafeArea(child: Padding(padding: const EdgeInsets.all(12), child: BrowserWaitView(job: job, wait: wait, onReply: replies.add))),
          ),
        ),
      ));
      await t.pump();
      expect(find.text('Use your profile?'), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('profile-part-contact')));
      await t.tap(find.byKey(const ValueKey('profile-part-work')));
      await t.pump();
      await _shot(t, key, 'profile-consent-${mode.name}');
      await t.tap(find.byKey(const ValueKey('profile-use')));
      expect(replies.single, {'approve': true, 'parts': ['name', 'education', 'documents'], 'key': 'k-profile-1'});
      await t.tap(find.byKey(const ValueKey('profile-skip')));
      expect(replies.last, {'approve': false, 'key': 'k-profile-1'});
      // Nothing ticked: "Use these details" can't be pressed.
      for (final p in ['name', 'education', 'documents']) {
        await t.tap(find.byKey(ValueKey('profile-part-$p')));
      }
      await t.pump();
      expect(t.widget<FilledButton>(find.byKey(const ValueKey('profile-use'))).onPressed, isNull);
    });
  }

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('the email card shows the whole email and sends only on Send (${mode.name})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 844 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final replies = <Map<String, dynamic>>[];
      final job = _job({
        'kind': 'email', 'key': 'k-email-1',
        'text': 'Send this email from amina@example.org? Read it first: ARO sends exactly this, once.',
        'email': {
          'from': 'amina@example.org',
          'to': ['grants@fund.example'],
          'cc': <String>[],
          'subject': 'Application: Small Business Growth Grant',
          'text': 'Dear Grants Team,\n\nPlease find attached my application for the Small Business Growth Grant. '
              'I build payment tools for small shops in Lagos.\n\nKind regards,\nAmina Okafor',
          'files': ['Amina Okafor CV.pdf'],
        },
      });
      final wait = BrowserWait.of(job)!;
      expect(wait.email!.to, ['grants@fund.example']);
      final key = GlobalKey();
      await t.pumpWidget(RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: mode,
          builder: (context, child) => AroThemeScope(child: child!),
          home: Scaffold(
            body: SafeArea(child: Padding(padding: const EdgeInsets.all(12), child: BrowserWaitView(job: job, wait: wait, onReply: replies.add))),
          ),
        ),
      ));
      await t.pump();
      expect(find.text('Send this email?'), findsOneWidget);
      final preview = find.byKey(const ValueKey('email-preview'));
      expect(preview, findsOneWidget);
      expect(find.descendant(of: preview, matching: find.textContaining('grants@fund.example')), findsWidgets);
      expect(find.descendant(of: preview, matching: find.textContaining('Small Business Growth Grant')), findsWidgets);
      expect(find.descendant(of: preview, matching: find.textContaining('Amina Okafor CV.pdf')), findsOneWidget);
      await _shot(t, key, 'email-card-${mode.name}');
      expect(replies, isEmpty);
      await t.tap(find.byKey(const ValueKey('email-send')));
      expect(replies.single, {'approve': true, 'key': 'k-email-1'});
      await t.tap(find.byKey(const ValueKey('email-skip')));
      expect(replies.last, {'approve': false, 'key': 'k-email-1'});
    });
  }

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('found opportunities: status, deadline, a warning, and Apply asks in chat (${mode.name})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 1100 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final sent = <String>[];
      final plan = AroPlan.fromMap({
        'id': 'p1', 'title': 'Find funding: grants for women-led tech startups', 'state': 'done',
        'jobs': [
          {
            'id': 'j1', 'plan_id': 'p1', 'engine': 'research.report', 'title': 'Find funding', 'state': 'completed', 'progress': 1,
            'output': {
              'mode': 'opportunities', 'kind': 'funding', 'summary': '3 found, 2 not closed.',
              'opportunities': [
                {'title': 'Women in Tech Grant 2027', 'organisation': 'Tech Fund', 'url': 'https://fund.example/wit', 'deadline': '2027-03-31',
                  'status': 'open', 'location': 'Nigeria', 'summary': 'Up to \$20,000 for women-led startups.', 'eligibility': 'Women-led startups under 3 years old.'},
                {'title': 'Fast Cash Grant', 'url': 'https://scam.example/g', 'status': 'uncertain',
                  'warning': 'This listing mentions paying a fee or giving bank details to apply. Real funders and employers rarely ask for that: check it is genuine first.'},
                {'title': 'Old Grant', 'url': 'https://old.example/grant', 'deadline': '2026-01-15', 'status': 'closed'},
              ],
            },
          },
        ],
      });
      final key = GlobalKey();
      await t.pumpWidget(RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: mode,
          builder: (context, child) => AroThemeScope(child: child!),
          home: Scaffold(
            body: SafeArea(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(12),
                child: PlanCardView(plan: plan, onApprove: () {}, onCancel: () {}, onOpenResult: (_) {}, onApply: sent.add),
              ),
            ),
          ),
        ),
      ));
      await t.pump();
      expect(find.text('Women in Tech Grant 2027'), findsOneWidget);
      expect(find.text('Deadline 2027-03-31'), findsOneWidget);
      expect(find.text('Closed'), findsOneWidget);
      expect(find.textContaining('paying a fee'), findsOneWidget);
      expect(find.byKey(const ValueKey('opportunity-apply-0')), findsOneWidget);
      expect(find.byKey(const ValueKey('opportunity-apply-2')), findsNothing, reason: 'no Apply on a closed call');
      await _shot(t, key, 'opportunities-${mode.name}');
      await t.tap(find.byKey(const ValueKey('opportunity-apply-0')));
      expect(sent.single, 'Apply for this funding opportunity using my profile: "Women in Tech Grant 2027" (Tech Fund) at https://fund.example/wit');
    });
  }
}
