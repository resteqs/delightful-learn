# Delightful Learn: Course Authoring Playbook

A reusable, evidence-based blueprint for authoring interactive technical courses (Reinforcement Learning, math, systems, ML, economics, or any layered domain) in Delightful Learn.

Grounded in:
- **Preparation for Telling / Productive Failure** (Schwartz & Bransford, 1998; Kapur, 2008)
- **Concreteness Fading** (Goldstone & Son, 2005; Fyfe et al., 2014)
- **Cognitive Load Theory & Multimedia Learning** (Chandler & Sweller, 1992; Moreno & Mayer, 1999)
- **Topic-Stress / Given-New Cohesion** (Gopen & Swan, 1990; Williams, *Style*)
- **Retrieval Practice, Spacing & Interleaving** (Roediger & Karpicke, 2006; Cepeda et al., 2006; Rohrer & Taylor, 2007)
- **Grounding & Beat Discipline** (Matt Pocock's `teach` & `writing-beats`; Emil Kowalski's `emil-unslop-writing`)

---

## 1. Curriculum Hierarchy: Units -> Lessons -> Micro-Beats

Learners (especially ADHD learners) stall when dropped into a flat list of 60 steps or a four-paragraph wall of text. Every course is structured in three clean tiers:

1. **Units (`districts`, 4-10 per course):**
   - Each unit owns one big mental model (e.g., *RL Fundamentals*, *Value Functions & Bellman*, *PPO Deep Dive*).
2. **Guided Lessons (`lessons`, 3-5 per unit, 4-7 minutes each):**
   - Each unit groups its ordered steps into focused lessons (`concept`, `interactive`, `code`, or `review`).
   - **Strict invariant:** concatenating `step_ids` across a unit's `lessons` must equal `[s["id"] for s in unit["steps"]]` in exact teaching order. Every step belongs to exactly one lesson.
3. **Stacked Micro-Beats (`beats` inside `story_concept` and `viz` steps):**
   - Break every `story_concept` step into **3 to 5 tiny progressive micro-beats** revealed step by step so the learner never stares at a wall of text.
   - Keep every `md` beat to **25-55 words** (2-3 natural sentences covering ONE single idea or concrete mini-example).
   - Alternate cleanly across three beat types:
     - `{"md": "..."}`: one bite-sized intuition, concrete example, or equation.
     - `{"callout": {"kind": "bridge"|"warning"|"misconception", "title": "...", "body": "..."}}`: its own focused card, never buried under four paragraphs.
     - `{"check": {"prompt": "...", "options": ["...", "..."], "correct": 0, "feedback": ["...", "..."]}}`: lightweight 1-tap inline intuition micro-check (2-3 balanced options, warm 1-sentence feedback per option) so the learner interacts every 15-20 seconds and stays engaged.
   - Keep `body_md` populated alongside `beats` for backwards compatibility with older renderers.

---

## 2. Prerequisites, Domain-Agnostic Framing & Human Voice

1. **Declare assumed skills up front.** State the exact prerequisites at the start of the course (e.g., Python functions, basic probability, autograd) or offer a 60-second diagnostic warm-up.
2. **Teach the concept first, then the running project.** Never assume the learner already knows your codebase or domain shorthand (like "Slopoly"). Open every new idea with universal everyday intuition (riding a bike, playing a board game, picking dinner, coaching a match), then land a concrete plain-English Monopoly example, and mention the Python project environment only when tying to code or masks.
3. **Never lean on an ungrounded concept.** Before any step uses a symbol, term, or mechanism, an earlier beat must have landed *the concrete idea and its name together*.
4. **Given-New sentence cohesion (Gopen & Swan).** Start each sentence with the familiar object, state, or value the reader already holds; land the new idea at the end of the sentence (the stress position). Keep subject and verb close together.
5. **Warm, flowing human voice (`emil-unslop-writing`).** Plain words over stiff textbook jargon, **zero em dashes**, zero clipped 5-word robot staccato, zero promotional adjectives, varied sentence rhythm, and concrete consequences over vague claims.

---

## 3. Unit Arc: Everyday Intuition Bet -> Discovery -> Deferred Reveal

Every unit follows a 5-stage arc:

1. **Opening Intuition Bet (`kind: "bet"`):**
   - Ask one **self-contained, zero-jargon everyday curiosity question** that any smart beginner can reason about immediately without knowing any terminology from the unit yet (for example: *"If your favorite pizza shop is closed tonight, does your chance of picking tacos go up even though tacos did not get any tastier?"*).
   - **Zero robotic UX meta-talk:** never write *"We will lock it in without spoiling the answer and come back to it at the end of the unit."* Instead, give Kubo a brief warm 1-liner in `story` (e.g., *"Quick gut check before we jump in."*) and a warm 1-sentence `ack` shown inline after the learner taps an option (e.g., *"Good instinct. Let's test it out."*).
   - Keep `options` simple (`["Yes", "No", "Not sure yet"]`). Do not grade or spoil the bet here.
2. **Concreteness Fading (`story_concept` beats -> `viz` -> `numeric` / `mcq`):**
   - Carry **one recurring concrete domain case** (e.g., buying or passing on a street in Monopoly) through four progressive layers:
     1. Everyday intuition and plain-English concrete example (`story_concept` micro-beats)
     2. Interactive visual manipulable (`viz`)
     3. Visible arithmetic on small numbers (`numeric` hand-check)
     4. Formal notation and PyTorch/Python code (`code` / `live_lab`)
3. **Contrasting Cases & Predict-Observe-Explain (`poe`):**
   - Before naming a theorem or bug fix, show two contrasting cases (e.g., termination vs. timeout, sparse vs. cash-hoard shaping) so the learner feels *why* the formal rule exists.
4. **Deferred Bet Reveal + Active Debrief (`debrief`):**
   - Replay the learner's exact opening bet verbatim (*"At the start of this unit you bet: Yes"*), connect the everyday scenario directly to the unit's formal evidence, and land the crisp takeaway.
   - Prompt the learner to close the tab and write 3-6 short concepts in their own words (never draft notes for them).
5. **Delayed Retrieval & Interleaving (`cards` / Anki SRS):**
   - Unlock cards *after* concept exposure (not on step 1).
   - Require unaided recall before rating. Interleave easily confused pairs across units (e.g., termination vs. truncation, clip fraction vs. zero-gradient branch).

---

## 4. Interactive Visualization Rules (Brilliant.org Craft)

1. **One dominant canvas, one primary control first.** Resist multi-panel dashboards. Start with one clean spatial/geometric diagram and one direct manipulation; reveal secondary parameters on demand.
2. **Spatial contiguity (Mayer).** Put labels, values, and annotations *directly on the visual marks*, not in distant legends.
3. **Color-coded variable continuity (Signaling).** Keep semantic colors consistent across the board diagram, live numbers, equation terms, and code comments.
4. **Immediate visual cause-and-effect + keyboard parity.** Every draggable mark has a focusable input/slider equivalent and crisp `tabular-nums` readouts.
5. **Verify every reference number by script.** Never hand-estimate numbers shown in text or visualizers; verify every displayed equation and example programmatically.

---

## 5. Quiz & Hint Design Rules

- **Balanced MCQ and check options:** Match word and character length across options (the right answer must NOT be systematically longest or most detailed). Vary correct positions evenly (`0`, `1`, `2`). Use plausible same-scope distractors.
- **Progressive hints:** Hint 1 = guiding question -> Hint 2 = one concrete observation or formula -> Hint 3 = minimal structural skeleton (never give away the whole answer on Hint 1).
- **Separate fluency from storage strength:** Inline micro-checks and immediate feedback during practice build focus and fluency; delayed, unaided Anki recall and novel transfer questions build durable storage strength.

---

## 6. Primary-Source Citation Discipline

- Every claim-bearing concept step carries a compact `sources` list: `[{"label": "...", "url": "...", "why": "..."}]` pointing to the exact section of an authoritative textbook, paper, or reference implementation.
- Explicitly separate:
  - **Theorem assumptions** (e.g., Ng et al. potential shaping requires policy-independent terminal potential),
  - **Practical implementation variants** (e.g., CleanRL per-minibatch advantage normalization vs. rollout normalization), and
  - **Measured empirical results** (never invent unverified percentage improvements!).

---

## 7. Big-Picture Orientation, Taxonomy & Course Metadata

1. **Big-Picture Orientation & Taxonomy Early.** Before diving into formal equations, dedicate an early lesson in Unit 1 to the broader map of the field (for example, Model-Free vs. Model-Based, Value-Based vs. Policy-Based vs. Actor-Critic, and On-Policy vs. Off-Policy in RL). Explicitly explain *why* the course focuses on its primary method over credible alternatives and name the standard ecosystem libraries learners will meet in practice (such as Gymnasium, Stable-Baselines3, and CleanRL). Open every subsequent unit's first concept step with one short beat placing that unit back on the big map.
2. **Interactive-First Pacing (Playground Before Notation).** Whenever a core mechanism or trade-off can be experienced directly (such as the agent-environment loop or exploration vs. exploitation), put a clickable visual playground *before* formal notation. Let the learner poke controls, notice cause and effect, and build intuition first, then attach standard terminology and equations to what they just saw.
3. **Concise Course Descriptions (150-180 characters).** Keep top-level `COURSE_DESCRIPTION` metadata between 150 and 180 characters (hard cap 185) so catalog cards stay crisp and unclipped on desktop and mobile. State the learning arc, bite-sized format, and hands-on practice modes in two plain sentences.

---

## 8. Course JSON Contract (`schema_version: 1`)

Every Delightful Learn course bundle (`public.courses.content`) conforms to:
```json
{
  "schema_version": 1,
  "meta": { "slug": "...", "title": "...", "description": "..." },
  "districts": [
    {
      "id": "U1",
      "chapter": "Unit Title",
      "color": "#16A34A",
      "lessons": [
        {
          "id": "u1_l1",
          "title": "Lesson title",
          "kind": "concept",
          "est_minutes": 4,
          "step_ids": ["u1_bet", "u1_s1", "u1_debrief"]
        }
      ],
      "steps": [
        {
          "id": "u1_bet",
          "kind": "bet",
          "title": "Before we start: ...",
          "story": "Quick gut check before we jump in.",
          "prompt": "Everyday zero-jargon question?",
          "options": ["Yes", "No", "Not sure yet"],
          "ack": "Good instinct. Let's test it out."
        },
        {
          "id": "u1_s1",
          "kind": "story_concept",
          "title": "...",
          "story": "...",
          "body_md": "...",
          "beats": [
            { "md": "One focused idea in 25-55 words." },
            {
              "check": {
                "prompt": "Quick intuition check?",
                "options": ["Option A", "Option B"],
                "correct": 0,
                "feedback": ["Warm confirmation.", "Warm gentle correction."]
              }
            },
            {
              "callout": {
                "kind": "bridge",
                "title": "Mental bridge",
                "body": "Focused callout in 25-55 words."
              }
            }
          ],
          "sources": [{ "label": "...", "url": "...", "why": "..." }]
        },
        {
          "id": "u1_debrief",
          "kind": "debrief",
          "title": "...",
          "bet_step_id": "u1_bet",
          "bet_answer": "Yes",
          "bet_reveal_md": "...",
          "obsidian_prompt": "Close this tab...",
          "obsidian_concepts": ["..."]
        }
      ]
    }
  ],
  "cards": [{ "card_id": "U1-1", "module": "U1", "front": "...", "back": "..." }],
  "lab_snapshots": {},
  "browser_checks": {}
}
```
