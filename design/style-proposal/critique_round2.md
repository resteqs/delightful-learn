# Codex critique of build round 2: 8/10 overall

Scores: objects 7.5, nodes 8, palettes 8, layout/type/copy 7.5, AI-slop signs 8.5, overall 8.
Accepted deviations: lift 4 (better than 12), ground #171924, pure black text on Dracula's bright controls.

Evidence
- Objects: floor projections, coin stacks, medal rims and ice flake improved; elongated black silhouettes now rival the smaller collectibles, especially in the toolbar.
- Nodes: 34x24 puck and fixed base survive the press, ground and dark Done check work; the full white ring reads like keyboard focus; Tokyo Night lock is 2.66:1.
- Palettes: all 11 displayed pairs pass on all 14 presets (lowest 4.526:1, Dracula) and in all sampled recipe configs (lowest 4.538:1); glyph contrast unchecked, role collisions visible.
- Layout: Kubo and the lesson lead, Plus Jakarta reads well; phone layout overflows; hero offers three inert actions with competing meanings.
- Slop: custom art feels authored; round-number bookkeeping, repetitive "Leave" copy and pretend lesson actions still feel assembled.
- Presets: Slate too close to Brand; Sage competes with green; Olive hardest green-on-green; Sand hardest gold-on-gold. Nord filled actions only 1.02:1 apart; Tokyo Night Locked weak; Gruvbox orange Current crowds gold Done.
- Regressions: round 1 collectibles had more visual weight vs boxes and more compact shadows; round 1's full palette lesson showed more context than the new button/B-row sampler; the new hero overflows wider on mobile.

Ranked fixes (do all, in order)
1. Responsive: at 320/360/390px the document is 440px wide. Under 600px: 16px page inset; .ph gets a full-width brand row with the three stats evenly spaced below; .strip columns repeat(3,minmax(0,1fr)) and artwork min(100%,80px); .gen/.sample tracks minmax(0,1fr); palette controls above the sample on mobile. Retest with details open and fonts loaded.
2. Collectible staging: keep lift 4 and the physical casts, but fit each symbol to its measured body-plus-shadow bounds with 4 SVG units of padding instead of forcing S=.72 into 64. Start plates at S=.85, align world contact/hover to a common visual baseline, target about 52-60 CSS px of coloured body in the 112px gallery slot (small pieces like the bolt intentionally narrower).
3. Shadow weight: keep one vector and hard fills; try LIGHT_LEN=.40 across boxes, plates and pucks; tune floor/shadow toward #141622/#0a0c13 in the default gallery; use a body-only variant in the 28-32px stat bar where the long cast reads as a second glyph, full casts in hero strip and gallery; fix the stale "12 below" comment.
4. Node states: keep 34/24, base y46, lips 8/2, #171924 ground, dark gold check. Replace the full-body white stroke with a 1.5-unit face ring inset 3 units; reserve an external ring for real keyboard focus. Where accent vs Done is below 1.7:1, use a neutral Current face with an accent ring and keep the bars (Sand 1.09:1, Gruvbox 1.56:1).
5. Text and glyph audit: keep the 11 text checks; add ink-2/body and ink/raised rows plus 3:1 checks for lock/overlay and filled-control boundaries; derive a lock glyph token with ensure(ink-3, overlay, 3) and keep the visible Locked label; report named failures and thresholds separately.
6. Role collisions: keep the tokens; when accent vs go is below 1.7:1, give the secondary action an outline treatment and pair success with a check icon and explicit label instead of two sibling filled controls (Sage 1.47, Olive 1.47, Nord 1.02). The demo should show success and incorrect states together.
7. Slider context: editing during Dracula silently resumes the prior generated palette (Sand -> Dracula -> slider starts from Sand). Show "Editing resumes Sand and amber as a custom recipe" above the sliders dynamically, keep preserved values, and announce the newly applied theme in the sample with a polite live region.
8. Hero and copy: title "Delightful Learn style proposal"; lede "Try a lesson, then compare its colours and rewards"; the hero becomes one answered-lesson state with the accurate answer "Multiply by γ once per step" and one Continue action (or clearly a static preview); move the 34x24 construction specs into Object rules so the artwork leads. Also drop the repetitive "Leave:" pattern and round-number bookkeeping copy.
