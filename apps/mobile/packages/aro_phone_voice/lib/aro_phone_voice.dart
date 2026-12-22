import 'dart:typed_data';

import 'package:flutter/services.dart';

/// What the speech model made: the sound (24,000 numbers a second, -1 to 1) and how long each of its sounds is, in steps of
/// 600 numbers.
typedef PhoneSpeech = ({Float32List wave, Float32List lengths});

/// The speech model on the phone. One sentence at a time; everything heavy happens outside the app's drawing thread.
class AroPhoneVoice {
  static const _channel = MethodChannel('aro_phone_voice');
  const AroPhoneVoice();

  Future<void> load(String path, {int threads = 2}) => _channel.invokeMethod('load', {'path': path, 'threads': threads});

  /// [sounds] are the numbers of the sounds in the model's alphabet, [style] the voice (256 numbers).
  Future<PhoneSpeech> say(Int64List sounds, Float32List style, {double speed = 1}) async {
    final m = (await _channel.invokeMapMethod<String, Object?>('say', {'sounds': sounds, 'style': style, 'speed': speed}))!;
    return (wave: m['wave']! as Float32List, lengths: m['lengths']! as Float32List);
  }

  /// Breaks off the sentence that is being made.
  Future<void> stop() => _channel.invokeMethod('stop');

  /// Plays a sound (24,000 numbers a second). True when it was heard to its end, false when [silence] stopped it.
  Future<bool> play(Float32List wave) async => await _channel.invokeMethod<bool>('play', {'wave': wave}) ?? false;
  Future<void> silence() => _channel.invokeMethod('silence');

  /// The moment that is being heard, in seconds (headphones are included), and whether the sound is running.
  Future<({double at, bool running})> where() async {
    final w = (await _channel.invokeListMethod<Object?>('where'))!;
    return (at: (w[0]! as num).toDouble(), running: w[1]! as bool);
  }

  /// Goes on after the phone stopped the sound, for instance because the microphone was switched on.
  Future<void> goOn() => _channel.invokeMethod('goOn');

  Future<void> close() => _channel.invokeMethod('close');
}
