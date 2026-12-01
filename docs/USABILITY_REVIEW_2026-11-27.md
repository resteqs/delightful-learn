# Usability review and QA, 2026-11-27

Persona walkthroughs and QA of the local studio (current `course_lib/static`, including the unreleased lesson-completion code from 15:40), run in headless Chrome at 1440×760 and 390×844 against an isolated copy with empty progress. Real `progress/` was not touched. Prototypes for the three biggest open choices are live at <https://resteqs.github.io/course-studio/proto/>.

**Verdict:** The core loop works and the delight layer is real, but three things undercut the "retention through earned delight" value: learners get rewarded for skipping, the checks leak or contradict themselves, and the screens carry generic AI-UI tells that Brilliant does not. None of these are crashes. All are fixable without touching the engine or the contract.

## Fix first (correctness of learning and rewards)

1. **Numeric placeholder leaks answers.** `app.js:6649` hard-codes `placeholder="e.g. 0.81"` for every numeric step. `m0_s4` expects exactly `0.81`; `m6_s1b` (0.86) and `m6_s4b` (0.72) are close. Use a neutral placeholder ("Your answer").
2. **Skipping earns rewards.** Pressing Continue past the agent-loop playground without touching it marks `m0_viz_loop` done and grants *Lab Explorer*. Code lessons let you Continue before Run & Verify; the lesson then shows "Lesson complete!" and the debrief says the learner has the topic "down", while `m0_s6` stays incomplete and the path never marks the lesson done. Gate completion on interaction (or label the button "Skip for now" and award nothing).
3. **Check buttons that lie.** After a wrong answer, Check stays enabled on the same wrong option and can be spammed. On numeric steps Check is enabled with an empty field and does nothing when pressed. Disable until the answer changes / field has a value, or show a nudge.
4. **Unreleased completion screen renders pinned left** at 1440px. Cause: the stage got the class `completion-reward`, which collides with the `+XP` paragraph style (`margin: 0`). (An earlier note here said the XP total was undercounted; that was wrong, the test run had resumed a half-done lesson.)
5. **Notation before intuition contradicts itself.** Lesson 1 shows `π_θ(a|s)`, `θ`, `(x_i, y_i)` on beat 2, then Kubo says "Before we attach formal math notation…" one beat later. Lesson 2 packs DQN, REINFORCE, A2C, PPO, SAC, replay buffer and on/off-policy into ~50 words.

## Fix status (same day)

Fixed in `course_lib/static/app.js` and `course_lib/curriculum.py`, verified in a sandbox browser run, 155 tests passing, `dist_pages/` rebuilt but **not deployed**:

- 1 placeholder now reads "Your answer".
- 2 *Lab Explorer* needs a real interaction (pointer, input or arrow/Enter key inside the playground, or a lab run); untried code steps and labs say "Skip for now"; finishing with open steps says "Lesson finished" and names the open step.
- 3 Check stays disabled after a wrong answer until the learner picks or types something new, and while the number box is empty.
- 4 Completion stage class renamed to `completion-phase-*`; it now centres.
- 5 Lesson 1 beats no longer show `π_θ(a|s)`, `θ` or `(x_i, y_i)`; notation arrives in the policy-gradient unit as before.
- 9 Home shows no leaderboard rank without anyone to rank against; your row shows the course title instead of "Local Studio" (test updated to match).
- 7 (partly) The Boost button says "Use".
- 11 (partly) A broken streak reads "Your streak ended. Finish a lesson step today to start a new one."
- 13 Account button is named "Open settings".
- 14 Progress bar counts finished beats.
- Kubo's two generic filler lines ("Choose the answer you can explain.", "Work through the numbers before checking.") are gone; authored lines stay.

Open, waiting on a decision: 6, 8, 10, 12, the freeze-protected day indicator, answer-position balance, and everything the prototypes cover.

## Fix next (clarity and trust)

6. **Two kinds of question with different rules.** Numbered 1/2 options commit on tap; lettered A/B/C options need Check. Pick one model (see prototype *Answering a check*).
7. **Competing primaries.** Home has two "Start" buttons (lesson and 2× Boost); the playground's green "Next step" sits next to the green footer "Continue".
8. **Two exits, no back.** `×` and "← Back to course" both leave the lesson; there is no way to the previous beat, and the footer exit sits where "Back" usually is.
9. **Fake standing.** Home says `Leaderboard #1` with no friends; the modal lists you 5th behind four demo teammates and labels you "Local Studio" (a banned phrase per the handoff).
10. **Anki before learning.** A fresh learner sees `Anki Cards 11` and "11 cards unlocked" at 0 lessons; the first card asks about non-stationarity, which no lesson has taught yet.
11. **Returning learners get a cold welcome.** A 12-day streak broken by two missed days reads "Finish a lesson step today to light your *first* flame", with no welcome back and no repair offer. With one missed day and a freeze, the missed day shows as an empty dot rather than "protected".
12. **Stats pills look alike but behave differently.** "36 Lessons" is inert; "9 Units", "26 Labs", "77 Cards" are buttons with identical styling.
13. **Account button name.** Accessible name reads "Open settings for Settings".
14. **Progress bar full while checks remain** at the end of lessons; the bar should not reach 100% before the last check is answered.

## Data checks

- 57 multiple-choice checks: correct answer sits in position 1 for 20 of 35 two-option checks (57%); the correct option is uniquely the longest in 32 of 57 (56%, chance is ~44%). Mild, but a pattern a skimmer can learn.
- 12 numeric checks; see finding 1.
- 155 tests pass. No `esm.sh`, no `'unsafe-inline'` in `script-src`, no curriculum strings in `dist_pages/`.

## De-slop (Emil `emil-unslop-design`, compared with Brilliant)

Brilliant's lesson is text on a canvas, one illustration, one Continue. Ours stacks containers and decoration. Remove before restyling:

- Cards inside cards, each with border **and** shadow **and** a 3D lip. Pick one depth cue per surface.
- The stats row (`36 Lessons / 9 Units / 26 Labs / 77 Cards`).
- Uppercase tracked micro-labels (`UP NEXT`, `DAILY QUEST`, `START`, `UNIT 1`).
- The purple left rail on every lesson beat.
- Kubo's speech bubble on every beat with meta lines ("Choose the answer you can explain.", "Work through the numbers before checking.", "Quick gut check before we jump in."). Let Kubo speak when it reacts to the learner.
- An icon in front of nearly every label; pills for nearly every control; glowing dashed rings around the current node; truncated descriptions with ellipses.
- Unchosen indigo for every accent. Keep indigo for Kubo. The prototypes try a point of view taken from the course itself: each unit owns a board property colour, repeated on its path tiles, lesson header and completion card.

Keep: the bespoke unit art, the tactile buttons, Kubo, sounds, the deferred-reveal bet.

## Verified fine (dropped from findings)

Path pucks are `aria-hidden` with labelled label buttons; dialogs trap Tab focus and close on Escape; 17 `prefers-reduced-motion` rules and no `transition: all`; no horizontal overflow at 390px; expired Boosts reset correctly; 2+ missed days with one freeze correctly break the streak.

## Prototypes (compare-variants)

Same task in each, variant 1 is today. Switch with Alt+1/2/3; motion slider and sound toggle in the top bar.

| Prototype | Open choice | Variants |
|---|---|---|
| [Answering a check](https://resteqs.github.io/course-studio/proto/check/) | How an answer is committed and how feedback arrives | Today, Check + sheet, Tap + explain |
| [Finishing a lesson](https://resteqs.github.io/course-studio/proto/finish/) | How much ceremony and information the finish carries | Today, Count-up + chest, Recap first |
| [Course home](https://resteqs.github.io/course-studio/proto/home/) | How many things compete for the first click | Today, One hero + Today rail, Daily session |

After choosing, write the decision and the rejected options in the log, then build the winner properly with `finish-the-slice`. Prototype code is not meant to be merged.

## Not covered

Live Supabase auth and onboarding (invite links), RLS/SQL isolation (needs PGlite per the handoff), the Pyodide runner in static mode, Safari, and real learners. The personas are scripted walkthroughs, not user research.
