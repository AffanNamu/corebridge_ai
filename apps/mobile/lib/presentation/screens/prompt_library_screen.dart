import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/draft_message_provider.dart';
import '../../core/providers/scaffold_key_provider.dart';
import '../../core/theme/app_theme.dart';
import '../widgets/glass.dart';

/// A prompt template. [blanks] in square brackets are for the user to fill in.
class PromptTemplate {
  final String id;
  final String title;
  final String description;
  final String category;
  final String text;
  final bool mine;
  const PromptTemplate(this.id, this.title, this.description, this.category, this.text, {this.mine = false});

  Map<String, dynamic> toMap() => {'id': id, 'title': title, 'category': category, 'text': text};

  static PromptTemplate? fromMap(Object? m) {
    if (m is! Map) return null;
    final title = m['title'], text = m['text'];
    if (title is! String || text is! String || title.trim().isEmpty || text.trim().isEmpty) return null;
    final id = m['id'] is String ? m['id'] as String : '${title.hashCode}';
    final category = m['category'] is String ? m['category'] as String : 'Mine';
    final firstLine = text.trim().split('\n').first;
    return PromptTemplate(id, title, firstLine.length > 120 ? '${firstLine.substring(0, 117)}…' : firstLine, category, text, mine: true);
  }
}

/// The user's own prompts, kept on their Firestore user document (field `savedPrompts`), so every device has them.
class PromptStore {
  final FirebaseFirestore? _firestore;
  PromptStore(this._firestore);

  Future<List<PromptTemplate>> load(String uid) async {
    final doc = await _firestore!.collection('users').doc(uid).get();
    final list = doc.data()?['savedPrompts'];
    return list is List ? list.map(PromptTemplate.fromMap).whereType<PromptTemplate>().toList() : const [];
  }

  Future<void> save(String uid, List<PromptTemplate> prompts) =>
      _firestore!.collection('users').doc(uid).set({'savedPrompts': prompts.map((p) => p.toMap()).toList()}, SetOptions(merge: true));
}

final promptStoreProvider = Provider<PromptStore>((ref) => PromptStore(ref.watch(firestoreProvider)));

const promptCategories = ['Writing', 'Code', 'Business', 'Marketing', 'Learning', 'Everyday'];

IconData promptCategoryIcon(String c) => switch (c) {
      'Writing' => Icons.edit_note_rounded,
      'Code' => Icons.code_rounded,
      'Business' => Icons.work_outline_rounded,
      'Marketing' => Icons.campaign_outlined,
      'Learning' => Icons.school_outlined,
      'Everyday' => Icons.wb_sunny_outlined,
      _ => Icons.bookmark_outline_rounded,
    };

/// Ready-made prompts. Written for anyone, anywhere: no place, currency or culture assumed.
const builtInPrompts = [
  PromptTemplate('w1', 'Blog post', 'A clear, well-structured article on any topic.', 'Writing',
      'Write a blog post about [topic] for [who it is for]. Use a short intro, 3–5 sections with headings, practical examples and a brief conclusion. Keep it about [length] words and the tone [friendly / professional].'),
  PromptTemplate('w2', 'Polish my writing', 'Fix grammar and make text clearer, keeping your voice.', 'Writing',
      'Improve this text: fix grammar and spelling, make it clearer and more concise, and keep my voice. Then list the main changes you made.\n\n[paste your text]'),
  PromptTemplate('w3', 'Professional email', 'A polite, to-the-point email for any situation.', 'Writing',
      'Write an email to [recipient] about [subject]. I want to [goal]. Keep it polite, clear and under 150 words, with a subject line.'),
  PromptTemplate('c1', 'Explain this code', 'What code does, line by line, in plain words.', 'Code',
      'Explain what this code does, step by step, in plain language. Point out anything risky or inefficient and suggest improvements.\n\n```\n[paste code]\n```'),
  PromptTemplate('c2', 'Find the bug', 'Diagnose an error and get a fix.', 'Code',
      'This code gives the error below. Find the cause, explain it briefly and show the corrected code.\n\nError:\n[paste error]\n\nCode:\n```\n[paste code]\n```'),
  PromptTemplate('c3', 'Write tests', 'Unit tests that cover normal and edge cases.', 'Code',
      'Write unit tests for this [language] code using [test framework]. Cover the normal cases, edge cases and error handling.\n\n```\n[paste code]\n```'),
  PromptTemplate('b1', 'Business plan outline', 'Market, model, costs and first steps.', 'Business',
      'Create a one-page business plan for [business idea] in [country or city]. Include: the problem, customers, offer, pricing, competitors, costs to start, how it makes money, risks, and the first 5 steps.'),
  PromptTemplate('b2', 'Meeting summary', 'Decisions, action items and owners from notes.', 'Business',
      'Summarise these meeting notes into: key decisions, action items (with owner and deadline), and open questions.\n\n[paste notes]'),
  PromptTemplate('b3', 'SWOT analysis', 'Strengths, weaknesses, opportunities, threats.', 'Business',
      'Do a SWOT analysis for [company or product]. Give 3–5 points for each, then the 3 most important actions it suggests.'),
  PromptTemplate('m1', 'Social media posts', 'Posts tailored to each platform.', 'Marketing',
      'Write 5 social media posts announcing [product or news] for [platform]. Audience: [who]. Vary the hooks, keep each within the platform\'s length, and suggest hashtags.'),
  PromptTemplate('m2', 'Product description', 'Benefit-led copy that sells.', 'Marketing',
      'Write a product description for [product]. Key features: [features]. Lead with benefits for [audience], keep it under 120 words, and end with a call to action.'),
  PromptTemplate('m3', 'Ad headlines', '10 short headlines to test.', 'Marketing',
      'Give me 10 ad headlines (under 40 characters each) for [product or offer], aimed at [audience]. Mix benefit, curiosity and urgency styles.'),
  PromptTemplate('l1', 'Explain like I\'m new', 'Any topic, simply, with an example.', 'Learning',
      'Explain [topic] to someone who is completely new to it. Use simple words, one everyday analogy and a short example. End with 3 questions to check my understanding.'),
  PromptTemplate('l2', 'Study plan', 'A week-by-week plan to learn a skill.', 'Learning',
      'Make a [number]-week study plan to learn [skill], with about [hours] hours a week. For each week give goals, free resources to use, and a small practice task.'),
  PromptTemplate('l3', 'Quiz me', 'Practice questions with answers.', 'Learning',
      'Quiz me on [topic] with 10 questions of increasing difficulty. Ask one at a time, wait for my answer, then tell me if I was right and why.'),
  PromptTemplate('e1', 'Plan a trip', 'A day-by-day plan within a budget.', 'Everyday',
      'Plan a [number]-day trip to [place] for [who is travelling], with a budget of about [amount and currency]. Give a day-by-day plan, where to stay, how to get around, and tips.'),
  PromptTemplate('e2', 'Meal plan', 'A week of meals and a shopping list.', 'Everyday',
      'Make a 7-day meal plan for [number] people. Preferences: [diet, foods you like or avoid]. Keep meals simple, and add a shopping list grouped by section.'),
  PromptTemplate('e3', 'Decide between options', 'Pros, cons and a recommendation.', 'Everyday',
      'Help me decide between [option A] and [option B]. What matters most to me: [priorities]. Compare them in a short table, then recommend one and explain why.'),
];

/// Prompt Library: ready-made prompts and the user's own. Tap one to read it; "Use in chat" puts it in the chat box
/// (with the first [blank] selected) without sending.
class PromptLibraryScreen extends ConsumerStatefulWidget {
  const PromptLibraryScreen({super.key});

  @override
  ConsumerState<PromptLibraryScreen> createState() => _PromptLibraryScreenState();
}

class _PromptLibraryScreenState extends ConsumerState<PromptLibraryScreen> {
  final _search = TextEditingController();
  String _query = '';
  String _category = 'All';
  List<PromptTemplate> _mine = const [];
  bool _mineLoaded = false;

  @override
  void initState() {
    super.initState();
    _loadMine();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  String? get _uid => ref.read(firebaseServiceProvider).currentUserId;

  void _toast(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 2)));

  Future<void> _loadMine() async {
    final uid = _uid;
    if (uid == null) return;
    try {
      final list = await ref.read(promptStoreProvider).load(uid);
      if (mounted) setState(() => _mine = list);
    } catch (e) {
      debugPrint('Prompt Library: loading saved prompts failed: $e');
    } finally {
      if (mounted) setState(() => _mineLoaded = true);
    }
  }

  Future<bool> _saveMine(List<PromptTemplate> list) async {
    final uid = _uid;
    if (uid == null) return false;
    final before = _mine;
    setState(() => _mine = list);
    try {
      await ref.read(promptStoreProvider).save(uid, list);
      return true;
    } catch (_) {
      if (mounted) {
        setState(() => _mine = before);
        _toast("Couldn't save. Check your connection and try again.");
      }
      return false;
    }
  }

  void _use(PromptTemplate p) {
    ref.read(composerPrefillProvider.notifier).state = p.text;
    ref.read(activeConversationIdProvider.notifier).state = null;
    context.go('/chat');
  }

  Future<void> _copy(PromptTemplate p) async {
    await Clipboard.setData(ClipboardData(text: p.text));
    if (mounted) _toast('Prompt copied');
  }

  Future<void> _edit({PromptTemplate? from}) async {
    final draft = await showPromptEditor(context, from: from);
    if (draft == null) return;
    final id = from != null && from.mine ? from.id : DateTime.now().microsecondsSinceEpoch.toString();
    final p = PromptTemplate.fromMap({'id': id, 'title': draft.title, 'category': draft.category, 'text': draft.text})!;
    final list = [for (final m in _mine) if (m.id != id) m];
    if (await _saveMine([p, ...list]) && mounted) {
      setState(() => _category = 'Mine');
      _toast(from != null && from.mine ? 'Prompt updated' : 'Saved to My prompts');
    }
  }

  void _delete(PromptTemplate p) => _saveMine(_mine.where((m) => m.id != p.id).toList());

  void _open(PromptTemplate p) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetContext) => _PromptSheet(
        prompt: p,
        onUse: () {
          Navigator.pop(sheetContext);
          _use(p);
        },
        onCopy: () => _copy(p),
        onSaveCopy: p.mine
            ? null
            : () {
                Navigator.pop(sheetContext);
                _edit(from: p);
              },
      ),
    );
  }

  List<PromptTemplate> get _shown {
    final q = _query.trim().toLowerCase();
    final all = [..._mine, ...builtInPrompts];
    return all.where((p) {
      final inCategory = _category == 'All' || (_category == 'Mine' ? p.mine : p.category == _category && !p.mine);
      return inCategory && (q.isEmpty || '${p.title} ${p.description} ${p.text}'.toLowerCase().contains(q));
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final shown = _shown;
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Stack(children: [
        const Positioned.fill(child: GlassBackground()),
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 960),
            child: CustomScrollView(
              physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
              slivers: [
                _header(),
                _controls(),
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(24, 22, 20, 12),
                    child: GlassSectionHeader(
                      title: _category == 'All' ? 'All prompts' : (_category == 'Mine' ? 'My prompts' : _category),
                      icon: _category == 'All' ? Icons.auto_awesome_outlined : promptCategoryIcon(_category),
                      count: shown.length,
                    ),
                  ),
                ),
                if (shown.isEmpty)
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.all(32),
                        child: Text(
                          _category == 'Mine' && _query.trim().isEmpty
                              ? (_mineLoaded ? 'No saved prompts yet. Tap New to write one, or save a copy of any prompt.' : 'Loading…')
                              : 'No results for "$_query"',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: AppColors.textMuted, fontSize: 15),
                        ),
                      ),
                    ),
                  )
                else
                  SliverPadding(
                    padding: const EdgeInsets.symmetric(horizontal: 20),
                    sliver: SliverGrid(
                      gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                        maxCrossAxisExtent: 460,
                        mainAxisExtent: 158,
                        crossAxisSpacing: 12,
                        mainAxisSpacing: 12,
                      ),
                      delegate: SliverChildBuilderDelegate(
                        (context, i) {
                          final p = shown[i];
                          return PromptCard(
                            key: ValueKey(p.id),
                            prompt: p,
                            onTap: () => _open(p),
                            onUse: () => _use(p),
                            menu: [
                              GlassMenuItem('Use in chat', Icons.send_rounded, () => _use(p)),
                              GlassMenuItem('Copy', Icons.copy_rounded, () => _copy(p)),
                              if (p.mine) GlassMenuItem('Edit', Icons.edit_outlined, () => _edit(from: p)),
                              if (!p.mine) GlassMenuItem('Save a copy', Icons.bookmark_add_outlined, () => _edit(from: p)),
                              if (p.mine) GlassMenuItem('Delete', Icons.delete_outline_rounded, () => _delete(p), danger: true),
                            ],
                          );
                        },
                        childCount: shown.length,
                      ),
                    ),
                  ),
                const SliverToBoxAdapter(child: SizedBox(height: 48)),
              ],
            ),
          ),
        ),
      ]),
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
                  tooltip: tr('Menu'),
                  onPressed: () => ref.read(scaffoldKeyProvider).currentState?.openDrawer(),
                ),
              ),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Prompt Library', style: TextStyle(color: AppColors.textPrimary, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: -0.8, height: 1.1)),
                  const SizedBox(height: 8),
                  Text('Ready-made prompts and your own. Fill in the [blanks] and send.',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.35)),
                ]),
              ),
              const SizedBox(width: 12),
              GradientPillButton(label: 'New', icon: Icons.add_rounded, onPressed: () => _edit()),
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
          GlassSearchField(controller: _search, hint: 'Search prompts…', onChanged: (v) => setState(() => _query = v)),
          const SizedBox(height: 14),
          SizedBox(
            height: 42,
            child: ListView(scrollDirection: Axis.horizontal, children: [
              for (final c in ['All', 'Mine', ...promptCategories])
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: GlassChip(
                    label: c == 'Mine' ? 'My prompts' : c,
                    icon: c == 'All' ? Icons.apps_rounded : promptCategoryIcon(c),
                    selected: _category == c,
                    onTap: () => setState(() => _category = c),
                  ),
                ),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// One prompt: category tile, title, a two-line description, and Use / •••.
class PromptCard extends StatelessWidget {
  final PromptTemplate prompt;
  final VoidCallback onTap;
  final VoidCallback onUse;
  final List<GlassMenuItem> menu;
  const PromptCard({super.key, required this.prompt, required this.onTap, required this.onUse, required this.menu});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(16, 14, 10, 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          GlassIconTile(promptCategoryIcon(prompt.mine ? 'Mine' : prompt.category), size: 40),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(prompt.title,
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
              Text(prompt.mine ? 'My prompt · ${prompt.category}' : prompt.category,
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
            ]),
          ),
          GlassMoreButton(items: menu),
        ]),
        const SizedBox(height: 10),
        Expanded(
          child: Text(prompt.description,
              maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 14, height: 1.35)),
        ),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: onUse,
            icon: const Icon(Icons.send_rounded, size: 16),
            label: const Text('Use in chat'),
            style: TextButton.styleFrom(foregroundColor: AppColors.accentText, visualDensity: VisualDensity.compact),
          ),
        ),
      ]),
    );
  }
}

class _PromptSheet extends StatelessWidget {
  final PromptTemplate prompt;
  final VoidCallback onUse;
  final VoidCallback onCopy;
  final VoidCallback? onSaveCopy;
  const _PromptSheet({required this.prompt, required this.onUse, required this.onCopy, this.onSaveCopy});

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
      decoration: BoxDecoration(
        color: AppColors.isDark ? AppColors.surfaceRaised : Colors.white,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 10, 20, 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)))),
            const SizedBox(height: 14),
            Row(children: [
              GlassIconTile(promptCategoryIcon(prompt.mine ? 'Mine' : prompt.category), size: 40),
              const SizedBox(width: 12),
              Expanded(child: Text(prompt.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w800))),
              IconButton(tooltip: tr('Copy'), onPressed: onCopy, icon: Icon(Icons.copy_rounded, color: AppColors.textSecondary, size: 20)),
            ]),
            const SizedBox(height: 14),
            Flexible(
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: Glass.tint.withValues(alpha: 0.5), borderRadius: BorderRadius.circular(16)),
                child: SingleChildScrollView(
                  child: SelectableText(prompt.text, style: TextStyle(color: AppColors.textPrimary, fontSize: 15, height: 1.45)),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Text('Words in [brackets] are blanks for you to fill in.', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
            const SizedBox(height: 16),
            Row(children: [
              if (onSaveCopy != null) ...[
                Expanded(
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                    onPressed: onSaveCopy,
                    icon: const Icon(Icons.bookmark_add_outlined, size: 18),
                    label: const Text('Save a copy'),
                  ),
                ),
                const SizedBox(width: 12),
              ],
              Expanded(
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                  onPressed: onUse,
                  icon: const Icon(Icons.send_rounded, size: 18),
                  label: const Text('Use in chat'),
                ),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

typedef PromptDraft = ({String title, String category, String text});

/// Write a prompt, or edit/copy [from]. Returns null when cancelled.
Future<PromptDraft?> showPromptEditor(BuildContext context, {PromptTemplate? from}) => showModalBottomSheet<PromptDraft>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _PromptEditor(from: from),
    );

class _PromptEditor extends StatefulWidget {
  final PromptTemplate? from;
  const _PromptEditor({this.from});

  @override
  State<_PromptEditor> createState() => _PromptEditorState();
}

class _PromptEditorState extends State<_PromptEditor> {
  late final _title = TextEditingController(text: widget.from?.title ?? '');
  late final _text = TextEditingController(text: widget.from?.text ?? '');
  late String _category = promptCategories.contains(widget.from?.category) ? widget.from!.category : 'Everyday';

  @override
  void dispose() {
    _title.dispose();
    _text.dispose();
    super.dispose();
  }

  bool get _ready => _title.text.trim().isNotEmpty && _text.text.trim().isNotEmpty;

  InputDecoration _field(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: TextStyle(color: AppColors.textMuted),
        filled: true,
        fillColor: Glass.fill,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.border)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.border)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.accentText)),
      );

  @override
  Widget build(BuildContext context) {
    final editing = widget.from?.mine == true;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: Container(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.9),
        decoration: BoxDecoration(
          color: AppColors.isDark ? AppColors.surfaceRaised : Colors.white,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
        ),
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 10, 20, 16),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)))),
              const SizedBox(height: 14),
              Text(editing ? 'Edit prompt' : 'New prompt', style: TextStyle(color: AppColors.textPrimary, fontSize: 22, fontWeight: FontWeight.w800)),
              const SizedBox(height: 16),
              TextField(
                controller: _title,
                autofocus: widget.from == null,
                maxLength: 80,
                style: TextStyle(color: AppColors.textPrimary),
                decoration: _field('Name, e.g. Weekly report'),
                onChanged: (_) => setState(() {}),
              ),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final c in promptCategories)
                  ChoiceChip(
                    avatar: Icon(promptCategoryIcon(c), size: 18, color: _category == c ? AppColors.accentText : AppColors.textSecondary),
                    label: Text(c),
                    selected: _category == c,
                    showCheckmark: false,
                    onSelected: (_) => setState(() => _category = c),
                  ),
              ]),
              const SizedBox(height: 16),
              TextField(
                controller: _text,
                minLines: 6,
                maxLines: 14,
                maxLength: 4000,
                style: TextStyle(color: AppColors.textPrimary, fontSize: 15, height: 1.45),
                decoration: _field('The prompt. Put [blanks] in square brackets.'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                    onPressed: () => Navigator.pop(context),
                    child: const Text('Cancel'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                    onPressed: _ready ? () => Navigator.pop(context, (title: _title.text.trim(), category: _category, text: _text.text.trim())) : null,
                    child: const Text('Save'),
                  ),
                ),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}
