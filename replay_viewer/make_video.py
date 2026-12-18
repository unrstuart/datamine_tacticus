#!/usr/bin/env python3
"""Make the replay video for a quest from its gallery.json (the same config the walkthrough page is built from).

  python3 make_video.py "<quest>/gallery.json"                      every battle, Common 1 up to Mythic 1, one mp4
  python3 make_video.py "<quest>/gallery.json" --only m1.txt        just these replays
  ... --music song.mp3   loop it under the whole video      --speed 1.5   faster      --all-takes   every replay of a battle
  ... --loadout loadout.json   {"<unit id>": [{"id": "I_Crit_M001", "level": 11}, ...]}
  Writes out/<quest>/<quest>.mp4 and <quest>.chapters.txt (YouTube chapter list; also embedded in the mp4).
  ... --stills           no video: just a few PNGs per battle, to check the picture
"""
import argparse
import csv
import json
import os
import subprocess

import prep

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('gallery')
    parser.add_argument('--only', nargs='+', default=[])
    parser.add_argument('--all-takes', action='store_true')
    parser.add_argument('--music')
    parser.add_argument('--speed', type=float, default=1.0)
    parser.add_argument('--loadout')
    parser.add_argument('--stills', action='store_true')
    args = parser.parse_args()

    cfg = json.load(open(args.gallery))
    replays_dir = os.path.expanduser(cfg['replays_dir'])
    name = os.path.splitext(cfg.get('page', 'quest.html'))[0]
    out_dir = os.path.join(HERE, 'out', name)
    os.makedirs(out_dir, exist_ok=True)
    loadout = json.load(open(args.loadout)) if args.loadout else {}

    rows = list(csv.DictReader(open(os.path.expanduser(cfg['csv']), newline='')))
    extra = {f for g in cfg.get('replay_groups', {}).values() for f in g.get('replays', [])}
    if args.only:
        rows = [r for r in rows if r['filename'] in args.only]
    elif not args.all_takes:
        rows = [r for r in rows if r['filename'] not in extra]
    rows.sort(key=lambda r: (prep.bg.source_index(cfg, r['title']), r['filename'] in extra))

    assets = prep.Assets(cfg)
    videos, labels = [], []
    for row in rows:
        stem = os.path.splitext(row['filename'])[0]
        scene = prep.build_scene(os.path.join(replays_dir, row['filename']), cfg, out_dir, loadout, assets)
        scene_path = os.path.join(out_dir, f'{stem}.scene.json')
        json.dump(scene, open(scene_path, 'w'))
        with open(os.path.join(out_dir, f'{stem}.scene.js'), 'w') as f:
            f.write('window.SCENE=' + json.dumps(scene) + ';')
        print(f'{scene["tier"]["label"]} ({row["filename"]}): {len(scene["steps"])} steps   preview: '
              f'file://{HERE}/view.html?scene=out/{name}/{stem}.scene.js', flush=True)
        command = ['node', os.path.join(HERE, 'render.mjs'), scene_path]
        if args.stills:
            command += [os.path.join(out_dir, stem), '--stills', '0.5,8,20']
        else:
            videos.append(os.path.join(out_dir, f'{stem}.mp4'))
            labels.append(scene['tier']['label'])
            command += [videos[-1], '--speed', str(args.speed)]
        subprocess.run(command, check=True)
    if assets.missing:
        print('missing sprites:', ', '.join(sorted(assets.missing)))
    if args.stills or not videos:
        return

    final = os.path.join(out_dir, f'{name}.mp4')
    listing = os.path.join(out_dir, 'concat.txt')
    with open(listing, 'w') as f:
        f.writelines(f"file '{v}'\n" for v in videos)
    if len(videos) == 1 and not args.music:   # one battle on its own: leave the quest video alone
        return
    lengths = [float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', v],
                                    capture_output=True, text=True, check=True).stdout) for v in videos]
    total = sum(lengths)
    # Chapters, one per video: a YouTube-style list to paste or import, and the same marks inside the mp4.
    starts = [sum(lengths[:i]) for i in range(len(videos))]
    seen = {}
    for i, label in enumerate(labels):   # --all-takes: "Mythic 1", "Mythic 1 (take 2)", ...
        seen[label] = seen.get(label, 0) + 1
        if seen[label] > 1:
            labels[i] = f'{label} (take {seen[label]})'
    with open(os.path.join(out_dir, f'{name}.chapters.txt'), 'w') as f:
        for start, label in zip(starts, labels):
            minutes, seconds = divmod(int(start), 60)
            hours, minutes = divmod(minutes, 60)
            f.write((f'{hours}:{minutes:02}' if hours else f'{minutes}') + f':{seconds:02} {label}\n')
    metadata = os.path.join(out_dir, 'chapters.ffmeta')
    with open(metadata, 'w') as f:
        f.write(';FFMETADATA1\n')
        for start, length, label in zip(starts, lengths, labels):
            f.write(f'[CHAPTER]\nTIMEBASE=1/1000\nSTART={round(start * 1000)}\nEND={round((start + length) * 1000)}\ntitle={label}\n')
    command = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listing, '-i', metadata]
    if args.music:
        command += ['-stream_loop', '-1', '-i', os.path.expanduser(args.music), '-map', '0:v', '-map', '2:a', '-c:v', 'copy',
                    '-c:a', 'aac', '-b:a', '192k', '-af', f'afade=t=out:st={max(0, total - 3):.2f}:d=3', '-t', f'{total:.2f}']
    else:
        command += ['-map', '0:v', '-c', 'copy']
    command += ['-map_chapters', '1']
    subprocess.run(command + [final], check=True)
    print('->', final)


if __name__ == '__main__':
    main()
