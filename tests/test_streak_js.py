"""app.js side of the streak calendar: month grid, day states, milestone marker and labels.

The scenarios mirror tests/test_streak_history.py (Python) and tests/streak_pglite.test.mjs
(SQL): the practice log is the truth, the current run reconstructs months it does not reach, and
days with no data are never invented.
"""

from tests.test_static_auth import run_browser_js



def test_month_grid_reads_the_log_marks_frozen_today_and_future():
    run_browser_js(r"""
        const today = "2026-11-29";
        const g = { streak_days: 4, last_streak_days: 4, last_active_date: today, streak_freezes: 0,
          streak_frozen_dates: ["2026-11-27"],
          practice_dates: ["2026-11-25", "2026-11-26", "2026-11-28", "2026-11-29"] };
        const nov = streakMonthGrid(g, "2026-11", today);
        const cell = (d) => nov.weeks.flat().find((c) => c?.date === `2026-11-${String(d).padStart(2, "0")}`);
        assert.equal(nov.weeks.length, 6, "November 2026 fills six week rows, Monday-first");
        assert.equal(nov.weeks[0].filter((c) => !c).length, 6, "the month starts on a Sunday");
        assert.equal(cell(25).status, "done", "logged day reads as practiced");
        assert.equal(cell(27).status, "iced", "a frozen day reads as ice");
        assert.equal(cell(29).status, "done", "today is practiced once the log has it");
        assert.equal(cell(24).status, "missed", "a past day with no data is honestly missed");
        assert.equal(nov.practiced, 4, "the month tile counts the practiced days");
        assert.equal(nov.frozenUsed, 1, "the month tile counts the frozen days");
        const dec = streakMonthGrid(g, "2026-12", today);
        assert.equal(dec.weeks.flat().find((c) => c?.date === "2026-12-05").status, "upcoming", "future days read as ahead");
        assert.equal(dec.practiced, 0);
    """)


def test_months_before_the_log_fall_back_to_the_reconstructed_run():
    run_browser_js(r"""
        const today = "2026-11-29";
        // An existing learner with no log yet: the calendar seeds from the current run only.
        const g = { streak_days: 3, last_streak_days: 3, last_active_date: today, streak_freezes: 0,
          streak_frozen_dates: [], practice_dates: [] };
        const nov = streakMonthGrid(g, "2026-11", today);
        const cell = (d) => nov.weeks.flat().find((c) => c?.date === `2026-11-${String(d).padStart(2, "0")}`);
        assert.equal(cell(29).status, "done");
        assert.equal(cell(28).status, "done");
        assert.equal(cell(27).status, "done");
        assert.equal(cell(26).status, "missed", "days before the run are never invented");
        // Once a log exists, run days before its first entry keep the seed; the log rules after.
        const logged = { ...g, practice_dates: ["2026-11-29"] };
        assert.equal(streakMonthGrid(logged, "2026-11", today).weeks.flat()
          .find((c) => c?.date === "2026-11-28").status, "done", "run day before the log start stays seeded");
        assert.equal(streakMonthGrid({ ...g, streak_days: 2, last_streak_days: 2, practice_dates: ["2026-11-28", "2026-11-29"] }, "2026-11", today)
          .weeks.flat().find((c) => c?.date === "2026-11-27").status, "missed", "no data after the log starts stays missed");
    """)


def test_the_pager_is_bounded_by_known_data_and_the_current_month():
    run_browser_js(r"""
        const today = "2026-11-29";
        assert.equal(monthKeyOf(today), "2026-11");
        assert.equal(shiftMonthKey("2026-11", -1), "2026-10");
        assert.equal(shiftMonthKey("2026-12", 1), "2027-01");
        assert.equal(shiftMonthKey("2026-03", -15), "2024-12");
        const g = { streak_days: 2, last_streak_days: 2, last_active_date: today, streak_freezes: 1,
          streak_frozen_dates: ["2026-10-31"], practice_dates: ["2026-11-28", "2026-11-29"] };
        assert.deepEqual(streakMonthRange(g, today), { min: "2026-10", max: "2026-11" });
        const empty = { streak_days: 0, last_active_date: "", streak_freezes: 0, streak_frozen_dates: [], practice_dates: [] };
        assert.deepEqual(streakMonthRange(empty, today), { min: "2026-11", max: "2026-11" }, "a fresh learner cannot page away");
    """)


def test_the_milestone_marker_lands_on_the_milestone_day_with_a_label():
    run_browser_js(r"""
        const today = "2026-11-29";
        // 5 practiced days today: the 7-day flame is two days of practice away, on 2026-12-01.
        const m = streakMilestone({ streak_days: 5, last_active_date: today }, today);
        assert.deepEqual([m.days, m.toGo, m.date, m.label], [7, 2, "2026-12-01", "7-day flame"]);
        assert.equal(streakMilestoneInMonth(m, "2026-11", today), "", "not in the shown month");
        assert.equal(streakMilestoneInMonth(m, "2026-12", today), "2026-12-01", "pinned on its day in December");
        // Not practiced yet today: today's practice counts, so the marker sits one day closer.
        const open = streakMilestone({ streak_days: 5, last_active_date: "2026-11-28" }, today);
        assert.equal(open.date, "2026-11-30");
        // A fresh learner aims at the first milestone; a 30-day streak has none left.
        assert.equal(streakMilestone({ streak_days: 0, last_active_date: "" }, today).label, "3-day flame");
        assert.equal(streakMilestone({ streak_days: 30, last_active_date: today }, today), null);
        // The grid cell label names the marker next to the day.
        const cell = { date: "2026-12-01", status: "upcoming", day: 1 };
        assert.equal(streakDayAriaLabel(cell, m), "Tuesday, December 1: no practice yet, 7-day flame marker");
        assert.equal(streakDayAriaLabel(cell, null), "Tuesday, December 1: no practice yet");
    """)


def test_every_day_carries_one_status_label_and_today_is_marked():
    run_browser_js(r"""
        const today = "2026-11-29";
        for (const [status, text] of [["done", "practiced"], ["iced", "covered by a Streak Freeze"],
            ["today", "today, not practiced yet"], ["upcoming", "no practice yet"], ["missed", "no practice recorded"]]) {
            assert.equal(streakDayStatusText(status), text);
        }
        assert.equal(streakDayAriaLabel({ date: "2026-11-27", status: "iced", day: 27 }, null),
            "Friday, November 27: covered by a Streak Freeze");
        const g = { streak_days: 1, last_streak_days: 1, last_active_date: "2026-11-28", streak_freezes: 0,
          streak_frozen_dates: [], practice_dates: ["2026-11-28"] };
        const nov = streakMonthGrid(g, "2026-11", today);
        assert.equal(nov.weeks.flat().find((c) => c?.isToday).date, today, "today is flagged in the grid");
    """)


def test_runs_join_inside_a_week_row_and_break_across_rows():
    run_browser_js(r"""
        const today = "2026-11-29";
        // Nov 20-23 runs Fri, Sat, Sun, then across the Sunday-to-Monday row break.
        const g = { streak_days: 4, last_streak_days: 4, last_active_date: "2026-11-23", streak_freezes: 0,
          streak_frozen_dates: [], practice_dates: ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"] };
        const nov = streakMonthGrid(g, "2026-11", today);
        const flat = nov.weeks.flat();
        const at = (d) => flat.findIndex((c) => c?.date === `2026-11-${String(d).padStart(2, "0")}`);
        assert.equal(streakJoinClass(flat, at(21)).trim(), "join-prev join-next next-done", "mid-run days band both ways");
        assert.equal(streakJoinClass(flat, at(22)), " join-prev", "Sunday ends the band inside its row");
        assert.equal(streakJoinClass(flat, at(23)), "", "Monday starts the next row with no band across");
    """)


def test_applyDailyActivity_records_the_practice_log_once_per_day_capped_at_365():
    run_browser_js(r"""
        const today = "2026-11-29";
        const progress = { streak_days: 3 };
        const w = normalizeWallet({ streak_freezes: 0, streak_frozen_dates: [],
          last_active_date: "2026-11-28", practice_dates: ["2026-11-28"] });
        applyDailyActivity(w, progress, today);
        assert.equal(progress.streak_days, 4);
        applyDailyActivity(w, progress, today);  // same-day activity applies once
        assert.equal(progress.streak_days, 4, "the streak only extends once per day");
        assert.deepEqual(w.practice_dates, ["2026-11-28", today], "one log entry per practiced day");
        // A wallet already at the cap keeps the newest 365 dates after another practiced day.
        const dates = Array.from({ length: 365 }, (_, i) => day(i - 365, today));  // oldest .. yesterday
        const full = normalizeWallet({ streak_freezes: 0, streak_frozen_dates: [], last_active_date: "", practice_dates: dates });
        applyDailyActivity(full, { streak_days: 0 }, today);
        assert.equal(full.practice_dates.length, 365);
        assert.equal(full.practice_dates.at(-1), today, "today's practice is the newest entry");
        assert.equal(full.practice_dates.at(-2), day(-1, today));
        assert.equal(full.practice_dates[0], day(-364, today), "the oldest entry drops off the cap");
    """)
