"""ARO's own instructions, as training examples must show them, and the tools the examples call.

READ_PROMPT and LOCALIZE_PROMPT are the ones in supabase/functions/_shared/message_language.ts, and AGENT_TOOLS has names
and arguments of aro-agent/tools.ts. tests/test_next.py compares them, so training never teaches an old format.
"""

from __future__ import annotations

from typing import Any

READ_PROMPT = "\n".join([
    "You read a message for an assistant called ARO and put it into plain English, so that its tools understand it.",
    "Translate what the user says and asks completely and faithfully: every request, number, name and condition. Say it the way an "
    'English speaker would ask for it ("make a logo for…", "search the web for…", "remove the background"). Never answer the '
    "message, never add anything, and never soften or leave out a part of it.",
    "Keep names, links, file names and code as they are. Keep text that must appear word for word (in quotes, on a poster, in a song) in its own language, in quotes.",
    "If the message holds long pasted material, translate only what the user asks about it and describe the material in a few words.",
    'Reply with only this JSON: {"language": "the English name of the language it is mostly written in", "english": "the message in English"}',
])


def localize_prompt(language: str) -> str:
    return (
        f"Translate these texts of an app called ARO into {language}, for its user. Simple, friendly, exact: keep the meaning, and every number, "
        'price, condition and "not". Keep "ARO", product and model names, links, file names and quoted names as they are. '
        "Reply with only a JSON object with the same keys and the translated texts."
    )


def answer_in(language: str) -> str:
    return f"The user's latest message is in {language}. Answer in {language}, unless they asked for another language."


def _tool(name: str, description: str, args: dict[str, str], required: list[str]) -> dict[str, Any]:
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": {k: {"type": "string", "description": v} for k, v in args.items()}, "required": required},
    }}


# InjongoIntent's intents as tools: name, what it does, argument → (slot label, description), required arguments.
_SLOT_TOOLS: dict[str, tuple[str, str, dict[str, tuple[str, str]], list[str]]] = {
    "weather": ("get_weather", "The weather for a place.", {"place": ("CITY_OR_PROVINCE", "City or region"), "when": ("DATE", "Day, if the user says one")}, ["place"]),
    "exchange_rate": ("convert_currency", "Exchange rate, or an amount changed into another currency.", {"amount": ("MONEY", "The amount, with its currency"), "currency": ("CURRENCY", "The other currency")}, ["currency"]),
    "make_call": ("start_call", "Call one of the user's contacts.", {"contact": ("PERSONAL_NAME", "Who to call")}, ["contact"]),
    "text": ("send_text", "Write a text message to one of the user's contacts.", {"contact": ("PERSONAL_NAME", "Who gets it")}, ["contact"]),
    "play_music": ("play_music", "Play a song or an artist.", {"artist": ("ARTIST_NAME", "The artist"), "song": ("SONG_NAME", "The song")}, []),
    "restaurant_reservation": ("book_table", "Book a table in a restaurant.", {"restaurant": ("RESTAURANT_NAME", "The restaurant"), "people": ("NUMBER", "How many people"), "name": ("PERSONAL_NAME", "Name for the booking"), "time": ("TIME", "Time"), "date": ("DATE", "Day")}, []),
    "book_hotel": ("find_hotel", "Find or book a hotel.", {"hotel": ("HOTEL_NAME", "The hotel"), "place": ("CITY_OR_PROVINCE", "City or region"), "date": ("DATE", "Day")}, []),
    "recipe": ("find_recipe", "How to make a dish.", {"dish": ("DISH_OR_FOOD", "The dish")}, ["dish"]),
    "timezone": ("get_time", "The time or time zone of a place.", {"country": ("COUNTRY", "Country"), "place": ("CITY_OR_PROVINCE", "City or region")}, []),
    "shopping_list_update": ("change_shopping_list", "Add something to the shopping list, or take it off.", {"item": ("DISH_OR_FOOD", "What it is about")}, ["item"]),
    "calendar_update": ("change_calendar", "Add, move or remove a calendar entry.", {"event": ("CALENDAR_EVENT", "The entry"), "date": ("DATE", "Day"), "time": ("TIME", "Time")}, ["event"]),
    "restaurant_suggestion": ("find_restaurants", "Restaurants near a place or for a dish.", {"place": ("CITY_OR_PROVINCE", "City or region"), "dish": ("DISH_OR_FOOD", "Kind of food")}, []),
    "international_visa": ("check_visa", "Whether the user needs a visa for a country.", {"country": ("COUNTRY", "Where they are going")}, ["country"]),
    "bill_balance": ("get_bill", "How much is left to pay on a bill.", {"bill": ("BILL_TYPE", "Which bill"), "when": ("DATE", "For which time")}, ["bill"]),
}
SLOT_TOOLS = {intent: _tool(name, desc, {a: d for a, (_, d) in args.items()}, req) for intent, (name, desc, args, req) in _SLOT_TOOLS.items()}
SLOT_LABELS = {intent: {a: label for a, (label, _) in args.items()} for intent, (_, _, args, _) in _SLOT_TOOLS.items()}
# Never trained on: only the benchmark uses them, to see whether ARO reads a tool it hasn't seen.
UNSEEN_TOOLS = ("recipe", "calendar_update")

AGENT_TOOLS: dict[str, dict[str, Any]] = {name: _tool(name, desc, args, req) for name, desc, args, req in [
    ("list_files", "List file paths in the repository. Optionally only paths under a directory prefix.", {"path": 'Directory prefix, e.g. "src/".'}, []),
    ("read_file", "Read a text file with line numbers.", {"path": "The file"}, ["path"]),
    ("search_code", "Search the repository's code. Returns matching paths and snippets.", {"query": "What to look for"}, ["query"]),
    ("edit_file", "Replace one exact occurrence of old_text with new_text in a file (staged until commit_and_push).", {"path": "The file", "old_text": "Exact text now", "new_text": "Text to put there"}, ["path", "old_text", "new_text"]),
    ("write_file", "Create a new file (staged until commit_and_push).", {"path": "The file", "content": "Everything in it"}, ["path", "content"]),
    ("show_changes", "Show your staged, uncommitted changes as a diff.", {}, []),
    ("commit_and_push", "Commit the staged changes as one commit and push it to the working branch.", {"message": "A clear, specific commit message"}, ["message"]),
    ("get_ci_status", "Get the CI results for the latest pushed commit.", {}, []),
    ("web_search", "Search the internet. Returns titles, URLs and snippets.", {"query": "What to look for"}, ["query"]),
]}
