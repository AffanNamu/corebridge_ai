import 'package:corebridge_mobile/core/network/studio_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/workspace_session.dart';
import 'package:corebridge_mobile/presentation/screens/workspace_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _host(Widget child) => MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: child));

void main() {
  testWidgets('connect your computer: shows the code and the command, then notices the new computer', (tester) async {
    var calls = 0;
    final pairing = BridgePairing(
      code: 'K7QM-29XD',
      expiresAt: DateTime.now().add(const Duration(minutes: 10)),
      macLinux: 'curl -fsSL "https://x/aro-bridge?get=script" -o aro-bridge.mjs && node aro-bridge.mjs pair K7QM-29XD',
      windows: 'iwr "https://x/aro-bridge?get=script" -OutFile aro-bridge.mjs; node aro-bridge.mjs pair K7QM-29XD',
    );
    await tester.pumpWidget(_host(ConnectComputerSheet(
      start: () async => pairing,
      computers: () async => calls++ < 2 ? const [] : const [BridgeComputer(id: 'b1', name: 'Studio PC', online: true)],
      every: const Duration(milliseconds: 100),
    )));
    await tester.pump();
    await tester.pump();
    expect(find.text('K7QM-29XD'), findsOneWidget);
    expect(find.textContaining('curl -fsSL'), findsOneWidget);
    await tester.tap(find.text('Windows'));
    await tester.pump();
    expect(find.textContaining('iwr '), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 150));
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('Studio PC is connected.'), findsOneWidget);
  });

  testWidgets('approval card: allow once, allow for the session, or decline', (tester) async {
    final answers = <List<bool>>[];
    await tester.pumpWidget(_host(WorkspaceConfirmCard(
      confirm: const {'id': 'c1', 'server': 'blender', 'tool': 'execute_blender_code', 'details': ['code: bpy.ops.mesh.primitive_cube_add()']},
      onAnswer: (a, b) => answers.add([a, b]),
    )));
    expect(find.text('Allow blender to run execute_blender_code?'), findsOneWidget);
    expect(find.textContaining('primitive_cube_add'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('confirm-once')));
    await tester.tap(find.byKey(const ValueKey('confirm-always')));
    await tester.tap(find.byKey(const ValueKey('confirm-decline')));
    expect(answers, [
      [true, false],
      [true, true],
      [false, false],
    ]);
  });

  testWidgets('a computer: online with its tools, or offline with how to start it', (tester) async {
    await tester.pumpWidget(_host(Column(children: [
      ComputerTile(computer: BridgeComputer.fromMap({
        'id': 'b1', 'name': 'Studio PC', 'online': true,
        'tools': [
          {'server': 'blender', 'name': 'get_scene_info'},
          {'server': 'blender', 'name': 'execute_blender_code'},
        ],
      })),
      const ComputerTile(computer: BridgeComputer(id: 'b2', name: 'Laptop', online: false)),
    ])));
    expect(find.text('Online · blender (2)'), findsOneWidget);
    expect(find.textContaining('Offline · start aro-bridge'), findsOneWidget);
    expect(BridgeComputer.fromMap(const {'id': 'x', 'tools': [{'server': 'Blender', 'name': 'a'}]}).hasBlender, isTrue);
  });

  testWidgets('Blender setup lists the steps and the people rule', (tester) async {
    await tester.pumpWidget(_host(const SingleChildScrollView(child: BlenderSetupCard(ready: false))));
    await tester.tap(find.text('Blender (3D)'));
    await tester.pumpAndSettle();
    expect(find.textContaining('node aro-bridge.mjs add blender'), findsOneWidget);
    expect(find.textContaining('never models people'), findsOneWidget);
  });

  test('workspace sessions are stored as kind "workspace", old step details dropped', () {
    final at = DateTime(2026, 12, 7);
    final s = WorkspaceSession(
      id: '', ownerId: 'u1', title: 'House', createdAt: at, updatedAt: at,
      timeline: [for (var i = 0; i < 50; i++) AgentTimelineItem(kind: 'tool', text: 't$i', input: 'in', output: 'out', at: at)],
    );
    final map = s.toMap();
    expect(map['kind'], 'workspace');
    expect(map['repoFullName'], '');
    final items = map['timeline'] as List;
    expect((items.first as Map).containsKey('output'), isFalse);
    expect((items.last as Map)['output'], 'out');
    final back = WorkspaceSession.fromMap('id1', map);
    expect(back.timeline.length, 50);
    expect(back.title, 'House');
  });

  testWidgets('a Cloud Blender model: saved to the Library with a way to open it', (tester) async {
    await tester.pumpWidget(_host(WorkspaceTimelineTile(item: AgentTimelineItem(kind: 'model', text: 'Wooden table', at: DateTime(2026)))));
    expect(find.text('Wooden table'), findsOneWidget);
    expect(find.text('Saved to your Library (GLB)'), findsOneWidget);
    await tester.pumpWidget(_host(WorkspaceTimelineTile(item: AgentTimelineItem(kind: 'model', text: 'Stall', output: 'GLB, FBX', at: DateTime(2026)))));
    expect(find.text('Saved to your Library (GLB, FBX)'), findsOneWidget);
    expect(find.text('Open Library'), findsOneWidget);
  });

  testWidgets('a 3D animation renders in the background: the card says how long and where it lands', (tester) async {
    await tester.pumpWidget(_host(WorkspaceTimelineTile(item: AgentTimelineItem(kind: 'job', text: 'Lighthouse at dusk', output: '13', at: DateTime(2026)))));
    expect(find.text('Lighthouse at dusk'), findsOneWidget);
    expect(find.textContaining('Rendering in the background (about 13 min)'), findsOneWidget);
    expect(find.text('Open Library'), findsOneWidget);
  });

  testWidgets('a picture shows its label (the four views of a Cloud Blender build)', (tester) async {
    await tester.pumpWidget(_host(WorkspaceTimelineTile(
        item: AgentTimelineItem(kind: 'image', text: 'Picture from cloud_blender', detail: 'Front, right, back and left', url: 'https://files.invalid/v.png', at: DateTime(2026)))));
    await tester.pump();
    expect(find.text('Front, right, back and left'), findsOneWidget);
  });
}
