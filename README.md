# Lake Tasks (web)

A web view of Lake tasks and projects from the `core` schema in Supabase. It has no build step: static HTML, CSS, and JS, with `supabase-js` loaded from esm.sh.

- **Tasks**: open tasks in a single list. Tap the checkbox to complete a task (with undo), or tap the task to edit its title, notes, due and do dates, project, priority, and areas. Use + to add a task. Filter by areas (multi-select) and sort from the icons at the top right.
- **Projects**: progress and target dates. Tap a project to see its tasks.
- **Logbook**: completed tasks, newest first, grouped by day.
- **Comments**: every task has a timeline of comments at the bottom of its editor (Cmd/Ctrl+Enter posts). They are stored in `core.task_comments`, which anyone who can see the task can read.
- Sign in with the same email and password as `lake login`. Row-level security limits the data to your account. The publishable key in `config.js` is meant to be public.
- Notes are stored in `metadata.notes`, the same field `lake tasks` uses, so they sync both ways. The data refreshes when you return to the tab.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Use it on your phone

Host the folder on any static host, such as GitHub Pages, Cloudflare Pages, or Netlify (drag-and-drop the folder). Open the URL on your phone and use **Add to Home Screen**. A quicker option on the same Wi‑Fi is `python3 -m http.server 8000 --bind 0.0.0.0`, then open `http://<computer-ip>:8000`.
