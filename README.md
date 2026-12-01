# Delightful Learn

A playful learning app for technical courses: short interactive lessons, a lesson path, spaced-repetition flashcards, streaks, quests and friends. The first course teaches reinforcement learning up to PPO, using a Monopoly-playing agent ([Slopoly](https://github.com/resteqs/Slopoly)) as the running example.

The project is early and changes quickly. It's built for laptop and desktop screens; the mobile layout is still being redesigned.

## How it fits together

| Path | What it is |
|---|---|
| `courses/` | Course content. Each course is a folder: curriculum, flashcards, coding challenges, labs, and the original notebooks. See `courses/README.md`. |
| `course_lib/` | The app: a FastAPI "local studio" server, the browser app in `course_lib/static/`, spaced repetition (SM-2), Anki export and sync, and the course export for the hosted version. |
| `supabase/` | Database schema and migrations for the hosted version: accounts, course membership, progress, friends, streaks and quests. Row-level security keeps each learner's data private. |
| `scripts/build_gh_pages.py` | Builds the hosted web app for GitHub Pages. The built shell contains no course content; signed-in learners load it from Supabase. |
| `tests/` | Python tests plus Node checks for the browser app and the database. |
| `docs/`, `DESIGN.md`, `design/` | Course authoring guide, design notes, and the style reference the app's illustrations and palette are generated from. |

There are two ways to run it:

- **Local studio:** one person on their own machine. It runs real PyTorch code for the coding exercises and can sync flashcards to Anki.
- **Hosted:** a static site on GitHub Pages plus Supabase. Friends sign up, join a course with an invite link, and see each other's progress. Code exercises run in the browser (Pyodide).

## Run the local studio

You need Python 3.11–3.13 and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
uv run rl-studio        # opens http://127.0.0.1:8787
```

Progress is stored in `progress/` and stays on your machine.

## Run the tests

```bash
uv run pytest -q
node tests/objects_build.mjs --check
node tests/palette_build.mjs --check
```

Some database tests run against [PGlite](https://pglite.dev) and are skipped unless `PGLITE_MODULE` points at its `dist/index.js`.

## Host your own copy

1. Create a Supabase project. With the [Supabase CLI](https://supabase.com/docs/guides/cli) linked to it, run `supabase db push` to apply `supabase/migrations/`. More in `supabase/README.md`.
2. Put `SUPABASE_URL` and `SUPABASE_ANON_KEY` in a `.env` file in the repo root. It's gitignored.
3. Seed the course into the database: `uv run rl-course-seed --out-sql seed.sql` writes idempotent seed SQL, and `--push` applies it directly. `--help` lists the options.
4. Build the site: `uv run python scripts/build_gh_pages.py`. It writes `dist_pages/`, which you can publish to GitHub Pages. The base path is `/course-studio/`; change `PAGES_BASE` in the script if your site lives elsewhere.

Analytics are off unless you set `POSTHOG_KEY`. If you turn them on, you need your own privacy policy.

## Working on a course

Course content is plain Python data in `courses/<course>/`. `docs/COURSE_AUTHORING_PLAYBOOK.md` describes the teaching moves the course uses, such as teaching a concept before applying it to the project, and predict-observe-explain. `docs/COURSE_AUTHORING_HANDOFF.md` has the house rules, for example defining each term when it first appears. After editing, run the tests. Among other things, they check that each coding challenge passes its reference solution, that quiz answers match the curriculum, and that every unit's steps stay in order.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified version for other people, you have to publish your changes under the same license.
