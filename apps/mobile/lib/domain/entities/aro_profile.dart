// The user's profile for applications and their Applications list (platform stage 9). The profile is kept as the
// server's own JSON shape (supabase/functions/_shared/profile/profile.ts checks it); these helpers read and edit it.

/// The parts of a profile, in the order the consent card lists them.
const profilePartNames = ['name', 'contact', 'location', 'headline', 'links', 'education', 'work', 'skills', 'languages', 'answers', 'documents'];

/// The profile and the version it was read at (sent back on save, so two devices can't overwrite each other unseen).
class AroProfile {
  final Map<String, dynamic> data;
  final int version;
  final DateTime? updatedAt;
  const AroProfile({required this.data, required this.version, this.updatedAt});

  factory AroProfile.fromMap(Map<String, dynamic> m) => AroProfile(
        data: Map<String, dynamic>.from((m['profile'] as Map?) ?? const {}),
        version: (m['version'] as num?)?.toInt() ?? 0,
        updatedAt: DateTime.tryParse('${m['updated_at'] ?? ''}'),
      );

  bool get isEmpty => data.isEmpty;

  String text(String key) => (data[key] as String?) ?? '';
  String nested(String key, String field) => ((data[key] as Map?)?[field] as String?) ?? '';
  List<Map<String, dynamic>> rows(String key) => [for (final r in (data[key] as List? ?? const [])) Map<String, dynamic>.from(r as Map)];
  List<String> strings(String key) => [for (final s in (data[key] as List? ?? const [])) '$s'];
}

/// What an application task did. "submitted" only when the site confirmed it.
class AroApplication {
  final String id;
  final String? jobId;
  final String? assetId;
  final String skill;
  final String title;
  final String? organisation;
  final String? url;
  final String opportunity;
  final String eligibility;
  final String status;
  final String? reference;
  final String? deadline;
  final String? notes;
  final DateTime? createdAt;

  const AroApplication({
    required this.id,
    this.jobId,
    this.assetId,
    required this.skill,
    required this.title,
    this.organisation,
    this.url,
    this.opportunity = 'uncertain',
    this.eligibility = 'needs_checking',
    required this.status,
    this.reference,
    this.deadline,
    this.notes,
    this.createdAt,
  });

  factory AroApplication.fromMap(Map<String, dynamic> m) => AroApplication(
        id: m['id'] as String,
        jobId: m['job_id'] as String?,
        assetId: m['asset_id'] as String?,
        skill: (m['skill'] as String?) ?? 'job-application',
        title: (m['title'] as String?) ?? 'Application',
        organisation: m['organisation'] as String?,
        url: m['url'] as String?,
        opportunity: (m['opportunity'] as String?) ?? 'uncertain',
        eligibility: (m['eligibility'] as String?) ?? 'needs_checking',
        status: (m['status'] as String?) ?? 'unknown',
        reference: m['reference'] as String?,
        deadline: m['deadline'] as String?,
        notes: m['notes'] as String?,
        createdAt: DateTime.tryParse('${m['created_at'] ?? ''}'),
      );
}

String applicationSkillLabel(String skill) => switch (skill) {
      'job-application' => 'Job application',
      'funding-opportunity-application' => 'Funding application',
      'online-registration' => 'Registration',
      'appointment-booking' => 'Booking',
      _ => 'Application',
    };

String applicationStatusLabel(String status) => switch (status) {
      'submitted' => 'Sent, confirmed by the site',
      'unknown' => 'Sent? The site showed no confirmation',
      'not_submitted' => 'Not sent',
      'failed' => "Didn't finish",
      'withdrawn' => 'Withdrawn',
      _ => status,
    };

String opportunityLabel(String o) => switch (o) {
      'open' => 'Open',
      'upcoming' => 'Not open yet',
      'closed' => 'Closed',
      _ => 'Not sure it is open',
    };
