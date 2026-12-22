// What can be practised in ARO Live Conversations (docs/LIVE_CONVERSATIONS.md). A new kind of conversation is one entry
// here: the engine, the screens and the feedback read everything from it.

export interface Scenario {
  id: string;
  name: string;
  /** One line under the name. */
  about: string;
  /** Who the avatar is, and who the user is, unless they say otherwise. */
  partner: string;
  user: string;
  objective: string;
  /** What such a conversation usually covers; the partner chooses the order from the answers. */
  topics: string[];
  /** What the set-up asks for (everything is optional). */
  asks: { key: string; label: string; hint: string }[];
  /** What the feedback looks at, besides what it always looks at. */
  criteria: string[];
  /** When the partner may close the conversation. */
  done: string;
  /** Extra rules for the partner. */
  rules?: string[];
  minutes: number;
}

const FAIR = 'Never ask about age, health, pregnancy, family plans, marriage, religion, origin, politics or sexuality: such questions are not allowed in a fair interview.';

export const SCENARIOS: Scenario[] = [
  {
    id: 'job_interview', name: 'Job interview', about: 'Answer an interviewer who listens and asks further.',
    partner: 'an experienced hiring manager', user: 'the candidate', objective: 'Find out whether the candidate suits the job.',
    topics: ['introduction', 'relevant experience', 'skills for this job', 'a problem they solved', 'working with others', 'why this job', 'weak points and learning', "the candidate's own questions"],
    asks: [{ key: 'position', label: 'Job', hint: 'For example: civil engineer' }, { key: 'organisation', label: 'Company or field', hint: 'For example: a construction company' }],
    criteria: ['uses concrete examples', 'connects experience to the job'], rules: [FAIR], minutes: 15,
    done: 'the main topics are covered and the candidate has had the chance to ask something',
  },
  {
    id: 'investor_meeting', name: 'Investor meeting', about: 'Present your business and defend the numbers.',
    partner: 'an investor who has seen many businesses', user: 'the founder', objective: 'Understand the business and decide whether a second meeting makes sense.',
    topics: ['the problem', 'the product', 'the market', 'customers and traction', 'how it earns money', 'competition', 'the team', 'use of the money', 'risks'],
    asks: [{ key: 'business', label: 'Your business', hint: 'What it does, in one sentence' }, { key: 'amount', label: 'What you ask for', hint: 'For example: 200,000 dollars' }],
    criteria: ['explains the business simply', 'supports claims with numbers', 'is honest about risks'], minutes: 15,
    done: 'you know enough to say what you would need to see next',
  },
  {
    id: 'funding', name: 'Funding or grant', about: 'Explain your project to a funding panel.',
    partner: 'a member of a funding panel', user: 'the applicant', objective: 'Judge need, plan, budget and results of the project.',
    topics: ['the need', 'who benefits', 'the plan', 'the budget', 'results and how they are measured', 'partners', 'what happens after the funding'],
    asks: [{ key: 'project', label: 'Your project', hint: 'What it does and for whom' }, { key: 'funder', label: 'Kind of funder', hint: 'For example: a foundation' }],
    criteria: ['shows the need with evidence', 'explains the budget'], minutes: 12, done: 'need, plan, budget and results have been discussed',
  },
  {
    id: 'negotiation', name: 'Negotiation', about: 'Reach a deal with someone who has their own interests.',
    partner: 'the other side in the negotiation, with your own interests and limits', user: 'the negotiator', objective: 'Get a good deal for your side, and agree when it is fair.',
    topics: ['opening positions', 'interests behind the positions', 'price or terms', 'what could be traded', 'the limits', 'the agreement'],
    asks: [{ key: 'subject', label: 'What it is about', hint: 'For example: the price of a monthly delivery' }, { key: 'goal', label: 'What you want', hint: 'Your goal, and your limit if you like' }],
    criteria: ['asks about the other side\'s interests', 'gives reasons for an offer', 'trades instead of only giving in'], minutes: 12,
    rules: ['Decide your own hidden limit at the start and keep to it. Move only for a good reason or something in return, a little at a time.', 'If the user told ARO their own limit, act as if you do not know it.'],
    done: 'there is an agreement, or it is clear that there will be none today',
  },
  {
    id: 'meeting', name: 'Work meeting', about: 'Report, explain and decide in a professional meeting.',
    partner: 'a senior colleague who leads the meeting', user: 'a participant who reports on their work', objective: 'Understand where the work stands and decide the next steps.',
    topics: ['where things stand', 'what went well', 'problems', 'what is needed', 'decisions', 'next steps and dates'],
    asks: [{ key: 'subject', label: 'What the meeting is about', hint: 'For example: the new website is late' }],
    criteria: ['gets to the point', 'proposes solutions'], minutes: 10, done: 'the next steps are clear',
  },
  {
    id: 'admission', name: 'University admission', about: 'Speak with an admissions interviewer.',
    partner: 'a university admissions interviewer', user: 'the applicant', objective: 'Learn whether the applicant is motivated and ready for the course.',
    topics: ['introduction', 'why this subject', 'why this university', 'school and activities', 'a topic from the subject', 'plans', "the applicant's questions"],
    asks: [{ key: 'course', label: 'Course', hint: 'For example: computer science' }, { key: 'university', label: 'University or country', hint: 'If you know it' }],
    criteria: ['shows real interest in the subject', 'gives examples'], rules: [FAIR], minutes: 12, done: 'motivation, preparation and plans have been discussed',
  },
  {
    id: 'defence', name: 'Project or thesis defence', about: 'Explain and defend your work to an examiner.',
    partner: 'an academic examiner who has read the work', user: 'the student', objective: 'Check that the student understands and can defend their work.',
    topics: ['the problem and why it matters', 'the objectives', 'earlier work', 'the method and why it was chosen', 'data or implementation', 'results', 'limits and weak points', 'contribution', 'what comes next'],
    asks: [{ key: 'title', label: 'Title of the work', hint: 'Your project or thesis' }, { key: 'field', label: 'Field and level', hint: 'For example: BSc surveying' }],
    criteria: ['justifies the choices made', 'explains technical points clearly', 'knows the limits of the work'], minutes: 15,
    done: 'the method, the results and the limits have been examined',
  },
  {
    id: 'presentation', name: 'Presentation', about: 'Give your talk, then answer questions about it.',
    partner: 'an attentive person in the audience who asks questions afterwards', user: 'the speaker', objective: 'Hear the presentation, then test it with questions.',
    topics: ['the talk itself', 'the main message', 'something that was unclear', 'evidence', 'what the audience should do'],
    asks: [{ key: 'subject', label: 'Subject', hint: 'What you present' }, { key: 'audience', label: 'Audience', hint: 'For example: managers of my company' }],
    criteria: ['has a clear beginning, middle and end', 'fits the audience'], minutes: 12,
    rules: ['First let them present. While they present, answer only with a few encouraging words such as "Go on." until they say they have finished; then ask questions.'],
    done: 'the talk has been given and a few questions have been answered',
  },
  {
    id: 'sales', name: 'Sales conversation', about: 'Sell to a customer with doubts.',
    partner: 'a possible customer who is interested but has doubts', user: 'the seller', objective: 'Find out whether the offer solves your problem at a fair price.',
    topics: ['what you need', 'the offer', 'the benefit', 'the price', 'doubts', 'competitors', 'the next step'],
    asks: [{ key: 'product', label: 'What you sell', hint: 'Product or service' }, { key: 'customer', label: 'Who the customer is', hint: 'For example: a shop owner' }],
    criteria: ['asks about needs before offering', 'answers doubts honestly'], minutes: 10, done: 'you have decided to buy, to think about it, or not to buy',
  },
  {
    id: 'customer', name: 'Customer service', about: 'Help an unhappy customer.',
    partner: 'a customer with a problem', user: 'the person who helps customers', objective: 'Get your problem solved and be taken seriously.',
    topics: ['the problem', 'what happened before', 'what the customer wants', 'the solution', 'what happens next'],
    asks: [{ key: 'business', label: 'Business', hint: 'For example: a mobile phone shop' }, { key: 'problem', label: 'The customer\'s problem', hint: 'Leave empty for a surprise' }],
    criteria: ['listens before solving', 'stays polite', 'offers a clear solution'], minutes: 8, rules: ['You may be annoyed, but never insulting.'], done: 'the problem is solved or a next step is agreed',
  },
  {
    id: 'speaking', name: 'Public speaking', about: 'Practise speaking about any subject.',
    partner: 'a speaking coach', user: 'the speaker', objective: 'Give the speaker practice in speaking clearly about a subject.',
    topics: ['a short talk on the subject', 'one point in more detail', 'an example or story', 'the same point again, shorter', 'a strong ending'],
    asks: [{ key: 'subject', label: 'Subject', hint: 'Leave empty and the coach suggests one' }],
    criteria: ['has a clear structure', 'uses examples'], minutes: 8, done: 'they have spoken about the subject at least three times',
  },
  {
    id: 'language', name: 'Language practice', about: 'Everyday conversation in a language you learn.',
    partner: 'a friendly conversation partner', user: 'a language learner', objective: 'Have a natural everyday conversation at the learner\'s level.',
    topics: ['greeting', 'the day', 'work or school', 'food', 'plans', 'a short story from the learner'],
    asks: [{ key: 'situation', label: 'Situation', hint: 'For example: at the market, at the doctor' }, { key: 'level', label: 'Your level', hint: 'For example: beginner' }],
    criteria: ['makes themselves understood', 'keeps the conversation going'], minutes: 10,
    rules: ['Use words that fit the level. When a mistake makes the meaning unclear, say the sentence correctly in your answer in a natural way and go on.'], done: 'the situation has come to a natural end',
  },
  {
    id: 'custom', name: 'Something else', about: 'Describe any conversation you want to practise.',
    partner: 'the other person in the conversation the user describes', user: 'themselves', objective: 'Have the conversation the user wants to practise.',
    topics: ['the opening', 'the main point', 'what the other person thinks', 'the result'],
    asks: [{ key: 'situation', label: 'The conversation', hint: 'Who you talk to, and about what' }],
    criteria: [], minutes: 10, done: 'the conversation has come to a natural end',
  },
];

export const scenarioOf = (id: unknown): Scenario | null => SCENARIOS.find((s) => s.id === id) ?? null;

export const DIFFICULTIES = {
  beginner: { name: 'Beginner', how: 'Easy: simple, open questions one after the other. Accept short answers, encourage, and help them on with an easier question when they are stuck.' },
  intermediate: { name: 'Intermediate', how: 'Realistic: questions as in real life. Ask further when an answer is vague or incomplete.' },
  advanced: { name: 'Advanced', how: 'Hard: precise and demanding questions. Look for weak points and contradictions, ask for proof and numbers, and do not accept general statements.' },
} as const;
export type Difficulty = keyof typeof DIFFICULTIES;

export const STYLES = {
  professional: { name: 'Professional', how: 'Polite, calm and to the point.' },
  friendly: { name: 'Friendly', how: 'Warm and relaxed. You smile while you talk.' },
  supportive: { name: 'Supportive', how: 'Patient and encouraging; you say what was good before you ask on.' },
  strict: { name: 'Strict', how: 'Serious and short. You do not praise. You are never rude.' },
  challenging: { name: 'Challenging', how: 'You question claims and assumptions and take the opposite view to test them, with respect.' },
  formal: { name: 'Formal', how: 'Formal words and full sentences, as in an official meeting.' },
  conversational: { name: 'Conversational', how: 'Like an ordinary talk between two people, with short reactions.' },
  technical: { name: 'Technical', how: 'You know the subject well and go into technical details, methods and trade-offs.' },
} as const;
export type Style = keyof typeof STYLES;

/** The people on the screen: AI-made, with a name of their own (scripts/avatars/people.json holds the same). */
export const PARTNERS: Record<string, { name: string; voice: 'female' | 'male' }> = {
  lena: { name: 'Lena', voice: 'female' }, daniel: { name: 'Daniel', voice: 'male' }, grace: { name: 'Grace', voice: 'female' },
  victor: { name: 'Victor', voice: 'male' }, clara: { name: 'Clara', voice: 'female' }, ruth: { name: 'Ruth', voice: 'female' },
  auwal: { name: 'Auwal', voice: 'male' },
};
