# Attaching documents in chat

Users can attach documents to a chat message in the app and on the web, as well as in ARO Code. ARO reads the text out of
the file and sends it with the message; the file itself is not stored.

## Formats

| Read | How |
| --- | --- |
| PDF | Text layer, page by page (unpdf, MIT). A scanned PDF with no text layer is refused with "no text in it". |
| Word .docx, OpenDocument .odt | Paragraphs and tables (table cells on one line, separated by tabs). |
| PowerPoint .pptx, OpenDocument .odp | Slides in show order, with speaker notes. |
| Excel .xlsx, OpenDocument .ods | Each sheet by name; cell values, or a formula's saved result. |
| RTF, EPUB, HTML | Text in reading order (EPUB follows its spine). |
| Text and code (.txt, .md, .csv, .json, .py, .ts, …) | Read on the device. |

Old binary Office files (.doc, .xls, .ppt) are refused with "Save it as .docx/.xlsx/.pptx or PDF and attach it again".
Pictures go through the image path, not this one.

## Limits

- 10 MB per file, 5 documents per message.
- Up to 200,000 characters of document text per message (a longer file sends its first part, and the chip says
  "first part only").
- In a long chat, documents in earlier messages are cut back to their first 4,000 characters once the conversation
  passes the 400,000-character limit, so the chat keeps working. The newest message always keeps its documents whole.

## How it works

1. The app or web page sends the file to `aro-knowledge` with `{ action: "file_read", filename, data }` (base64). This
   needs a signed-in user and no database: it returns `{ name, kind, text, chars, truncated }`.
   Errors: 415 unsupported type, 422 unreadable or no text, 413 too big, 400 bad request.
2. The message carries each document as a block whose first line is the file name:

   ````
   ```document
   Invoice 2041.pdf
   …the text…
   ```
   ````

   The chat bubble shows a card with the file name instead of the text.
3. `ai-router` (`parseMessages`) cuts earlier documents back when a conversation runs long (`shortenDocuments`).

The Knowledge Base uses the same reader (`kb_add` with `filename` + `data`), so it takes the same formats.

## Code

- Reader: `supabase/functions/_shared/extract.ts`; action: `supabase/functions/aro-knowledge/handler.ts`.
- App: `apps/mobile/lib/presentation/widgets/chat_composer.dart`, `chat_message_bubble.dart`,
  `core/network/knowledge_client.dart`.
- Web: `apps/web/src/lib/attachments.ts`, `src/components/DocumentCards.tsx`, `src/app/chat/page.tsx`,
  `src/components/CodeChat.tsx`.
- Tests: `supabase/functions/tests/attachments_test.ts` (every format, with fixtures in `tests/fixtures/files/`),
  `tests/ai_router_test.ts`, `apps/mobile/test/document_attachment_test.dart`.
