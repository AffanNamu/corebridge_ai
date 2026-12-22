"""Puts a trained model into the edge functions: python3 write_model.py <out.json of train.py>"""
import json, os, sys
m = json.load(open(sys.argv[1]))
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../supabase/functions/_shared/message_language_model.ts')
open(out, 'w').write(f"""// The small "is this English?" model (message_language.ts). Made by training/language_id; don't edit by hand.
// Trained on Amazon MASSIVE (CC BY 4.0) and Masakhane InjongoIntent (Apache-2.0); see docs/LANGUAGES.md.

export const SCALE = {m['scale']};
export const BIAS = {m['bias']};
/** {m['size']} weights, one signed byte each. */
export const WEIGHTS =
  '{m['weights']}';
""")
