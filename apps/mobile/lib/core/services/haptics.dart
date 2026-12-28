import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/local/local_cache.dart';

/// One light tap under the finger for the few things that matter: changing place, sending, starting, choosing. Never more than one for one
/// touch, and off when the user says so (Settings → Appearance).
class Haptics {
  Haptics._();
  static bool on = LocalCache.haptics;
  static DateTime _last = DateTime(0);

  static void tap() {
    final now = DateTime.now();
    if (!on || now.difference(_last).inMilliseconds < 80) return;
    _last = now;
    unawaited(HapticFeedback.lightImpact());
  }
}

class HapticsController extends StateNotifier<bool> {
  HapticsController() : super(Haptics.on);

  void choose(bool on) {
    state = Haptics.on = on;
    unawaited(LocalCache.setHaptics(on));
    Haptics.tap();
  }
}

final hapticsProvider = StateNotifierProvider<HapticsController, bool>((_) => HapticsController());
