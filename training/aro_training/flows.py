"""Work in several steps, written by ARO: find the place, read it, change it, commit, say what was done.

The published AfriqueQwen models never call tools, so ARO Code would stop working on them. These examples teach the way of
working with ARO Code's own tool names. The repositories, bugs and results are made up; no user's code is in here.
"""

from __future__ import annotations

import random
from typing import Any

from .tasks import AGENT_TOOLS

# path, what the search finds, the code now, the code after, the wish in English, the wish in French, what was wrong, commit message
_FIXES: list[tuple[str, str, str, str, str, str, str, str]] = [
    ("src/cart/total.ts", "cartTotal", "return items.reduce((sum, i) => sum + i.price, 0);", "return items.reduce((sum, i) => sum + i.price * i.quantity, 0);",
     "the cart total is wrong when I buy two of the same thing", "le total du panier est faux quand j'achète deux fois le même article", "the total added each price once and left out the quantity", "Cart total: count the quantity of each item"),
    ("lib/screens/login_screen.dart", "signIn", "onPressed: () => signIn(email.text, password.text),", "onPressed: () => signIn(email.text.trim(), password.text),",
     "sign in fails when there is a space after the email", "la connexion échoue quand il y a un espace après l'adresse", "the email was sent with the space the keyboard adds", "Sign in: ignore spaces around the email"),
    ("app/utils/dates.py", "days_between", "return (end - start).days", "return abs((end - start).days)",
     "days_between gives a minus number if I swap the dates", "days_between donne un nombre négatif si j'inverse les dates", "the order of the two dates changed the sign", "days_between: same answer whichever date comes first"),
    ("src/api/users.js", "/users/:id", "const user = await db.users.find(req.params.id);\n  res.json(user);", "const user = await db.users.find(req.params.id);\n  if (!user) return res.status(404).json({ error: 'User not found' });\n  res.json(user);",
     "the users api returns null and 200 for a user that does not exist", "l'api des utilisateurs renvoie null et 200 pour un utilisateur qui n'existe pas", "a missing user was sent as an empty answer with status 200", "Users API: 404 for a user that doesn't exist"),
    ("server/config.py", "DEBUG", "DEBUG = True", "DEBUG = os.environ.get('DEBUG', '') == '1'",
     "debug mode is always on, even in production", "le mode debug est toujours actif, même en production", "debug was switched on in the code itself", "Debug mode only when DEBUG=1"),
    ("src/components/Button.tsx", "<button", "<button className={styles.button} onClick={onClick}>", "<button type=\"button\" className={styles.button} onClick={onClick} disabled={busy}>",
     "people press the pay button twice and pay two times", "les gens appuient deux fois sur le bouton payer et paient deux fois", "the button stayed active while the first press was still working", "Button: can't be pressed again while busy"),
    ("internal/store/orders.go", "ListOrders", "rows, err := db.Query(\"SELECT id, total FROM orders WHERE customer = '\" + customer + \"'\")", "rows, err := db.Query(\"SELECT id, total FROM orders WHERE customer = $1\", customer)",
     "check ListOrders, I think it is not safe", "vérifie ListOrders, je crois que ce n'est pas sûr", "the customer's text was put straight into the SQL, so anyone could run their own query", "ListOrders: pass the customer as a parameter (SQL injection)"),
    ("lib/services/api.dart", "http.get", "final res = await http.get(url);", "final res = await http.get(url).timeout(const Duration(seconds: 15));",
     "the app hangs forever when the network is bad", "l'application reste bloquée quand le réseau est mauvais", "a request without a time limit waited forever", "API calls give up after 15 seconds"),
    ("scripts/resize.py", "thumbnail", "img.save(out)", "img.convert('RGB').save(out)",
     "resizing crashes on png pictures with a transparent background", "le redimensionnement plante avec les png transparents", "JPEG can't hold transparency, so saving failed", "Resize: turn transparent pictures into RGB before saving"),
    ("src/i18n/fr.json", "\"checkout\"", "\"checkout\": \"Checkout\"", "\"checkout\": \"Payer\"",
     "the checkout button is still in English on the French site", "le bouton de paiement est encore en anglais sur le site français", "the French text was never filled in", "French: translate the checkout button"),
    ("src/search/index.ts", "filterByName", "return list.filter((p) => p.name.includes(query));", "return list.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));",
     "search finds nothing if I type in capital letters", "la recherche ne trouve rien si j'écris en majuscules", "the search compared capital and small letters as different", "Search: ignore capital letters"),
    ("android/app/build.gradle", "minSdk", "minSdkVersion 28", "minSdkVersion 24",
     "my customer has Android 7 and can not install the app", "mon client a Android 7 et ne peut pas installer l'application", "the app asked for Android 9 or newer", "Android: allow Android 7 and newer"),
]
_ASK_EN = ["{w}. please fix it", "Can you fix this: {w}?", "{w}, fix it and push"]
_ASK_FR = ["{w}. corrige ça s'il te plaît", "Peux-tu corriger : {w} ?", "{w}, corrige et pousse"]
_AGENT_SYSTEM = (
    "{who}\n\nYou work in the user's repository with tools. Look before you change anything, change only what is needed, commit, then say in a few "
    "plain sentences what was wrong and what you did. Never say something is done before a tool result shows it."
)


def _call(name: str, **arguments: str) -> dict[str, Any]:
    return {"role": "assistant", "content": "", "tool_calls": [{"type": "function", "function": {"name": name, "arguments": arguments}}]}


def agent_flows(system_prompt: str, seed: int = 0) -> list[dict[str, Any]]:
    """Every assistant turn of every flow as one example (the earlier turns are its context)."""
    rng = random.Random(seed)
    system = {"role": "system", "content": _AGENT_SYSTEM.format(who=system_prompt)}
    out = []
    for n, (path, query, old, new, wish_en, wish_fr, why, commit) in enumerate(_FIXES):
        for lang, wish, asks in (("English", wish_en, _ASK_EN), ("French", wish_fr, _ASK_FR)):
            for k, ask in enumerate(asks):
                others = rng.sample([t for t in AGENT_TOOLS if t not in ("search_code", "read_file", "edit_file", "commit_and_push")], 2)
                names = ["search_code", "read_file", "edit_file", "commit_and_push", *others]
                rng.shuffle(names)
                shown = "\n".join(f"{i}\t{line}" for i, line in enumerate(old.split("\n"), 12))
                turns: list[dict[str, Any]] = [
                    system, {"role": "user", "content": ask.format(w=wish)},
                    _call("search_code", query=query), {"role": "tool", "content": f"{path}\n  12: {old.splitlines()[0]}"},
                    _call("read_file", path=path), {"role": "tool", "content": f"{path} (lines 12-{11 + len(old.splitlines())})\n{shown}"},
                    _call("edit_file", path=path, old_text=old, new_text=new), {"role": "tool", "content": f"Staged: {path} (+{len(new.splitlines())} -{len(old.splitlines())})"},
                    _call("commit_and_push", message=commit), {"role": "tool", "content": f"Committed {rng.randrange(16**7):07x} and pushed to aro/fix-{n + 1}."},
                    {"role": "assistant", "content": (
                        f"Fixed and pushed. The problem was in `{path}`: {why}. I haven't run the app or its tests, so please try it once."
                        if lang == "English" else
                        f"C'est corrigé et poussé. Le problème était dans `{path}` ; le commit s'appelle « {commit} ». Je n'ai pas lancé l'application ni les tests, essayez-la une fois."
                    )},
                ]
                for i, turn in enumerate(turns):
                    if turn["role"] == "assistant":
                        out.append({"messages": turns[: i + 1], "tools": [AGENT_TOOLS[t] for t in names], "source": f"aro-flows:{n}-{lang}-{k}-{i}", "kind": "flow"})
    return out
