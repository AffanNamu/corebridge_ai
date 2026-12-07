import 'package:corebridge_mobile/core/network/voice_client.dart';
import 'package:corebridge_mobile/presentation/widgets/asset_widgets.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a video with an ARO Voice voice-over says which voice, and that it is watermarked', () {
    expect(voiceoverLabel({'voiceover': {'voice': 'af_heart', 'language': 'English (US)', 'seconds': 7.2}}),
        'Voice-over: Heart, English (US) · watermarked as AI-made');
    expect(voiceoverLabel({'voiceover': {'error': 'the voice failed'}}), isNull);
    expect(voiceoverLabel({}), isNull);
  });

  test('a speak answer is ready only with a link; a running one carries its job and key', () {
    final ready = VoiceClip.fromMap({'state': 'ready', 'url': 'https://x/a.m4a', 'voice': 'ff_siwis', 'truncated': true});
    expect(ready.ready, isTrue);
    expect(ready.truncated, isTrue);
    final running = VoiceClip.fromMap({'state': 'running', 'job': 'j1', 'key': 'k1'});
    expect(running.ready, isFalse);
    expect(running.job, 'j1');
  });
}
