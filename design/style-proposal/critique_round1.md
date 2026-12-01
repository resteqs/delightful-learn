# Codex critique of build round 1: 7/10 overall

Scores: objects 7, nodes 7, palettes 6, layout/type/copy 6, AI-slop signs 8 (10 = none), overall 7.

Evidence highlights
- Gem, heart and Kubo read well with real lit faces. The open chest reads like a tray of coins; floating shadows still look like upright stickers.
- Nodes: 34x24 face and 8-unit lip are right, pressed base holds still, but the shadow edge disappears into the dark background and the white Done check is 1.62:1.
- Palettes: all eight displayed pairs pass across all 14 presets (lowest 4.532:1), but 17 of 361 custom hue steps fail at default settings and the audit misses real pairings.
- Layout: the long changelog and two sets of heavy passive cards delay the artwork.
- Slop signs left: repeated card walls, boilerplate, overbroad accessibility claims.
- Preset read: Olive/Grass competes with success green; Sand/Amber crowds Done; Rosé Pine low separation in first two muted ink roles; Dracula identical primary/secondary ink; Gruvbox current/Done crowding.
- Regressions vs round0: medal rims lost their tint ring and look busier with dark concentric lines; the open chest lost visible stacked coin edges; Recipe sliders moved below eleven more choices.

Ranked fixes (do all, in order)
1. Contrast audit: at custom hue 236°, white on #007ad7 is 4.407:1 and seven failures display as "4.5:1". Pick the best of white, darkest neutral and #000; print two decimals plus Pass/Fail; add the real B-badge and raised preset caption pairs (Nord B 3.05:1, selected Catppuccin caption 4.45:1); derive on-danger by the same rule; lift the selected caption against raised.
2. Node states: Done check #5b3b00 on #ffc21f. Keep Current's bars and add a 2px palette-ink outline 3 SVG units outside its face (also when pressed) so amber #fab72a and orange #fe8019 accents stay distinguishable from Done.
3. Floating shadows: replace project-then-translate in plate() with the shared cast-to-floor transform per vertex (world z = v*scale - min(v*scale) + 12, x = u*scale, y = 0 or depth); project and union front, back and wall polygons on z=0, keeping concave cutouts.
4. Open chest: cast body and lid separately and draw both overlapping silhouettes instead of convex-bridging corners; at least two visible coin stacks of 1.3-unit discs; inside walls #4a2408; paint the front lip over buried coins.
5. Puck shadow: keep 34x24, base y46, lip 8/2; floor throw about (+4.8,+4.0) normal and (+1.2,+1.0) pressed on the shared vector; set the node row on a continuous flat #171927 ground with a #05060b shadow in the default palette, and an equivalent ground step in other palettes.
6. Medals and ice: restore each medal's radius-12.5 ring as a 1.4-unit lit-colour stroke, ink only on the outer silhouette and star; simplify the ice flake to six 1.3-unit rays at radius 6.5 with three 0.9-unit fork pairs so it isn't a blob at toolbar size.
7. Palette provenance: rename the group "Radix-inspired pairings"; mark derived tokens individually and show exact source to output colours; give Dracula a distinct published secondary ink or mark it derived; keep Rosé Pine's muted and secondary roles visibly stepped. Reference: https://www.radix-ui.com/colors/docs/palette-composition/composing-a-palette
8. Page hierarchy: after one opening sentence, put the lesson preview with an adjacent Kubo and object strip in the first viewport; sliders directly under Recipe; collapse token details behind "View tokens and contrast"; influences and rules get 1px dividers with no lip, so only buttons and lesson nodes keep the tactile lip.
