import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

/// The pictures on a page, without the shared background every page stands on (core/theme/backdrop.dart).
final pictures = find.byWidgetPredicate((w) => w is Image && !(w.image is AssetImage && (w.image as AssetImage).assetName.startsWith('assets/backdrop/')));
