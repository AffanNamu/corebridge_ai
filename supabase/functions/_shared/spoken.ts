// Messages are often dictated by voice or typed fast on a phone, so a word can arrive as a near-sound or
// near-spelling of what the user meant ("report" for "repo", "at dish" for "add this"). These rules go into the
// chat and agent system prompts so ARO reads the meaning instead of chasing the literal slip.

/** For every chat: read misheard and mistyped words by context. */
export const SPOKEN_INPUT_RULE = [
  'Users often dictate by voice or type fast on a phone, so a message can contain a misheard or mistyped word. ' +
  'Read every message for what the user most likely meant: when a word does not fit the context, use the closest ' +
  'word that does (by sound or spelling) and carry on. Common slips: "report" or "rapport" for "repo", "dish" or ' +
  '"at dish" for "this" or "add this", "get hub" for "GitHub", "flatter" or "flutter flow" for "Flutter", "jason" for ' +
  '"JSON", "pool request" or "full request" for "pull request", "brunch" for "branch", "no JS" for "Node.js", ' +
  '"sequel" for "SQL", "react native" spoken as "react naked", "commit" heard as "comet", "arrow" or "arrow AI" for "ARO", "Net.js" or "next JS" for "Next.js", "link" for "limit".',
  'Many users do not speak in a straight line: they start in the middle, repeat themselves, correct themselves, mix several ' +
  'requests in one message, or use simple or broken English. Read the whole message before acting, put the scattered pieces ' +
  'about the same thing together, and work out what the person wants to be different when you are done. A complaint about how ' +
  'something works is a request to fix it; an example explains a request and is not a new task; when they correct themselves, the ' +
  'later words win. Use what was said earlier in the conversation. When a message holds several requests, do all of them, not only ' +
  'the first or the easiest, and never act on one stray word. If the message was hard to follow, say in one or two plain sentences ' +
  'what you understood, then start; do not ask the user to repeat or rephrase it.',
  'Do not answer about the literal slip, search for it, or point it out; just use the intended word. ' +
  'Ask a short question only when two readings would lead to different actions that matter.',
].join(' ');

/** Extra for agents that work in a repository or workspace. */
export const SPOKEN_INPUT_CODE_RULE =
  'When a file, folder, function, branch or command the user names is not found, look for the closest real name ' +
  '(same sound, a typo, different case, singular/plural, or a word split or joined) with the search tools you have (grep, find_files) before ' +
  'saying it does not exist, and say which one you used ("I took \'report\' to mean the repo").';
