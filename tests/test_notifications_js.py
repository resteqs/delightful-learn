"""app.js side of the Delightful notification cards: tiers, queue, merge, dwell pause, reduced motion
and the friend watch diff (no duplicates across reloads). The scenarios run against the same
NODE_HARNESS as the other app.js suites, with a minimal DOM stand-in for the toast container."""

from tests.test_static_auth import run_browser_js

# A tiny DOM: the container, elements with classList/listeners/children, and nothing else app.js
# needs for the notification code paths.
DOM = r"""
  class FakeEl {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.className = ""; this.innerHTML = ""; this.textContent = "";
      this.attributes = {}; this.listeners = {}; this.parentNode = null;
      this.classes = new Set();
      this.classList = {
        add: (...names) => names.forEach((name) => this.classes.add(name)),
        remove: (...names) => names.forEach((name) => this.classes.delete(name)),
        contains: (name) => this.classes.has(name),
      };
      this.query = {};
    }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    dispatch(type, event) { (this.listeners[type] || []).slice().forEach((fn) => fn(event)); }
    setAttribute(key, value) { this.attributes[key] = value; }
    querySelector(selector) { return (this.query[selector] = this.query[selector] || new FakeEl("button")); }
    remove() {
      if (!this.parentNode) return;
      const at = this.parentNode.children.indexOf(this);
      if (at >= 0) this.parentNode.children.splice(at, 1);
      this.parentNode = null;
    }
  }
  const container = new FakeEl("div");
  document.createElement = (tag) => new FakeEl(tag);
  document.getElementById = (id) => (id === "toast-container" ? container : null);
  document.hidden = false;
  state.data = { gamification: { sound_enabled: false } };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const titles = () => container.children.map((el) => el.innerHTML);
  const has = (html, needle) => assert.ok(html.includes(needle), `missing "${needle}" in ${html}`);
  const no = (html, needle) => assert.ok(!html.includes(needle), `unexpected "${needle}" in ${html}`);
  // Tear every card down quickly so the node process does not wait out long dwell timers.
  const flush = async () => {
    for (const entry of [...notifyShown]) { entry.remaining = 1; entry.paused = false; armNotify(entry); }
    await sleep(320);
  };
"""


def test_tier_dwell_and_sound_configuration():
    run_browser_js(DOM + r"""
        assert.deepEqual(Object.keys(NOTIFY_TIERS).sort(), ["boost", "info", "milestone", "social"]);
        assert.deepEqual(NOTIFY_TIERS.info, { dwell: 2900, sound: null });
        assert.deepEqual(NOTIFY_TIERS.boost, { dwell: 5000, sound: null });
        assert.deepEqual(NOTIFY_TIERS.milestone, { dwell: 6000, sound: "achievement" });
        assert.deepEqual(NOTIFY_TIERS.social, { dwell: 8000, sound: null });
        assert.equal(NOTIFY_MAX_VISIBLE, 3);
    """)


def test_cards_carry_role_status_and_render_the_anatomy():
    run_browser_js(DOM + r"""
        notify({ tier: "milestone", key: "ach-x", icon: "trophy", kicker: "Achievement unlocked",
                 title: "First Move (Bronze)", detail: "Complete lesson steps", xp: "+15 gem" });
        const card = container.children[0];
        assert.equal(card.attributes.role, "status", "never assertive, the container is polite");
        assert.match(card.className, /notification tier-milestone/);
        has(card.innerHTML, "notification-icon");
        has(card.innerHTML, "Achievement unlocked");
        has(card.innerHTML, "First Move (Bronze)");
        has(card.innerHTML, "Complete lesson steps");
        has(card.innerHTML, "Dismiss notification");
        notify({ tier: "social", key: "f-1", icon: "users", kicker: "Friend request", title: "Lena wants to be friends.",
                 detail: "@lena is waiting for your answer.", action: { label: "Accept", run: async () => {} } });
        has(container.children[1].innerHTML, "notification-action");
        for (const html of titles()) { no(html, "\u2014"); no(html, "\u00b7"); }
        await flush();
    """)


def test_max_three_visible_with_a_fifo_queue():
    run_browser_js(DOM + r"""
        NOTIFY_TIERS.info.dwell = 40;
        for (let i = 0; i < 5; i++) notify({ tier: "info", key: "n" + i, kicker: "K", title: "card " + i });
        assert.equal(container.children.length, 3, "at most three cards are visible");
        await sleep(420);
        // The first three left in order; the queue refilled strictly FIFO.
        assert.deepEqual(titles().map((html) => (html.match(/card (\d)/) || [])[1]), ["3", "4"]);
        await sleep(500);
        assert.equal(container.children.length, 0, "everything auto-dismissed");
    """)


def test_boost_end_and_next_start_merge_into_one_card():
    run_browser_js(DOM + r"""
        NOTIFY_TIERS.info.dwell = 40;
        NOTIFY_TIERS.boost.dwell = 40;
        notifyBoostState(200, 300);
        assert.equal(container.children.length, 1, "a handover is one event");
        has(titles()[0], "2\u00d7 XP Boost ended.");
        has(titles()[0], "3\u00d7 is running now.");
        // A later state change replaces the same card in place instead of stacking.
        notifyBoostState(300);
        assert.equal(container.children.length, 1);
        has(titles()[0], "3\u00d7 XP Boost ended.");
        no(titles()[0], "running now");
        // Same-key items waiting in the queue collapse too.
        for (let i = 0; i < 3; i++) notify({ tier: "info", key: "v" + i, title: "visible " + i });
        notify({ tier: "info", key: "queued", title: "first version" });
        notify({ tier: "info", key: "queued", title: "second version" });
        await sleep(420);
        assert.equal(container.children.length, 2, "the queued card was replaced, not duplicated");
        has(titles()[1], "second version");
        no(titles()[1], "first version");
        await flush();
        assert.equal(container.children.length, 0);
    """)


def test_dwell_pauses_on_hover_and_focus_and_escape_dismisses():
    run_browser_js(DOM + r"""
        NOTIFY_TIERS.social.dwell = 60;
        notify({ tier: "social", key: "s1", title: "hold still" });
        const card = container.children[0];
        card.dispatch("mouseenter", {});
        await sleep(160);
        assert.equal(container.children.length, 1, "hover pauses the dwell timer");
        card.dispatch("mouseleave", {});
        await sleep(80);
        assert.equal(container.children.length, 1, "the resume keeps the remaining time");
        card.dispatch("focusin", {});
        await sleep(120);
        assert.equal(container.children.length, 1, "keyboard focus pauses the dwell timer");
        card.dispatch("focusout", {});
        await sleep(340);
        assert.equal(container.children.length, 0, "it leaves once nothing holds it");

        notify({ tier: "social", key: "s2", title: "escape me" });
        container.children[0].dispatch("keydown", { key: "Escape" });
        await sleep(260);
        assert.equal(container.children.length, 0, "Escape dismisses the focused card");
    """)


def test_close_and_action_buttons():
    run_browser_js(DOM + r"""
        let accepted = 0;
        notify({ tier: "social", key: "a1", title: "accept me",
                 action: { label: "Accept", run: async () => { accepted += 1; } } });
        const card = container.children[0];
        card.querySelector(".notification-action").dispatch("click", {});
        await sleep(10);
        assert.equal(accepted, 1);
        await sleep(260);
        assert.equal(container.children.length, 0, "a successful action dismisses the card");

        notify({ tier: "social", key: "a2", title: "this one fails",
                 action: { label: "Accept", run: async () => { throw new Error("Nope"); } } });
        const failing = container.children[0];
        failing.querySelector(".notification-action").dispatch("click", {});
        await sleep(30);
        assert.equal(container.children.length, 2, "the card stays, plus a plain error pill");
        assert.equal(container.children[1].className, "toast");
        has(container.children[1].textContent, "Nope");
        failing.querySelector(".notification-close").dispatch("click", {});
        await sleep(260);
        assert.equal(container.children.length, 1, "the close button dismisses the card");
        assert.equal(container.children[0].className, "toast");
    """)


def test_reduced_motion_cards_get_the_still_class():
    run_browser_js(DOM + r"""
        window.matchMedia = () => ({ matches: true });
        notify({ tier: "milestone", key: "rm", title: "calm card" });
        assert.match(container.children[0].className, /notification-still/, "fade only");
        await flush();
    """)


def test_friend_watch_diffs_without_duplicates_across_reloads():
    run_browser_js(DOM + r"""
        NOTIFY_TIERS.social.dwell = 4000;
        state.sbUser = { id: "00000000-0000-4000-8000-000000000009" };
        state.friends = [];
        state.friendRequests = { incoming: [{ username: "lena", display_name: "Lena" }], outgoing: [{ username: "lena" }] };
        syncFriendWatch();
        assert.equal(container.children.length, 1, "a new incoming request is announced once");
        has(titles()[0], "Lena wants to be friends.");
        has(titles()[0], "notification-action");

        syncFriendWatch();  // a reload sees the same request again
        assert.equal(container.children.length, 1, "seen requests are persisted, never re-announced");

        // The other side accepted: the outgoing snapshot turns into a friend.
        state.friendRequests = { incoming: [], outgoing: [] };
        state.friends = [{ username: "lena", display_name: "Lena" }];
        syncFriendWatch();
        assert.equal(container.children.length, 2);
        has(titles()[1], "accepted your friend request");
        syncFriendWatch();  // and again on reload
        assert.equal(container.children.length, 2, "an announced friendship stays announced");

        // A handled request that returns is new again, but merges into the same user's card.
        state.friendRequests = { incoming: [{ username: "lena", display_name: "Lena" }], outgoing: [] };
        state.friends = [];
        syncFriendWatch();
        assert.equal(container.children.length, 2, "same-key cards replace in place");
        has(titles()[0], "Lena wants to be friends.");
        // A different person asking adds a card.
        state.friendRequests = { incoming: [{ username: "lena", display_name: "Lena" },
                                            { username: "mara", display_name: "Mara" }], outgoing: [] };
        syncFriendWatch();
        assert.equal(container.children.length, 3, "a new person is a new card");
        has(titles()[2], "Mara wants to be friends.");
        await flush();
    """)


def test_friend_feed_poll_announces_each_finished_unit_once():
    run_browser_js(DOM + r"""
        const calls = [];
        const recent = new Date(Date.now() - 60000).toISOString();
        state.sbUser = { id: "00000000-0000-4000-8000-000000000009" };
        state.sbClient = { rpc: async (name, args) => {
          calls.push([name, args]);
          if (name !== "friend_feed") throw new Error("unexpected " + name);
          const rows = [{ username: "lena", display_name: "Lena", unit_id: "M1",
                          unit_title: "Value Functions & Bellman", created_at: recent }];
          return { data: rows.filter((row) => row.created_at > args.p_since) };
        } };
        // First call: no cursor stored yet, so the baseline is "now" and the recent row is not news.
        await pollFriendFeed();
        assert.equal(container.children.length, 0, "the first poll is a baseline, not a backlog");
        assert.equal(calls[0][0], "friend_feed");
        // A stored cursor from a previous session announces only newer rows.
        writeFriendWatch("feed_since", new Date(Date.now() - 120000).toISOString());
        await pollFriendFeed();
        assert.equal(container.children.length, 1);
        has(titles()[0], "Lena finished Value Functions &amp; Bellman.");
        await pollFriendFeed();
        assert.equal(container.children.length, 1, "the cursor moved, so no duplicate on the next tick");
        const cursor = readFriendWatch("feed_since");
        assert.equal(cursor, recent, "the cursor advanced to the newest row");
        await flush();
    """)
