import 'dart:convert';

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/presentation/widgets/environment_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

// ARO Code's Environment step (docs/ARO_ENVIRONMENTS.md 3): the agent's `environment` event as a timeline card.

const _inspected = {
  'environment': {
    'os': 'Debian GNU/Linux 12 (bookworm)', 'arch': 'x86_64', 'cpus': 4, 'memory_mb': 8192, 'disk_free_mb': 20480, 'gpu': null,
    'tools': {'python': 'Python 3.12.7'}, 'missing': ['rustc'],
  },
  'needs': [
    {'tool': 'node', 'version': '20', 'from': '.nvmrc', 'status': 'provision', 'message': 'Node.js 20.20.2 (the project asks for 20): in the catalogue'},
    {'tool': 'rust', 'from': 'Cargo.toml', 'status': 'missing', 'message': "Rust: it isn't in ARO's catalogue yet"},
  ],
  'tools': <Object>[],
};

const _installed = {
  'tools': [{'id': 'java', 'version': '21.0.13.1'}],
  'installs': [
    {'id': 'java', 'version': '21.0.13.1', 'name': 'Java (Eclipse Temurin JDK)', 'status': 'installed', 'verified': true,
     'check': 'openjdk version "21.0.13.1" 2026-10-21', 'seconds': 8.4},
    {'id': 'go', 'version': '1.27.4', 'status': 'failed', 'verified': false, 'error': 'the download did not match its SHA-256; nothing was installed'},
  ],
};

void main() {
  test('summaries say what was checked or installed', () {
    expect(AgentEnvironment.fromEvent(_inspected).summary, 'Checked the environment: 2 needs, 1 not available');
    final env = AgentEnvironment.fromEvent(_installed);
    expect(env.summary, "Installed Java (Eclipse Temurin JDK) 21.0.13.1 · Couldn't install go 1.27.4");
    expect(env.anyFailed, isTrue);
    expect(AgentEnvironment.fromEvent(const {'tools': []}).summary, 'No extra tools for this session');
    expect(AgentEnvironment.fromJson('not json'), isNull);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('the card shows the sandbox, needs and installs (${mode.name})', (t) async {
      addTearDown(() => AppColors.use(AroPalette.dark));
      Widget card(Map<String, Object?> data) {
        final env = AgentEnvironment.fromEvent(Map<String, dynamic>.from(data));
        return EnvironmentCard(
            item: AgentTimelineItem(kind: 'environment', text: env.summary, detail: jsonEncode(data), ok: !env.anyFailed, at: DateTime(2026, 12, 14)));
      }

      await t.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        themeMode: mode,
        builder: (context, child) => AroThemeScope(child: child!),
        home: Scaffold(body: ListView(children: [card(_inspected), card(_installed)])),
      ));
      await t.pump();
      expect(find.textContaining('Debian GNU/Linux 12 (bookworm) · x86_64 · 4 CPUs · 8.0 GB memory · 20 GB free · no GPU', findRichText: true), findsOneWidget);
      expect(find.textContaining('node 20 · .nvmrc', findRichText: true), findsOneWidget);
      expect(find.textContaining("Rust: it isn't in ARO's catalogue yet", findRichText: true), findsOneWidget);
      expect(find.textContaining('Installed, checksum checked · 8.4s', findRichText: true), findsOneWidget);
      expect(find.textContaining('did not match its SHA-256', findRichText: true), findsOneWidget);
      expect(find.byKey(const Key('environment-card')), findsNWidgets(2));
      expect(t.takeException(), isNull);
    });
  }
}
