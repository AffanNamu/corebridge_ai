# ARO test site

Static pages for checking ARO's browser (platform stage 7). Nothing here sends data anywhere.

| Page | What it checks |
|---|---|
| `apply.html` | Filling fields, choosing an option, uploading a file, a draft button, and a submit that needs the user's approval |
| `submitted.html` | A confirmation page with a reference number (a click alone is not a confirmation) |
| `challenge.html` | A human check: ARO stops and hands the page to the user; it never tries to pass it |
| `checkout.html` | Card fields: ARO never types into them; the user pays themselves |

Serve it with any static server, for example `python3 -m http.server 8765` in this folder.
