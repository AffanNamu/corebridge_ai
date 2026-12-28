import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:uuid/uuid.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/jobs_client.dart';
import '../../core/network/visual_client.dart';
import '../../core/providers/studio_prefill_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/cancel_token.dart';
import '../../core/utils/text_direction.dart';
import '../../domain/entities/visual_project.dart';
import '../widgets/aro_ui.dart';
import '../widgets/glass.dart';
import '../widgets/shell_menu_button.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/read_aloud.dart';
import '../widgets/visual/annotated_photo.dart';
import '../widgets/visual/answer_parts.dart';
import '../widgets/visual/visual_memory.dart';
import '../widgets/voice_input_button.dart';
import 'ask_aro_screen.dart';
import 'live_screen.dart';

const visualPhotoCare = 'Don’t photograph people, patient names, passwords or confidential papers. At work, ask if photos are allowed.';

/// How a new visual project starts. [live]: a call with ARO, with the camera on.
enum VisionStart { none, camera, live, upload }

/// The user's visual projects, the latest first.
final visualProjectsProvider = FutureProvider.autoDispose.family<List<VisualCard>, bool>((ref, archived) => ref.watch(visualClientProvider).list(archived: archived));

String _words(Object e) => e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): |^Bad state: '), '');

/// ARO Vision: show ARO a real thing by photo or live camera, and go on where the work stopped.
class VisionScreen extends ConsumerStatefulWidget {
  /// Opens this project right away (from the chat's "Continue" button).
  final String? projectId;
  final VisionStart start;
  const VisionScreen({super.key, this.projectId, this.start = VisionStart.none});

  @override
  ConsumerState<VisionScreen> createState() => _VisionScreenState();
}

class _VisionScreenState extends ConsumerState<VisionScreen> {
  late String _prefill = takeStudioPrefill(ref);
  bool _archived = false;

  @override
  void initState() {
    super.initState();
    if (widget.projectId != null || widget.start != VisionStart.none) {
      WidgetsBinding.instance.addPostFrameCallback((_) => widget.projectId == null && widget.start == VisionStart.live ? _live() : _open(widget.projectId, widget.start));
    }
  }

  Future<void> _live() async {
    await openLive(context, video: true);
    if (mounted) ref.invalidate(visualProjectsProvider);
  }

  Future<void> _open(String? id, [VisionStart start = VisionStart.none]) async {
    final prefill = _prefill;
    _prefill = '';
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => VisualWorkspaceScreen(projectId: id, start: start, prefill: prefill)));
    if (mounted) ref.invalidate(visualProjectsProvider);
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('vision')!;
    final projects = ref.watch(visualProjectsProvider(_archived));
    return Scaffold(
      appBar: AppBar(
        leading: shellMenuButton(context),
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('ARO Vision', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: 'vision')],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(visualProjectsProvider(_archived).future),
        child: ListView(padding: const EdgeInsets.fromLTRB(20, 4, 20, 32), children: [
          Text('Show ARO a circuit, a machine or an instrument. It points at the parts on your photo, helps you test one step at a time, and remembers the work.', style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 16),
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: FilledButton.icon(
              key: const ValueKey('vision-talk'),
              style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
              onPressed: _live,
              icon: const Icon(Icons.videocam_rounded),
              label: const Text('Start live camera'),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(bottom: 14),
            child: Text('Like a video call: ARO looks, tells you what it sees, and you talk.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
          ),
          for (final (start, icon, label) in const [
            (VisionStart.camera, Icons.photo_camera_outlined, 'Take a photo'),
            (VisionStart.upload, Icons.add_photo_alternate_outlined, 'Upload photos'),
          ])
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Material(
                color: AppColors.surface,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
                clipBehavior: Clip.antiAlias,
                child: ListTile(key: ValueKey('vision-${start.name}'), leading: Icon(icon, color: AppColors.accentText), title: Text(label, style: const TextStyle(fontWeight: FontWeight.w600)), onTap: () => _open(null, start)),
              ),
            ),
          Text(visualPhotoCare, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          const SizedBox(height: 20),
          Row(children: [
            Expanded(child: Text(_archived ? 'All projects' : 'Continue', style: Theme.of(context).textTheme.titleLarge)),
            TextButton(onPressed: () => setState(() => _archived = !_archived), child: Text(_archived ? 'Hide archived' : 'Show archived')),
          ]),
          const SizedBox(height: 4),
          ...projects.when(
            loading: () => [const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))],
            error: (e, _) => [Text(_words(e), style: TextStyle(color: AppColors.textSecondary)), Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: () => ref.invalidate(visualProjectsProvider), child: const Text('Try again')))],
            data: (list) => list.isEmpty ? [Text('No visual projects yet. Start with a photo above.', style: TextStyle(color: AppColors.textMuted))] : [for (final p in list) _card(p)],
          ),
        ]),
      ),
    );
  }

  /// Changes a project from its menu in the list.
  Future<void> _do(String action, Map<String, dynamic> payload) async {
    try {
      await ref.read(visualClientProvider).call(action, payload);
      if (mounted) ref.invalidate(visualProjectsProvider);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_words(e))));
    }
  }

  static String _when(DateTime? t) {
    if (t == null) return '';
    final days = DateTime.now().difference(t).inDays;
    return days <= 0 ? 'today' : days == 1 ? 'yesterday' : days < 30 ? '$days days ago' : '${t.year}-${'${t.month}'.padLeft(2, '0')}-${'${t.day}'.padLeft(2, '0')}';
  }

  Widget _card(VisualCard p) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () => _open(p.id),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 8, 10, 14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: PlainText(p.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700))),
                  const SizedBox(width: 8),
                  Text('${p.status == 'solved' ? 'Solved · ' : p.status == 'archived' ? 'Archived · ' : ''}${_when(p.lastActivity)}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                  const SizedBox(width: 8),
                  GlassMoreButton(tooltip: tr('More for ${p.name}'), items: [
                    GlassMenuItem('Rename', Icons.drive_file_rename_outline_rounded, () async {
                      final name = await showRenameDialog(context, title: 'Rename project', initial: p.name, maxLength: 80);
                      if (name != null) await _do('update', {'id': p.id, 'name': name});
                    }),
                    GlassMenuItem(p.status == 'archived' ? 'Unarchive' : 'Archive', Icons.inventory_2_outlined, () => _do('update', {'id': p.id, 'status': p.status == 'archived' ? 'active' : 'archived'})),
                    GlassMenuItem('Delete', Icons.delete_outline_rounded, () async {
                      if (await confirmVisual(context, 'Delete "${p.name}"?', 'All its photos, readings and steps go too. This can’t be undone.')) await _do('delete', {'id': p.id, 'photos': true});
                    }, danger: true),
                  ]),
                ]),
                if (p.problem.isNotEmpty) PlainText(p.problem, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                if (p.status == 'active' && p.next.isNotEmpty)
                  Text.rich(TextSpan(children: [TextSpan(text: 'Next: ', style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600)), TextSpan(text: p.next)]), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 13)),
                const SizedBox(height: 2),
                Text('${p.photos} ${p.photos == 1 ? 'photo' : 'photos'} · ${p.measurements} ${p.measurements == 1 ? 'reading' : 'readings'}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ]),
            ),
          ),
        ),
      );
}

/// One visual project: the conversation, the photos with ARO's marks, the next step, and everything it remembers.
class VisualWorkspaceScreen extends ConsumerStatefulWidget {
  final String? projectId;
  final VisionStart start;
  final String prefill;
  const VisualWorkspaceScreen({super.key, this.projectId, this.start = VisionStart.none, this.prefill = ''});

  @override
  ConsumerState<VisualWorkspaceScreen> createState() => _VisualWorkspaceScreenState();
}

class _VisualWorkspaceScreenState extends ConsumerState<VisualWorkspaceScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  late final _text = TextEditingController(text: widget.prefill);
  final _reading = TextEditingController();
  final _scroll = ScrollController();
  final _mic = GlobalKey<VoiceInputButtonState>();
  final List<VisualPicture> _pictures = [];
  String _taken = 'upload';
  late String? _id = widget.projectId;
  VisualProject? _project;
  bool _busy = false, _solved = false;
  String _say = '', _status = '', _message = '';
  VisualAsk? _pending, _retry;
  String? _photo, _beside, _mark;
  CancelToken? _cancel;

  VisualClient get _client => ref.read(visualClientProvider);

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 3, vsync: this);
    if (_id != null) _load();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (widget.start == VisionStart.camera) _pick(ImageSource.camera);
      if (widget.start == VisionStart.upload) _pick(ImageSource.gallery);
      if (widget.start == VisionStart.live) _talkLive(video: true);
    });
  }

  @override
  void dispose() {
    _cancel?.cancel();
    _tabs.dispose();
    _text.dispose();
    _reading.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _show(VisualProject p) => setState(() {
        _project = p;
        if (!p.photos.any((i) => i.id == _photo)) _photo = p.photos.lastOrNull?.id;
        if (!p.photos.any((i) => i.id == _beside)) _beside = null;
      });

  Future<void> _load() async {
    try {
      final p = await _client.get(_id!);
      if (!mounted) return;
      _show(p);
      _toEnd();
    } catch (e) {
      if (mounted) setState(() => _message = _words(e));
    }
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  Future<void> _ask(VisualAsk ask) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _pending = ask;
      _retry = null;
      _solved = false;
      _say = _message = '';
      _status = ask.pictures.isEmpty ? 'Thinking…' : 'Looking at your photo…';
    });
    _toEnd();
    final cancel = _cancel = CancelToken();
    try {
      await runWithTerms(context, ref, () async {
        await for (final e in _client.ask(ask, id: _id, cancel: cancel)) {
          if (!mounted) return;
          switch (e.type) {
            case 'status':
              setState(() => _status = e.text);
            case 'project':
              _id = e.text;
            case 'say':
              setState(() => _say += e.text);
              _toEnd();
            case 'result':
              if (ask.pictures.isNotEmpty) {
                _photo = e.project!.photos.lastOrNull?.id;
                _mark = null;
              }
              _show(e.project!);
              setState(() => _solved = e.suggestSolved && e.project!.card.status == 'active');
          }
        }
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _message = _words(e);
          if (e is! TermsRequiredException) _retry = ask;
        });
        // The photo may already be saved in the project.
        if (_id != null) _client.get(_id!).then((p) { if (mounted) _show(p); }).catchError((_) {});
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _pending = null;
          _status = '';
        });
        _toEnd();
      }
    }
  }

  String get _turn => const Uuid().v4();

  Future<void> _send() async {
    await _mic.currentState?.stop();
    final text = _text.text.trim();
    if (_busy || (text.isEmpty && _pictures.isEmpty)) return;
    final ask = VisualAsk(turnId: _turn, message: text, pictures: List.of(_pictures), taken: _taken);
    _text.clear();
    setState(_pictures.clear);
    await _ask(ask);
  }

  /// Goes on by voice in this project; what was said and seen is here afterwards.
  Future<void> _talkLive({bool video = false}) async {
    await _mic.currentState?.stop();
    if (!mounted) return;
    final id = await Navigator.of(context, rootNavigator: true).push<String>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => LiveScreen(projectId: _id, video: video)));
    if (id == null || !mounted) return;
    _id = id;
    await _load();
  }

  Future<void> _pick(ImageSource source) async {
    try {
      final picker = ImagePicker();
      final files = source == ImageSource.camera
          ? [await picker.pickImage(source: source, maxWidth: 1568, maxHeight: 1568, imageQuality: 88)]
          : await picker.pickMultiImage(maxWidth: 1568, maxHeight: 1568, imageQuality: 88);
      for (final f in files.nonNulls) {
        if (_pictures.length >= 4) {
          if (mounted) setState(() => _message = 'Four photos at most in one message.');
          break;
        }
        final bytes = await f.readAsBytes();
        final png = bytes.length > 3 && bytes[0] == 0x89 && bytes[1] == 0x50;
        final webp = bytes.length > 11 && String.fromCharCodes(bytes, 8, 12) == 'WEBP';
        if (!mounted) return;
        setState(() {
          _taken = source == ImageSource.camera ? 'camera' : 'upload';
          _pictures.add(VisualPicture(bytes, png ? 'image/png' : webp ? 'image/webp' : 'image/jpeg'));
        });
      }
    } catch (_) {
      if (mounted) setState(() => _message = source == ImageSource.camera ? 'The camera could not be opened. Allow it in your phone’s settings.' : 'Your photos could not be opened. Allow them in your phone’s settings.');
    }
  }

  /// Runs [action] and shows the project as it is afterwards.
  Future<void> _change(String action, Map<String, dynamic> payload) async {
    if (_busy) return;
    setState(() { _busy = true; _message = ''; });
    try {
      final r = await _client.call(action, payload);
      final p = r['visual'] is Map ? VisualProject.fromMap(Map<String, dynamic>.from(r['visual'] as Map)) : await _client.get(_id!);
      if (mounted) _show(p);
    } catch (e) {
      if (mounted) setState(() => _message = _words(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _report(String format) async {
    setState(() { _busy = true; _message = 'Writing the report…'; });
    try {
      final r = await _client.call('report', {'id': _id, 'format': format});
      final url = Uri.tryParse(r['url'] as String? ?? '');
      if (url != null) await launchUrl(url, mode: LaunchMode.externalApplication);
      if (mounted) setState(() => _message = ['The report is saved in your Library.', for (final n in (r['notes'] as List? ?? const [])) '$n'].join(' '));
    } catch (e) {
      if (mounted) setState(() => _message = _words(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _menu(String what) async {
    final p = _project!;
    final archived = p.card.status == 'archived', solved = p.card.status == 'solved';
    switch (what) {
      case 'pdf' || 'docx' || 'md':
        await _report(what);
      case 'rename':
        final name = TextEditingController(text: p.card.name);
        final text = await showDialog<String>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Name of this project'),
            content: TextField(controller: name, autofocus: true, maxLength: 120),
            actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(context, name.text.trim()), child: const Text('Save'))],
          ),
        );
        if (text != null && text.isNotEmpty) await _change('update', {'id': p.id, 'name': text});
      case 'solved':
        await _change('update', {'id': p.id, 'status': solved ? 'active' : 'solved'});
      case 'archive':
        await _change('update', {'id': p.id, 'status': archived ? 'active' : 'archived'});
      case 'export':
        try {
          final r = await _client.call('export', {'id': p.id});
          final saved = await FilePicker.platform.saveFile(fileName: '${p.card.name.replaceAll(RegExp(r'[^\w\- ]'), '')}.json', bytes: utf8.encode(const JsonEncoder.withIndent('  ').convert(r['visual'])));
          if (mounted && saved != null) setState(() => _message = 'Saved.');
        } catch (e) {
          if (mounted) setState(() => _message = _words(e));
        }
      case 'delete':
        if (!await confirmVisual(context, 'Delete "${p.card.name}"?', 'All its photos, readings and steps go too. This can’t be undone.')) return;
        try {
          await _client.call('delete', {'id': p.id, 'photos': true});
          if (mounted) Navigator.of(context).pop();
        } catch (e) {
          if (mounted) setState(() => _message = _words(e));
        }
    }
  }

  void _area(List<int> box, String? name) {
    if (name != null) {
      _change('mark_save', {'image_id': _photo, 'box': box, 'label': name, 'kind': 'box'});
      return;
    }
    _tabs.animateTo(0);
    final typed = _text.text.trim();
    _text.clear();
    _ask(VisualAsk(turnId: _turn, message: typed.isEmpty ? 'Look closer at this part. What is it, and is anything wrong with it?' : typed, focus: (_photo!, box)));
  }

  void _openPhoto(String id) {
    setState(() { _photo = id; _mark = null; });
    _tabs.animateTo(1);
  }

  @override
  Widget build(BuildContext context) {
    final p = _project;
    final wide = MediaQuery.sizeOf(context).width >= 900;
    final talk = _talk();
    Widget page(Widget child) => SingleChildScrollView(padding: const EdgeInsets.all(16), child: child);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(p?.card.name ?? 'New visual project', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
          if (p != null)
            Text(p.card.status == 'solved' ? 'Solved' : p.card.status == 'archived' ? 'Archived' : p.card.equipment.isEmpty ? 'In progress' : p.card.equipment,
                maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ]),
        actions: [
          if (p != null)
            PopupMenuButton<String>(
              key: const ValueKey('visual-menu'),
              tooltip: tr('Project menu'),
              enabled: !_busy,
              onSelected: _menu,
              itemBuilder: (_) => [
                const PopupMenuItem(value: 'pdf', child: Text('Report as PDF')),
                const PopupMenuItem(value: 'docx', child: Text('Report as Word')),
                const PopupMenuItem(value: 'md', child: Text('Report as text you can edit')),
                const PopupMenuItem(value: 'rename', child: Text('Rename')),
                PopupMenuItem(value: 'solved', child: Text(p.card.status == 'solved' ? 'Open again' : 'Mark as solved')),
                PopupMenuItem(value: 'archive', child: Text(p.card.status == 'archived' ? 'Take out of the archive' : 'Archive')),
                const PopupMenuItem(value: 'export', child: Text('Download everything (JSON)')),
                PopupMenuItem(value: 'delete', child: Text('Delete project', style: TextStyle(color: AppColors.error))),
              ],
            ),
        ],
        bottom: wide ? null : TabBar(controller: _tabs, tabs: [const Tab(text: 'Talk'), Tab(text: p == null || p.photos.isEmpty ? 'Photos' : 'Photos (${p.photos.length})'), const Tab(text: 'Memory')]),
      ),
      body: wide
          ? Row(children: [
              Expanded(child: talk),
              VerticalDivider(width: 1, color: AppColors.border),
              Expanded(child: page(Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [_photos(), const SizedBox(height: 20), Text('What ARO remembers', style: Theme.of(context).textTheme.titleMedium), _memory()]))),
            ])
          // Not swiped: a swipe on the photo belongs to it.
          : TabBarView(controller: _tabs, physics: const NeverScrollableScrollPhysics(), children: [talk, page(_photos()), page(_memory())]),
    );
  }

  Widget _talk() {
    final p = _project;
    final next = _pending == null ? p?.nextStep : null;
    return Column(children: [
      Expanded(
        // Not a lazy list: the end, where the work goes on, must be known to scroll there.
        child: SingleChildScrollView(controller: _scroll, padding: const EdgeInsets.fromLTRB(16, 12, 16, 12), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (p != null && p.cautions.isNotEmpty) _note(Icons.health_and_safety_outlined, p.cautions.join('\n'), AppColors.warning),
          if (p == null && _pending == null && _id == null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Column(children: [
                Text('Show ARO what you are working on', textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 6),
                Text('Take a photo or upload one, and say what you want to know or what is wrong.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
                const SizedBox(height: 10),
                Text(visualPhotoCare, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ]),
            ),
          if (p == null && _id != null && _pending == null && _message.isEmpty) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator())),
          for (final t in p?.turns ?? const <VisualTurn>[]) t.user ? _mine(t.text, [for (final id in t.imageIds) if (p!.photos.where((i) => i.id == id).firstOrNull case final photo?) _thumb(photo)]) : _answer(t.text, t.notes, turn: t),
          if (_pending != null) ...[
            _mine(_pending!.message, [for (final i in _pending!.pictures) ClipRRect(borderRadius: BorderRadius.circular(AppRadii.md), child: Image.memory(i.bytes, height: 96, fit: BoxFit.cover))]),
            _say.isEmpty ? Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(_status, style: TextStyle(color: AppColors.textMuted))) : _answer(_say, const []),
          ],
          if (next != null) _nextStep(next),
          if (_solved)
            _box(Row(children: [
              const Expanded(child: Text('Is the problem solved?')),
              TextButton(onPressed: () => setState(() => _solved = false), child: const Text('Not yet')),
              FilledButton(onPressed: _busy ? null : () { setState(() => _solved = false); _change('update', {'id': p!.id, 'status': 'solved'}); }, child: const Text('Yes, solved')),
            ])),
          if (_message.isNotEmpty)
            _box(Row(children: [
              Expanded(child: Text(_message)),
              if (_retry != null) TextButton(onPressed: _busy ? null : () => _ask(_retry!), child: const Text('Try again')),
            ])),
        ])),
      ),
      _composer(),
    ]);
  }

  Widget _box(Widget child, {Color? border}) => Container(
        margin: const EdgeInsets.only(top: 10),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.lg), border: Border.all(color: border ?? AppColors.border)),
        child: child,
      );

  Widget _note(IconData icon, String text, Color color) =>
      _box(Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Icon(icon, size: 20, color: color), const SizedBox(width: 10), Expanded(child: Text(text, style: const TextStyle(fontSize: 13)))]), border: color.withValues(alpha: 0.6));

  Widget _thumb(VisualPhoto p) => GestureDetector(
        onTap: () => _openPhoto(p.id),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(AppRadii.md),
          child: SizedBox(height: 96, width: (96 * p.aspect).clamp(54, 200), child: p.url == null ? ColoredBox(color: AppColors.surfaceRaised) : Image.network(p.url!, fit: BoxFit.cover, semanticLabel: tr('Photo ${p.n}'), errorBuilder: (_, __, ___) => ColoredBox(color: AppColors.surfaceRaised))),
        ),
      );

  Widget _mine(String text, List<Widget> pictures) => Align(
        alignment: Alignment.centerRight,
        child: Container(
          constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.8),
          margin: const EdgeInsets.symmetric(vertical: 8),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.lg)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            if (pictures.isNotEmpty) Padding(padding: EdgeInsets.only(bottom: text.isEmpty ? 0 : 8), child: Wrap(spacing: 8, runSpacing: 8, children: pictures)),
            if (text.isNotEmpty) Text(text, textDirection: directionOf(text), style: TextStyle(color: AppColors.textPrimary)),
            if (text.length > 20 && _pending?.message != text) ReadAloudButton(text: text),
          ]),
        ),
      );

  Widget _answer(String text, List<String> notes, {VisualTurn? turn}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Directionality(textDirection: directionOf(text), child: MarkdownBody(data: text, selectable: true, styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(p: TextStyle(color: AppColors.textPrimary, fontSize: 15, height: 1.4)))),
          if (turn != null) AnswerParts(turn: turn, project: _project!, onOpen: (m) { _openPhoto(m.imageId); setState(() => _mark = m.id); }),
          if (notes.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.only(left: 12),
              decoration: BoxDecoration(border: Border(left: BorderSide(color: AppColors.warning, width: 2))),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final n in notes) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(n, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)))]),
            ),
        ]),
      );

  Widget _nextStep(VisualRecord r) {
    void save() {
      final n = _reading.text.trim();
      if (double.tryParse(n.replaceAll(',', '.').replaceAll('−', '-')) == null) return;
      _reading.clear();
      FocusScope.of(context).unfocus();
      _ask(VisualAsk(turnId: _turn, message: '$n ${r.unit}'));
    }

    return Container(
      key: const ValueKey('next-step'),
      child: _box(
        Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Next step', style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600, fontSize: 13)),
          const SizedBox(height: 4),
          Text(r.text, style: TextStyle(color: AppColors.textPrimary)),
          if (r.expects.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text('You should read ${r.expects}${r.typical ? ' (typical, not from your device’s documents)' : ''}.', style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
          for (final s in r.safety)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Icon(Icons.health_and_safety_outlined, size: 18, color: AppColors.warning), const SizedBox(width: 8), Expanded(child: Text(s, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)))]),
            ),
          if (r.unit.isNotEmpty) ...[
            const SizedBox(height: 10),
            Row(children: [
              Expanded(
                child: TextField(
                  key: const ValueKey('reading'),
                  controller: _reading,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
                  decoration: InputDecoration(hintText: 'Reading in ${r.unit}', suffixText: r.unit, isDense: true),
                  onSubmitted: (_) => save(),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(onPressed: _busy ? null : save, child: const Text('Save reading')),
            ]),
          ],
        ]),
        border: AppColors.accentText.withValues(alpha: 0.45),
      ),
    );
  }

  Widget _composer() => SafeArea(
        top: false,
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
          decoration: BoxDecoration(border: Border(top: BorderSide(color: AppColors.border))),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (_pictures.isNotEmpty)
              SizedBox(
                height: 76,
                child: ListView(scrollDirection: Axis.horizontal, children: [
                  for (final (i, p) in _pictures.indexed)
                    Padding(
                      padding: const EdgeInsets.only(right: 8, bottom: 8),
                      child: Stack(children: [
                        ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(p.bytes, width: 68, height: 68, fit: BoxFit.cover)),
                        Positioned(
                          right: 2,
                          top: 2,
                          child: Semantics(
                            button: true,
                            label: 'Remove photo',
                            child: GestureDetector(
                              onTap: () => setState(() => _pictures.removeAt(i)),
                              child: Container(padding: const EdgeInsets.all(3), decoration: const BoxDecoration(color: Colors.black87, shape: BoxShape.circle), child: const Icon(Icons.close_rounded, size: 14, color: Colors.white)),
                            ),
                          ),
                        ),
                      ]),
                    ),
                ]),
              ),
            TextField(
              key: const ValueKey('vision-message'),
              controller: _text,
              minLines: 1,
              maxLines: 5,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(hintText: _project == null ? 'What do you want to know, or what is wrong?' : 'Ask, or tell ARO what you measured'),
            ),
            const SizedBox(height: 6),
            Row(children: [
              IconButton(tooltip: tr('Take a photo'), icon: Icon(Icons.photo_camera_outlined, color: AppColors.accentText), onPressed: () => _pick(ImageSource.camera)),
              IconButton(key: const ValueKey('open-live'), tooltip: tr('Live camera: show it and talk'), icon: Icon(Icons.videocam_outlined, color: AppColors.accentText), onPressed: _busy ? null : () => _talkLive(video: true)),
              IconButton(tooltip: tr('Upload photos'), icon: Icon(Icons.add_photo_alternate_outlined, color: AppColors.accentText), onPressed: () => _pick(ImageSource.gallery)),
              VoiceInputButton(key: _mic, controller: _text),
              IconButton(key: const ValueKey('workspace-talk'), tooltip: tr('Talk without the camera'), icon: Icon(Icons.graphic_eq_rounded, color: AppColors.accentText), onPressed: _busy ? null : _talkLive),
              const Spacer(),
              FilledButton.icon(key: const ValueKey('vision-send'), onPressed: _busy ? null : _send, icon: const Icon(Icons.send_rounded, size: 18), label: const Text('Send')),
            ]),
          ]),
        ),
      );

  Widget _photos() {
    final p = _project;
    if (p == null || p.photos.isEmpty) return Text('Your photos appear here, with ARO’s marks on them.', style: TextStyle(color: AppColors.textMuted));
    final photo = p.photos.where((i) => i.id == _photo).firstOrNull ?? p.photos.last;
    final other = p.photos.where((i) => i.id == _beside && i.id != photo.id).firstOrNull;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SizedBox(
        height: 62,
        child: ListView(scrollDirection: Axis.horizontal, children: [
          for (final i in p.photos)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: Semantics(
                button: true,
                selected: i.id == photo.id,
                label: 'Photo ${i.n}',
                child: GestureDetector(
                  onTap: () => setState(() { _photo = i.id; _mark = null; if (_beside == i.id) _beside = null; }),
                  child: Container(
                    width: 68,
                    decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), border: Border.all(color: i.id == photo.id ? AppColors.accentText : AppColors.border, width: 2)),
                    clipBehavior: Clip.antiAlias,
                    child: i.url == null ? Center(child: Text('${i.n}')) : Image.network(i.url!, fit: BoxFit.cover, excludeFromSemantics: true, errorBuilder: (_, __, ___) => Center(child: Text('${i.n}'))),
                  ),
                ),
              ),
            ),
        ]),
      ),
      const SizedBox(height: 12),
      AnnotatedPhoto(
        key: ValueKey(photo.id),
        photo: photo,
        marks: p.marksOn(photo.id),
        picked: _mark,
        busy: _busy,
        onPick: (m) => setState(() => _mark = m),
        onArea: _area,
        onVerdict: (m, status) {
          setState(() => _mark = null);
          _change(m.source == 'user' && status == 'rejected' ? 'mark_delete' : 'mark_save', {'id': m.id, 'status': status});
        },
      ),
      if (other != null) ...[const SizedBox(height: 10), Text('Photo ${other.n}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)), const SizedBox(height: 4), AnnotatedPhoto(key: ValueKey('beside-${other.id}'), photo: other, marks: p.marksOn(other.id))],
      const SizedBox(height: 10),
      Text('Photo ${photo.n}${photo.caption.isEmpty ? '' : ': ${photo.caption}'}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      if (photo.unsure.isNotEmpty) Text('Not clear: ${photo.unsure.take(3).join('; ')}', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
      const SizedBox(height: 8),
      Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        if (p.photos.length > 1)
          PopupMenuButton<String>(
            tooltip: tr('Compare with another photo'),
            onSelected: (id) => setState(() => _beside = id.isEmpty ? null : id),
            itemBuilder: (_) => [if (other != null) const PopupMenuItem(value: '', child: Text('No photo')), for (final i in p.photos) if (i.id != photo.id) PopupMenuItem(value: i.id, child: Text('Photo ${i.n}'))],
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
              child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.compare_rounded, size: 18, color: AppColors.accentText), const SizedBox(width: 6), Text(other == null ? 'Compare' : 'With photo ${other.n}', style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600))]),
            ),
          ),
        if (other != null)
          OutlinedButton(
            onPressed: _busy
                ? null
                : () {
                    _tabs.animateTo(0);
                    final two = [photo, other]..sort((a, b) => a.n.compareTo(b.n));
                    _ask(VisualAsk(turnId: _turn, message: 'What has changed between these photos?', compareWith: [for (final i in two) i.id]));
                  },
            child: const Text('Ask what changed'),
          ),
        GlassMoreButton(tooltip: tr('More for photo ${photo.n}'), enabled: !_busy, items: [
          GlassMenuItem('Delete photo', Icons.delete_outline_rounded, () async { if (await confirmVisual(context, 'Delete photo ${photo.n}?', 'Its marks and what ARO read in it go too.')) await _change('photo_delete', {'id': photo.id}); }, danger: true),
        ]),
      ]),
      if (_message.isNotEmpty) _box(Text(_message)),
    ]);
  }

  Widget _memory() {
    final p = _project;
    if (p == null) return Text('What you measure, see and decide is kept here.', style: TextStyle(color: AppColors.textMuted));
    return VisualMemoryView(
      project: p,
      busy: _busy,
      onPhoto: _openPhoto,
      onDelete: (r) => _change('record_delete', {'id': r.id}),
      onCorrect: (r, {text, value}) => _change('record_correct', {'visual_id': p.id, 'id': r.id, if (text != null) 'text': text, if (value != null) 'body': {'value': value}}),
    );
  }
}
