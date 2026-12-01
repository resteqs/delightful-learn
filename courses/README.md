# Courses

A **course** is a self-contained content package that plugs into the Delightful app
(engine, server, SRS logic and export live in `course_lib/` — you should not need to
open it to edit course content).

## Layout

Each course is a Python package folder under `courses/` (underscores in the folder name,
hyphens in the public slug):

- `__init__.py` — `SLUG`, the course's public id (e.g. `slopoly-rl-ppo`)
- `curriculum.py` — districts, lessons and interactive steps, plus `CARD_LESSON_FIRST_STEP`
- `cards.py` — the flashcard bank (`CARD_BANK`)
- `challenges.py` — code-challenge harnesses (`CHALLENGE_TESTS`)
- `labs.py` — the interactive lab simulations run by the studio's `/api/run_lab`
- `lessons/`, `notebooks/` — standalone lesson scripts and Jupyter notebooks

## After editing

Run the test suite from the repository root:

```bash
uv run python -m pytest -q
```

The app imports course data through `course_lib.curriculum`, `course_lib.srs` and
`course_lib.studio_server`, so engine code and tests keep working without changes.
