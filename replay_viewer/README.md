# Replay viewer

Turns Tacticus replay files into an animated video: the battle map, round portraits, moves, attacks, abilities, deaths, popups, a
text log with damage and roll luck, the tier and your team. Local only. `out/` holds game art and is gitignored.

    python3 make_video.py "<quest>/gallery.json" [--music song.mp3] [--speed 1.5] [--only m1.txt] [--all-takes] [--loadout l.json] [--stills]

Needs the gallery skill in ~/src/kharnage-replays (sprite rules, quest lookup), node with `canvas` and `tsx` (this repo), ffmpeg.

- `prep.py` replay -> scene.json, from each message's `OutputStream` (the engine's log) and `RngEvents` (rolls). Nothing is simulated.
- `board.ts` map image and hex centres (hex_map_core). `draw.js` the animation, shared by `render.mjs` (mp4) and `view.html` (preview).
- Equipment isn't in replays: `--loadout` takes `{"<unit id>": [{"id": "I_Crit_M001", "level": 11}]}`.
- Crits and blocks chain (hit k needs all earlier ones), so the expected counts use chance**k.
- A hit shows a damage roll only when its amount can be tied to one; hits changed by shields or damage reduction don't.
