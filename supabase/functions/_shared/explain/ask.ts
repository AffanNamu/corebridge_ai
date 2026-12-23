// Does a message ask to be shown how something technical works (docs/DESIGN_VISUALIZATION.md)? A plain question ("how does an ALU
// work?") is answered in the chat: a film is made only for somebody who asks to see it.
import { aboutElectronics } from '../electronics/ask.ts';
import { lessonFor } from './library.ts';
import { readLook, subjectOf } from './look.ts';

export const MAX_FILM_BRIEF = 4_000;

const SHOW = /\b(?:show (?:me|us)?\s*(?:step[- ]by[- ]step |visually )?(?:how|why|what happens|the (?:inside|parts|way|steps))|visuali[sz]e|animate|(?:explain|demonstrate|walk me through)\b[^.?!\n]{0,80}\b(?:visually|with (?:an? )?(?:animation|video|moving)|step[- ]by[- ]step (?:video|animation))|(?:make|create|generate|give me|i (?:want|need)|produce|prepare|do)\b[^.?!\n]{0,60}\b(?:animation|animated|visuali[sz]ation|explainer|step[- ]by[- ]step (?:video|animation|demonstration)|(?:short )?video (?:of|about|on|showing|explaining|that (?:shows|explains)) how))\b/i;
/** Parts of computers and electronics that the list of design words doesn't hold. */
const FIELD = /\b(?:processors?|cpus?|gpus?|alus?|registers?|cache|pipelin(?:e|ing)|memory|ram|instructions?|logic|gates?|adders?|flip[- ]?flops?|transistors?|semiconductors?|diodes?|silicon|wafers?|circuits?|pcbs?|sensors?|converters?|regulators?|power suppl(?:y|ies)|amplifiers?|batter(?:y|ies)|motors?|signals?|(?:data|signal|address) (?:bus|flow|path)|bus(?:es)?|interrupts?|clock|microcontrollers?|arduino|electronics?|electricity|chips?)\b/i;
/** Another kind of video, a film with a look of its own, or a thing to sell. */
const OTHER = /\b(?:advert|ad for|promo|commercial|song|lyrics|music video|blender|realistic|cinematic|cartoon|character|tiktok|reels?|our (?:shop|company|business|brand)|my (?:shop|company|business|brand)|recipe|cook|workout|human|brain)\b/i;
const DESIGN_FIRST = /^\s*(?:please |can you |could you )?(?:design|build|simulate|write|develop|synthesi[sz]e)\b/i;

/** "Show me how a gearbox works", "how steel is made": any subject, when something works, moves or is made. */
const WORKS = /\bhow (?:(?:an?|the|this|that|our|my) )?[\p{L}\d][^.?!\n]{0,90}?\b(?:works?|working|operates?|functions?|runs?|flows?|moves?|turns?|flies|fly|floats?|burns?|(?:is|are|gets?) (?:made|built|produced|generated|created|formed|stored|sent|cleaned|refined|moved|cooled|heated|lifted|powered|controlled|designed|assembled|connected|launched))\b/iu;
/** Asked for as a moving picture, in so many words. */
const FILMED = /\b(?:animat(?:e|ion|ed)|visuali[sz](?:e|ation)|visually|explainer|(?:short )?video|step[- ]by[- ]step)\b/i;
/** Better answered in words: programs and pages to click through, code, money, law and belief. */
const WORDS_ONLY = /\b(?:excel|word|powerpoint|spreadsheets?|whatsapp|instagram|facebook|youtube|website|web ?page|app|account|password|settings|menu|button|python|javascript|typescript|java|php|sql|css|html|react|flutter|function|code|script|tax(?:es)?|loans?|insurance|visa|law|marriage|prayers?|religion|bible|quran|dance|exercise|make ?up|hair|projects?)\b/i;

export function filmRequest(text: string): boolean {
  const t = text.trim();
  if (t.length < 12 || t.length > MAX_FILM_BRIEF || DESIGN_FIRST.test(t)) return false;
  const head = t.slice(0, 600);
  if (!SHOW.test(head) || OTHER.test(head)) return false;
  // The look that is asked for ("on a white background") says nothing about the subject.
  const about = subjectOf(head);
  return FIELD.test(head) || !!aboutElectronics(head) || !!lessonFor(about) || (WORKS.test(about) && (FILMED.test(head) || !WORDS_ONLY.test(about)));
}

const CHANGE = /\b(?:make|change|turn|use|put|give|add|remove|set|paint|show|replace|rename|translate|shorten|let|do|i (?:want|need|like|prefer|don'?t like)|instead|too (?:fast|slow|dark|bright|small|long|short)|slow(?:er)?|fast(?:er)?|darker|brighter|different|another|other)\b/i;
const THE_FILM = /\b(?:video|film|animation|explanation|explainer|drawing)\b/i;
const ITS_THINGS = /\b(?:background|colou?rs?|boards?|chips?|blocks?|parts?|wires?|tracks?|pins?|text|words|letters|captions?|(?:first|second|third|fourth|fifth|last|next) (?:step|scene)|(?:step|scene) \d|scenes?|steps?|slower|faster|speed|style|look)\b/i;
const QUESTION = /^\s*(?:how|why|what|when|where|which|who|is|are|does|did)\b/i;

/** After a film in the chat: does this message ask to change it? The caller knows that a film was the last thing made. */
export function filmChange(text: string): boolean {
  const t = text.trim();
  if (t.length < 4 || t.length > 1_000 || QUESTION.test(t) || filmRequest(t) || /```|\bhttps?:/.test(t)) return false;
  const { look, clear } = readLook(t);
  if (Object.keys(look).length && clear) return true;
  return CHANGE.test(t) && (THE_FILM.test(t) || ITS_THINGS.test(t));
}
