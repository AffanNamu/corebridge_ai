import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../../domain/entities/ai_stream_event.dart';
import '../../domain/entities/work_step.dart';
import '../utils/cancel_token.dart';
import 'agent_client.dart' show isDroppedConnection;

/// The answer stopped before its end: the server ran out of time (usually while ARO's model was waking up) or was cut off.
class AnswerCutOff implements Exception {
  const AnswerCutOff();
}

/// The stream carries something at least every five seconds; this long without anything means nobody is there any more.
const streamSilence = Duration(seconds: 45);

/// How often one message is sent, in all.
const maxAttempts = 5;

const askingAgainTitle = 'The connection dropped. Asking ARO again';
const stillWaitingTitle = 'Still waiting for ARO';
const askedAgainTitle = 'Asked ARO again';
const unreachableMessage = 'ARO could not be reached. Check your internet connection and send your message again.';
const cutOffNote = '\n\n_[The connection dropped here. Say **continue** to get the rest.]_';

/// Whether an error answer comes from the platform (the function was stopped, or didn't start in time) and not from ARO.
bool platformFailed(int status, String body) {
  if (!const {502, 503, 504, 546}.contains(status)) return false;
  try {
    return (jsonDecode(body) as Map)['error'] is! String;
  } catch (_) {
    return true;
  }
}

bool _dropped(Object error) => error is AnswerCutOff || error is TimeoutException || error is HandshakeException || isDroppedConnection(error);

/// Streams an answer from [open], and sends the message again by itself when the connection drops before a word of it was
/// written. An answer that was already being written is kept, with a note on how to get the rest. The user never sees
/// the network's own error text.
Stream<AiStreamEvent> askAgain(
  Stream<AiStreamEvent> Function(int attempt) open, {
  CancelToken? cancelToken,
  Future<void> Function(Duration) wait = Future.delayed,
}) async* {
  final running = <String, WorkStep>{};
  for (var attempt = 1;; attempt++) {
    var wrote = false;
    var asking = attempt > 1;
    try {
      await for (final event in open(attempt)) {
        if (asking) {
          asking = false;
          yield const AiStreamEvent(type: AiStreamEventType.step, step: WorkStep(id: 'again', kind: 'think', title: askedAgainTitle));
        }
        if (event.type == AiStreamEventType.content) wrote = true;
        final step = event.step;
        if (step != null) step.isRunning ? running[step.id] = step : running.remove(step.id);
        yield event;
      }
      return;
    } catch (error) {
      if (cancelToken?.isCancelled == true) return;
      if (!_dropped(error)) rethrow;
      if (wrote) {
        yield const AiStreamEvent(type: AiStreamEventType.content, text: cutOffNote);
        return;
      }
      if (attempt >= maxAttempts) throw const HttpException(unreachableMessage);
      // What the lost try was doing is over; the next one starts its own steps.
      for (final step in running.values) {
        yield AiStreamEvent(type: AiStreamEventType.step, step: WorkStep(id: step.id, kind: step.kind, title: step.title, detail: step.detail, items: step.items));
      }
      running.clear();
      yield AiStreamEvent(
        type: AiStreamEventType.step,
        step: WorkStep(id: 'again', kind: 'think', title: error is AnswerCutOff ? stillWaitingTitle : askingAgainTitle, state: 'running'),
      );
      // Not when the server only ran out of time: it is there, and ARO is nearly awake.
      if (error is! AnswerCutOff) await wait(Duration(seconds: 1 << attempt));
      if (cancelToken?.isCancelled == true) return;
    }
  }
}
