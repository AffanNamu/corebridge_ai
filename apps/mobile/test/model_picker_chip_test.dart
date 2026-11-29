import 'package:corebridge_mobile/core/providers/selected_model_provider.dart';
import 'package:corebridge_mobile/presentation/widgets/model_picker_chip.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('the chat bar chips fit a 360 px phone (they scroll instead of overflowing) and Verify toggles', (tester) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        home: Scaffold(
          body: Row(
            children: [
              const Expanded(child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: ModelPickerChip())),
              IconButton(onPressed: () {}, icon: const Icon(Icons.mic)),
              IconButton(onPressed: () {}, icon: const Icon(Icons.send)),
            ],
          ),
        ),
      ),
    ));
    expect(tester.takeException(), isNull, reason: 'no layout overflow');
    expect(find.text('Verify'), findsOneWidget);
    expect(container.read(verifyAnswersProvider), isFalse);
    await tester.ensureVisible(find.text('Verify'));
    await tester.tap(find.text('Verify'));
    await tester.pump();
    expect(container.read(verifyAnswersProvider), isTrue);
  });
}
