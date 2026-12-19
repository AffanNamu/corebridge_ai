import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/di/providers.dart';
import '../../core/providers/scaffold_key_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/app_file_entity.dart';
import '../widgets/glass.dart';

enum FileFilter { all, docs, images, code, data }

/// File kinds by extension, sizes and dates (pure, for tests).
class FileKinds {
  FileKinds._();

  static const _docs = {'pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt', 'epub', 'ppt', 'pptx', 'odp'};
  static const _images = {'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'heic', 'bmp'};
  static const _code = {'py', 'js', 'jsx', 'ts', 'tsx', 'json', 'html', 'css', 'dart', 'java', 'kt', 'swift', 'go', 'rs', 'c', 'cpp', 'h', 'sh', 'yaml', 'yml', 'sql'};
  static const _data = {'xls', 'xlsx', 'csv', 'tsv', 'ods', 'parquet'};

  static String ext(String name) => name.contains('.') ? name.split('.').last.toLowerCase() : '';

  static FileFilter kind(String name) {
    final e = ext(name);
    if (_docs.contains(e)) return FileFilter.docs;
    if (_images.contains(e)) return FileFilter.images;
    if (_code.contains(e)) return FileFilter.code;
    if (_data.contains(e)) return FileFilter.data;
    return FileFilter.all;
  }

  static bool matches(FileFilter f, String name) => f == FileFilter.all || kind(name) == f;

  static IconData icon(String name) => switch (kind(name)) {
        FileFilter.docs => ext(name) == 'pdf' ? Icons.picture_as_pdf_outlined : Icons.description_outlined,
        FileFilter.images => Icons.image_outlined,
        FileFilter.code => Icons.code_rounded,
        FileFilter.data => Icons.table_chart_outlined,
        FileFilter.all => Icons.insert_drive_file_outlined,
      };

  static String size(int bytes) {
    if (bytes < 1024) return '$bytes B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(bytes < 10 * 1024 ? 1 : 0)} KB';
    if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
  }

  static String date(DateTime dt, {DateTime? now}) {
    final n = now ?? DateTime.now();
    if (dt.year == n.year && dt.month == n.month && dt.day == n.day) return DateFormat.jm().format(dt);
    if (dt.year == n.year) return DateFormat.MMMd().format(dt);
    return DateFormat.yMMMd().format(dt);
  }
}

/// Files: everything uploaded (here or in chat), searchable and filtered by kind. Tap opens a file; the ••• menu opens,
/// copies a link or deletes it.
class FilesScreen extends ConsumerStatefulWidget {
  const FilesScreen({super.key});

  @override
  ConsumerState<FilesScreen> createState() => _FilesScreenState();
}

class _FilesScreenState extends ConsumerState<FilesScreen> {
  final _search = TextEditingController();
  String _query = '';
  FileFilter _filter = FileFilter.all;
  bool _uploading = false;
  Stream<List<AppFileEntity>>? _stream;
  String? _streamOwner;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _toast(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 2)));

  Future<void> _upload() async {
    final ownerId = ref.read(firebaseServiceProvider).currentUserId;
    if (ownerId == null || _uploading) return;
    final picked = await FilePicker.platform.pickFiles(withData: true, allowMultiple: true);
    if (picked == null || picked.files.isEmpty) return;
    setState(() => _uploading = true);
    var saved = 0;
    for (final f in picked.files) {
      if (f.bytes == null) continue;
      final r = await ref.read(fileRepositoryProvider).uploadFile(ownerId: ownerId, fileName: f.name, bytes: f.bytes!);
      if (r.isSuccess) saved++;
    }
    if (!mounted) return;
    setState(() => _uploading = false);
    final failed = picked.files.length - saved;
    _toast(failed == 0 ? (saved == 1 ? 'File uploaded' : '$saved files uploaded') : "$failed file${failed == 1 ? '' : 's'} couldn't be uploaded. Try again.");
  }

  Future<String?> _link(AppFileEntity f) async {
    final r = await ref.read(fileRepositoryProvider).getSignedUrl(f.storagePath);
    if (r.data == null && mounted) _toast("Couldn't get the file. Check your connection and try again.");
    return r.data;
  }

  Future<void> _open(AppFileEntity f) async {
    final url = await _link(f);
    if (url == null) return;
    final ok = await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    if (!ok && mounted) _toast("Couldn't open it on this device.");
  }

  Future<void> _copyLink(AppFileEntity f) async {
    final url = await _link(f);
    if (url == null) return;
    await Clipboard.setData(ClipboardData(text: url));
    if (mounted) _toast('Link copied (it works for a limited time)');
  }

  void _confirmDelete(AppFileEntity f) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: const Text('Delete file?'),
        content: Text('"${f.name}" will be permanently deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () async {
              Navigator.pop(dialogContext);
              final r = await ref.read(fileRepositoryProvider).deleteFile(f.id, f.storagePath);
              if (mounted && !r.isSuccess) _toast("Couldn't delete it. Check your connection and try again.");
            },
            child: Text('Delete', style: TextStyle(color: AppColors.error)),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ownerId = ref.watch(firebaseServiceProvider).currentUserId;
    if (ownerId == null) {
      return Scaffold(
        backgroundColor: AppColors.canvas,
        body: Center(child: Text('Not signed in.', style: TextStyle(color: AppColors.textPrimary))),
      );
    }
    if (_streamOwner != ownerId) {
      _streamOwner = ownerId;
      _stream = ref.read(fileRepositoryProvider).watchFiles(ownerId);
    }
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Stack(children: [
        const Positioned.fill(child: GlassBackground()),
        StreamBuilder<List<AppFileEntity>>(
          stream: _stream,
          builder: (context, snapshot) {
            if (snapshot.hasError) return _page([_message('Could not load files: ${snapshot.error}', error: true)]);
            if (!snapshot.hasData) {
              return _page([SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator(color: AppColors.accentText)))]);
            }
            final all = snapshot.data!;
            if (all.isEmpty) return _page([SliverFillRemaining(hasScrollBody: false, child: _empty())], controls: false);
            final q = _query.trim().toLowerCase();
            final shown = all.where((f) => FileKinds.matches(_filter, f.name) && (q.isEmpty || f.name.toLowerCase().contains(q))).toList();
            final total = all.fold<int>(0, (s, f) => s + f.sizeBytes);
            return _page([
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(24, 22, 20, 12),
                  child: GlassSectionHeader(title: '${all.length} files · ${FileKinds.size(total)}', icon: Icons.cloud_done_outlined, count: shown.length),
                ),
              ),
              if (shown.isEmpty)
                _message(q.isEmpty ? 'No files of this kind yet.' : 'No results for "$_query"')
              else
                SliverPadding(
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  sliver: SliverList.separated(
                    itemCount: shown.length,
                    separatorBuilder: (_, __) => const SizedBox(height: 12),
                    itemBuilder: (_, i) {
                      final f = shown[i];
                      return FileCard(
                        key: ValueKey(f.id),
                        file: f,
                        onTap: () => _open(f),
                        onCopyLink: () => _copyLink(f),
                        onDelete: () => _confirmDelete(f),
                      );
                    },
                  ),
                ),
            ]);
          },
        ),
      ]),
    );
  }

  Widget _page(List<Widget> content, {bool controls = true}) {
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 820),
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
          slivers: [
            _header(),
            if (controls) _controls(),
            ...content,
            const SliverToBoxAdapter(child: SizedBox(height: 48)),
          ],
        ),
      ),
    );
  }

  Widget _header() {
    final narrow = MediaQuery.of(context).size.width < 900;
    return SliverToBoxAdapter(
      child: SafeArea(
        bottom: false,
        child: Padding(
          padding: EdgeInsets.fromLTRB(20, narrow ? 4 : 32, 20, 20),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (narrow)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: IconButton(
                  style: IconButton.styleFrom(backgroundColor: Glass.fill, side: BorderSide(color: Glass.edge)),
                  icon: Icon(Icons.menu_rounded, color: AppColors.textPrimary),
                  tooltip: 'Menu',
                  onPressed: () => ref.read(scaffoldKeyProvider).currentState?.openDrawer(),
                ),
              ),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Files', style: TextStyle(color: AppColors.textPrimary, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: -0.8, height: 1.1)),
                  const SizedBox(height: 8),
                  Text('Everything you upload, here or in chat.', style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.35)),
                ]),
              ),
              const SizedBox(width: 12),
              _uploading
                  ? Padding(
                      padding: const EdgeInsets.all(12),
                      child: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.accentText)),
                    )
                  : GradientPillButton(label: 'Upload', icon: Icons.upload_rounded, onPressed: _upload),
            ]),
          ]),
        ),
      ),
    );
  }

  Widget _controls() {
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
        child: Column(children: [
          GlassSearchField(controller: _search, hint: 'Search files…', onChanged: (v) => setState(() => _query = v)),
          const SizedBox(height: 14),
          // Five kinds don't fit one row on a phone, so they scroll sideways as chips.
          SizedBox(
            height: 42,
            child: ListView(scrollDirection: Axis.horizontal, children: [
              for (final (f, label, icon) in const [
                (FileFilter.all, 'All', Icons.apps_rounded),
                (FileFilter.docs, 'Documents', Icons.description_outlined),
                (FileFilter.images, 'Images', Icons.image_outlined),
                (FileFilter.code, 'Code', Icons.code_rounded),
                (FileFilter.data, 'Data', Icons.table_chart_outlined),
              ])
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: GlassChip(label: label, icon: icon, selected: _filter == f, onTap: () => setState(() => _filter = f)),
                ),
            ]),
          ),
        ]),
      ),
    );
  }

  Widget _message(String text, {bool error = false}) => SliverFillRemaining(
        hasScrollBody: false,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: error ? AppColors.error : AppColors.textMuted, fontSize: 15)),
          ),
        ),
      );

  Widget _empty() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const GlassIconTile(Icons.cloud_upload_outlined, size: 84),
          const SizedBox(height: 22),
          Text('No files yet', style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          Text(
            'Upload documents, images or data, or attach them in chat. They are kept here so ARO can use them again.',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.4),
          ),
          const SizedBox(height: 24),
          GradientPillButton(label: 'Upload files', icon: Icons.upload_rounded, onPressed: _upload),
        ]),
      ),
    );
  }
}

/// One uploaded file: kind tile, name, kind · size · date, and the ••• menu.
class FileCard extends StatelessWidget {
  final AppFileEntity file;
  final VoidCallback onTap;
  final VoidCallback onCopyLink;
  final VoidCallback onDelete;
  const FileCard({super.key, required this.file, required this.onTap, required this.onCopyLink, required this.onDelete});

  @override
  Widget build(BuildContext context) {
    final ext = FileKinds.ext(file.name).toUpperCase();
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(16, 14, 10, 14),
      child: Row(children: [
        GlassIconTile(FileKinds.icon(file.name)),
        const SizedBox(width: 14),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(file.name,
                maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w600, height: 1.25)),
            const SizedBox(height: 4),
            Text([if (ext.isNotEmpty) ext, FileKinds.size(file.sizeBytes), FileKinds.date(file.createdAt)].join(' · '),
                maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 13.5)),
          ]),
        ),
        const SizedBox(width: 8),
        GlassMoreButton(items: [
          GlassMenuItem('Open', Icons.open_in_new_rounded, onTap),
          GlassMenuItem('Copy link', Icons.link_rounded, onCopyLink),
          GlassMenuItem('Delete', Icons.delete_outline_rounded, onDelete, danger: true),
        ]),
      ]),
    );
  }
}
