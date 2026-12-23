// Does a message ask to be shown how something technical works (docs/DESIGN_VISUALIZATION.md)? A plain question ("how does an ALU
// work?") is answered in the chat: a film is made only for somebody who asks to see it.
import { aboutElectronics } from '../electronics/ask.ts';
import { lessonFor } from './library.ts';

export const MAX_FILM_BRIEF = 4_000;

const SHOW = /\b(?:show (?:me|us)?\s*(?:step[- ]by[- ]step |visually )?(?:how|why|what happens|the (?:inside|parts|way|steps))|visuali[sz]e|animate|(?:explain|demonstrate|walk me through)\b[^.?!\n]{0,80}\b(?:visually|with (?:an? )?(?:animation|video|moving)|step[- ]by[- ]step (?:video|animation))|(?:make|create|generate|give me|i (?:want|need)|produce|prepare|do)\b[^.?!\n]{0,60}\b(?:animation|animated|visuali[sz]ation|explainer|step[- ]by[- ]step (?:video|animation|demonstration)|(?:short )?video (?:of|about|on|showing|explaining|that (?:shows|explains)) how))\b/i;
/** Parts of computers and electronics that the list of design words doesn't hold. */
const FIELD = /\b(?:processors?|cpus?|gpus?|alus?|registers?|cache|pipelin(?:e|ing)|memory|ram|instructions?|logic|gates?|adders?|flip[- ]?flops?|transistors?|semiconductors?|diodes?|silicon|wafers?|circuits?|pcbs?|sensors?|converters?|regulators?|power suppl(?:y|ies)|amplifiers?|batter(?:y|ies)|motors?|signals?|(?:data|signal|address) (?:bus|flow|path)|bus(?:es)?|interrupts?|clock|microcontrollers?|arduino|electronics?|electricity|chips?)\b/i;
/** Another kind of video, a film with a look of its own, or a thing to sell. */
const OTHER = /\b(?:advert|ad for|promo|commercial|song|lyrics|music video|blender|realistic|cinematic|cartoon|character|tiktok|reels?|our (?:shop|company|business|brand)|my (?:shop|company|business|brand)|recipe|cook|workout|human|brain)\b/i;
const DESIGN_FIRST = /^\s*(?:please |can you |could you )?(?:design|build|simulate|write|develop|synthesi[sz]e)\b/i;

export function filmRequest(text: string): boolean {
  const t = text.trim();
  if (t.length < 12 || t.length > MAX_FILM_BRIEF || DESIGN_FIRST.test(t)) return false;
  const head = t.slice(0, 600);
  return SHOW.test(head) && !OTHER.test(head) && (FIELD.test(head) || !!aboutElectronics(head) || !!lessonFor(head));
}
