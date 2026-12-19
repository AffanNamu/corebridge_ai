import 'package:flutter_test/flutter_test.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';

void main() {
  test('a rating on an answer in Code Studio is saved with the session and can be cleared', () {
    final at = DateTime.fromMillisecondsSinceEpoch(1000);
    final item = AgentTimelineItem(kind: 'text', text: 'Done: fixed the login crash.', at: at);
    expect(item.toMap().containsKey('rating'), isFalse);

    final liked = item.copyWith(rating: 1);
    expect(AgentTimelineItem.fromMap(liked.toMap()).rating, 1);
    expect(AgentTimelineItem.fromMap(liked.toMap()), liked);

    final cleared = liked.copyWith(clearRating: true);
    expect(cleared.rating, isNull);
    expect(cleared.text, item.text);
  });
}
