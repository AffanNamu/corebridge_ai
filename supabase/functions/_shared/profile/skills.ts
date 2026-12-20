// Application skills (platform stage 9, docs/ARO_SKILLS_PLATFORM.md section 9.8): reusable ways of working through an
// application in a browser task. Each is a method (instructions for the model); ARO's code keeps the safety rules
// (asking before a send, never sending twice, human checks and card fields to the user) whatever the skill says.

export type ApplicationSkillId = 'job-application' | 'funding-opportunity-application' | 'online-registration' | 'appointment-booking';

export interface ApplicationSkill {
  id: ApplicationSkillId;
  title: string;
  description: string;
  /** What the record is called ("Job application"). */
  noun: string;
  /** Extra steps for the model, after the shared ones. */
  steps: string[];
}

export const APPLICATION_SKILLS: ApplicationSkill[] = [
  {
    id: 'job-application',
    title: 'Job application',
    noun: 'Job application',
    description: 'Applies for a job: checks the requirements against your profile, prepares answers and your CV, fills in the form, and sends only after you approve.',
    steps: [
      'Read the job: title, employer, location, closing date and the requirements (must-have and nice-to-have).',
      'Compare the must-have requirements with the profile. If one is clearly not met, say so in finish and do not apply.',
      'Cover letters and "why this role" answers: build them only from the profile and the job advert. No claims the profile does not support.',
      'Upload the CV from the profile documents when the form asks for one.',
    ],
  },
  {
    id: 'funding-opportunity-application',
    title: 'Funding application',
    noun: 'Funding application',
    description: 'Applies for a grant, scholarship or fellowship: checks eligibility and the deadline, lists what is missing, fills in the form, and sends only after you approve.',
    steps: [
      'Read the call: funder, amount, deadline, who may apply (country, age, stage, field) and what must be attached.',
      'If the deadline has passed, it is closed: finish without applying. If it has not opened yet, it is upcoming: finish and say when it opens.',
      'Funders check every claim: use only facts from the profile and the user\'s answers. Never invent outputs, partners, budgets or results.',
      'Be wary of listings that ask for a fee to apply or for bank details up front: stop and tell the user.',
    ],
  },
  {
    id: 'online-registration',
    title: 'Online registration',
    noun: 'Registration',
    description: 'Signs you up on a website (an event, a course, a service), using only the details you allow, and sends only after you approve.',
    steps: [
      'Fill in only what the form needs. Leave optional marketing boxes unticked unless the user asked for them.',
      'Choosing a password or entering card details is for the user: ARO hands those fields to them.',
    ],
  },
  {
    id: 'appointment-booking',
    title: 'Appointment booking',
    noun: 'Booking',
    description: 'Books an appointment or a table: finds a time that fits what you asked, fills in your details, and books only after you approve.',
    steps: [
      'Find the times on offer and choose one that fits the user\'s request. If none fits, use ask_user with the closest options.',
      'Before the final booking button, make sure the date, time, place and number of people match the request.',
    ],
  },
];

/** The shared way of working, then the skill's own steps. */
export function skillPrompt(id: ApplicationSkillId): string {
  const s = APPLICATION_SKILLS.find((x) => x.id === id)!;
  return [
    `Skill: ${s.title}. Work in this order:`,
    '1. Check: is this opportunity real, open and suitable? Label it open, upcoming, closed or uncertain. Skip listings that look suspicious.',
    '2. Eligibility: compare what is asked with the profile. Label it likely_eligible or needs_checking. Nothing guarantees acceptance.',
    '3. Missing: when a required detail is not in the profile or the user\'s message, use ask_user. Never invent it.',
    '4. Fill in the form with the profile and the user\'s answers.',
    '5. Send: press the send button; ARO\'s code asks the user first.',
    '6. Verify: the task is done only when the site shows a confirmation; note any reference number.',
    '7. Finish with title, organisation, opportunity, eligibility and deadline (YYYY-MM-DD) when known.',
    ...s.steps.map((x) => `- ${x}`),
  ].join('\n');
}

export function isApplicationSkill(v: unknown): v is ApplicationSkillId {
  return typeof v === 'string' && APPLICATION_SKILLS.some((s) => s.id === v);
}

const JOB = /\b(job|position|vacanc(y|ies)|role|internship|graduate scheme|career|hiring|recruit\w*|cv|résumé|resume)\b/i;
const FUNDING = /\b(grant|grants|scholarship|bursary|fellowship|funding|fund|stipend|award|accelerator|incubator)\b/i;
const BOOKING = /\b(book|booking|appointment|reservation|reserve|table for|slot)\b/i;
const REGISTER = /\b(register|registration|sign me up|sign up|enrol+|enrollment|enrolment|rsvp)\b/i;

/** Which application skill a browser task message calls for, if any. */
export function detectSkill(text: string): ApplicationSkillId | null {
  const t = text.replace(/\bhttps?:\/\/\S+/gi, ' ');
  if (FUNDING.test(t)) return 'funding-opportunity-application';
  if (JOB.test(t) && /\bappl(y|ication)\b/i.test(t)) return 'job-application';
  if (BOOKING.test(t)) return 'appointment-booking';
  if (REGISTER.test(t)) return 'online-registration';
  if (JOB.test(t)) return 'job-application';
  return null;
}

/** "Use my profile" / "my details": the user asks for their profile, even without a skill. */
export const ASKS_FOR_PROFILE = /\b(my|from my) (profile|details|cv|résumé|resume)\b/i;
