import 'package:corebridge_mobile/core/providers/selected_model_provider.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('UserApiKeys', () {
    test('ARO needs no key and uses the ARO model', () {
      const keys = UserApiKeys();
      expect(UserApiKeys.requiresKey('aro'), isFalse);
      expect(UserApiKeys.requiresKey('claude'), isTrue);
      expect(keys.modelFor('aro'), 'aro-1.5');
    });

    test('Qwen images use the detected vision model', () {
      const keys = UserApiKeys(qwenModel: 'qwen3-max', qwenVisionModel: 'qwen-vl-plus');
      expect(keys.modelFor('qwen'), 'qwen3-max');
      expect(keys.modelFor('qwen', hasImages: true), 'qwen-vl-plus');
      expect(const UserApiKeys().modelFor('qwen', hasImages: true), 'qwen-vl-max');
    });

    test('round-trips GitHub connection', () {
      final keys = UserApiKeys.fromMap(const UserApiKeys(github: 'github_pat_x', githubLogin: 'me').toMap());
      expect(keys.hasGitHub, isTrue);
      expect(keys.githubLogin, 'me');
      expect(keys.copyWith(github: '').hasGitHub, isFalse);
    });
  });

  test('MessageEntity keeps who answered and the feedback', () {
    final message = MessageEntity(
      id: 'm1',
      conversationId: 'c1',
      role: MessageRole.assistant,
      content: 'hi',
      createdAt: DateTime.fromMillisecondsSinceEpoch(1000),
      provider: 'aro',
      servedBy: 'aro',
      model: 'aro-1.5',
      rating: -1,
      correction: 'better',
    );
    final back = MessageEntity.fromMap('m1', 'c1', message.toMap());
    expect(back, message);
    expect(message.copyWith(id: 'm2').id, 'm2');
  });

  test('AgentSession round-trips and caps the timeline', () {
    final items = List.generate(
      AgentSession.maxTimelineItems + 10,
      (i) => AgentTimelineItem(kind: 'tool', text: 'step $i', detail: 'read_file', at: DateTime.fromMillisecondsSinceEpoch(i)),
    );
    final session = AgentSession(
      id: 's1',
      ownerId: 'u1',
      repoOwner: 'acme',
      repoName: 'app',
      title: 'Fix it',
      baseBranch: 'main',
      workBranch: 'aro/fix-it-abc12',
      pushMode: 'branch',
      status: 'paused',
      stateJson: '{"version":1}',
      timeline: items,
      commitCount: 2,
      createdAt: DateTime.fromMillisecondsSinceEpoch(1),
      updatedAt: DateTime.fromMillisecondsSinceEpoch(2),
    );
    final map = session.toMap();
    expect(map['repoFullName'], 'acme/app');
    final back = AgentSession.fromMap('s1', map);
    expect(back.timeline.length, AgentSession.maxTimelineItems);
    expect(back.timeline.last.text, 'step ${items.length - 1}');
    expect(back.workBranch, 'aro/fix-it-abc12');
    expect(back.commitCount, 2);
  });

  test('picker offers ARO 1.5 (Auto) first, ARO 1.5 capabilities, then BYOK providers', () {
    expect(availableModels.first.label, 'ARO 1.5 (Auto)');
    // One model family: capabilities are labelled as ARO 1.5, never as separate products.
    expect(availableModels.where((m) => m.isAro).map((m) => m.label).where((l) => RegExp(r'^ARO (Code|Research|Translate|Vision)').hasMatch(l)), isEmpty);
    expect(availableModels.first.aroModel, 'auto');
    final aro = availableModels.where((m) => m.isAro).map((m) => m.aroModel).toList();
    expect(aro, ['auto', 'aro-1.5', 'aro-code', 'aro-research', 'aro-translate', 'aro-vision']);
    // Voice and Creative are used from their own screens, not the chat picker.
    expect(aro, isNot(contains('aro-voice')));
    expect(aro, isNot(contains('aro-creative')));
    final core = ['claude', 'openai', 'gemini', 'qwen'];
    expect(availableModels.where((m) => !m.isAro).map((m) => m.provider).take(4), core);
    // Hub providers (OpenRouter, Bedrock, …) are listed after them, but the picker shows one only once its key is saved.
    expect(availableModels.where((m) => !m.isAro).map((m) => m.provider), containsAll(['openrouter', 'bedrock']));
    final shown = pickerModels(const {}, availableModels.first).where((m) => !m.isAro).map((m) => m.provider);
    expect(shown, core);
    final withOr = pickerModels(const {'openrouter'}, availableModels.first).where((m) => !m.isAro).map((m) => m.provider);
    expect(withOr, [...core, 'openrouter']);
    expect(availableModels.where((m) => m.supportsVision && m.isAro).map((m) => m.aroModel), ['auto', 'aro-vision']);
  });

  test('AgentSession reads the step awaiting approval from its state', () {
    final at = DateTime.fromMillisecondsSinceEpoch(1000);
    const state = '{"run":{"phase":"awaiting_confirmation","callId":"c1","name":"create_pull_request",'
        '"summary":"Open a pull request","details":["Collaborators may be notified."]}}';
    final session = AgentSession(
      id: 's', ownerId: 'u', repoOwner: 'o', repoName: 'r', title: 't', baseBranch: 'main', pushMode: 'branch',
      status: 'awaiting_confirmation', stateJson: state, createdAt: at, updatedAt: at,
    );
    final pending = session.pendingApproval!;
    expect(pending.id, 'c1');
    expect(pending.tool, 'create_pull_request');
    expect(pending.details, ['Collaborators may be notified.']);
    expect(session.copyWith(status: 'idle').pendingApproval, isNull);
    expect(session.copyWith(stateJson: '{"run":null}').pendingApproval, isNull);
    expect(session.copyWith(stateJson: 'not json').pendingApproval, isNull);
  });

  test('AgentSession reads the plan from its state', () {
    final at = DateTime.fromMillisecondsSinceEpoch(1000);
    final session = AgentSession(
      id: 's', ownerId: 'u', repoOwner: 'o', repoName: 'r', title: 't', baseBranch: 'main', pushMode: 'branch',
      stateJson: '{"plan":{"goal":"Fix login","steps":[{"title":"Find the bug","status":"done"},{"title":"Fix it","status":"in_progress"}]}}',
      createdAt: at, updatedAt: at,
    );
    expect(session.plan!.goal, 'Fix login');
    expect(session.plan!.done, 1);
    expect(session.plan!.steps.last.status, 'in_progress');
    expect(AgentPlan.fromMap({'goal': 'x', 'steps': []}), isNull);
    expect(session.copyWith(stateJson: '{}').plan, isNull);
  });

  test('a plan approval is told apart from other questions', () {
    expect(PendingQuestion.fromMap({'id': 'q', 'question': 'Start?', 'options': [], 'kind': 'plan_approval'}).plan, isTrue);
    expect(PendingQuestion.fromMap({'callId': 'c', 'name': 'set_plan', 'question': 'Start?'}, idKey: 'callId').plan, isTrue);
    expect(PendingQuestion.fromMap({'id': 'q', 'question': 'Which one?', 'name': 'ask_user'}).plan, isFalse);
  });

  test('AgentPlan reads the detailed planner fields', () {
    final plan = AgentPlan.fromMap({
      'goal': 'Add dark mode',
      'complexity': 'large',
      'requirements': ['Toggle in settings', ' '],
      'steps': [
        {'title': 'Theme tokens', 'status': 'done', 'files': ['lib/theme.dart'], 'risk': 'low'},
        {'title': 'Migrate screens', 'status': 'pending', 'risk': 'high'},
      ],
      'testing': 'Widget tests per screen',
      'risks': [
        {'risk': 'Contrast', 'level': 'high', 'mitigation': 'Check WCAG'}
      ],
      'successCriteria': ['All screens readable'],
    })!;
    expect(plan.complexity, 'large');
    expect(plan.requirements, ['Toggle in settings']);
    expect(plan.steps.first.files, ['lib/theme.dart']);
    expect(plan.steps.last.risk, 'high');
    expect(plan.risks.single, 'HIGH: Contrast → Check WCAG');
    expect(plan.successCriteria, ['All screens readable']);
    expect(plan.testing, 'Widget tests per screen');
    expect(plan.done, 1);
  });

  test('AgentSession reads a pending question; the recommended option comes first', () {
    final at = DateTime.fromMillisecondsSinceEpoch(1000);
    final session = AgentSession(
      id: 's', ownerId: 'u', repoOwner: 'o', repoName: 'r', title: 't', baseBranch: 'main', pushMode: 'branch',
      status: 'awaiting_input',
      stateJson: '{"run":{"phase":"awaiting_answer","callId":"c9","name":"ask_user","question":"Remove only Go Live?",'
          '"options":[{"label":"Remove all video"},{"label":"Only Go Live","description":"Keep uploads"}],"recommended":1,"done":[],"deferred":[]}}',
      createdAt: at, updatedAt: at,
    );
    final q = session.pendingQuestion!;
    expect(q.id, 'c9');
    expect(q.ordered.map((o) => o.label), ['Only Go Live', 'Remove all video']);
    expect(q.ordered.first.recommended, isTrue);
    expect(q.ordered.first.description, 'Keep uploads');
    expect(session.copyWith(status: 'idle').pendingQuestion, isNull);
    expect(session.pendingApproval, isNull);
  });

  test('step details round-trip, and only the newest steps keep them when saved', () {
    final at = DateTime.fromMillisecondsSinceEpoch(1000);
    final step = AgentTimelineItem(kind: 'tool', text: 'npm test', detail: 'run_in_sandbox', input: 'npm ci && npm test', output: '1 passing', at: at);
    final back = AgentTimelineItem.fromMap(step.toMap());
    expect([back.input, back.output], ['npm ci && npm test', '1 passing']);
    expect(step.copyWith(dropDetails: true).input, isNull);

    final steps = List.generate(AgentSession.maxDetailedSteps + 5, (i) => step.copyWith(text: 'step $i'));
    final saved = AgentSession(
      id: 's', ownerId: 'u', repoOwner: 'o', repoName: 'r', title: 't', baseBranch: 'main', pushMode: 'branch',
      timeline: steps, createdAt: at, updatedAt: at,
    ).toMap()['timeline'] as List;
    final withDetails = saved.where((e) => (e as Map).containsKey('output')).length;
    expect(withDetails, AgentSession.maxDetailedSteps);
    expect((saved.last as Map)['output'], '1 passing', reason: 'the newest steps keep their details');
    expect((saved.first as Map).containsKey('output'), isFalse);
  });
}
