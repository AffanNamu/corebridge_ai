import 'work_step.dart';

enum AiStreamEventType {
  /// The model's visible reasoning.
  thinking,

  /// Answer text.
  content,

  /// Who actually answered (ARO, the fallback model, or the user's provider).
  meta,

  /// The finished reply was saved to Firestore under [messageId].
  saved,

  /// Long-term memory changed during this reply ([text] says what, for a notice).
  memory,

  /// A work step started or ended ([step]): searching the web, reading pages, checking sources…
  step,
}


/// A single event from the AI stream.
class AiStreamEvent {
  final AiStreamEventType type;
  final String text;

  /// For [AiStreamEventType.meta]: 'aro', 'fallback', or the provider id.
  final String? servedBy;

  /// For [AiStreamEventType.meta]: the model that produced the answer.
  final String? model;

  /// For [AiStreamEventType.saved]: the Firestore id of the saved reply.
  final String? messageId;

  /// For [AiStreamEventType.meta] on ARO: which ARO model answered
  /// ('aro-code', ...), and a note to show (e.g. why Auto used ARO 1.5).
  final String? aroModel;
  final String? notice;

  /// For [AiStreamEventType.meta] on ARO: requests left today (null = no cap).
  final int? remaining;

  /// For [AiStreamEventType.step].
  final WorkStep? step;

  /// For [AiStreamEventType.meta]: popular tool servers the message named that aren't connected
  /// ({catalog, label, auth}); the chat offers a Connect button.
  final List<Map<String, dynamic>> connect;

  /// For [AiStreamEventType.meta]: the user asked to open one of their repositories ("open corebridge ai and fix
  /// the login"); the chat offers to open it in ARO Code (the server's `open_repo` event).
  final Map<String, dynamic>? openRepo;

  /// For [AiStreamEventType.meta]: the Studio made for what the user is talking about ({studio, label, want, task});
  /// the chat shows a button to it under the answer (docs/STUDIO_HINTS.md).
  final Map<String, dynamic>? studio;

  const AiStreamEvent({
    required this.type,
    this.text = '',
    this.servedBy,
    this.model,
    this.messageId,
    this.aroModel,
    this.notice,
    this.remaining,
    this.step,
    this.connect = const [],
    this.openRepo,
    this.studio,
  });
}
