#!/usr/bin/env python3
"""Convert every playable character and Machine of War to GLB for the viewer.

usage (from the repo root):
    unitypy/bin/python3 -I model_viewer/build_models.py [--only unitId ...] [--detail mid|low]
                                                        [--bundles DIR --assets DIR]

Conversion itself is export-replay-models.py (kept next to this file, not in git). By default this
converts the 1.45 marketing build: bundles from client145/ (its StreamingAssets/Bundles/units), names
and the unit list from extracted_assets_145_marketing. Give --bundles and --assets together for
another version.
"""
import argparse
import csv
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.dont_write_bytecode = True
sys.path.append(str(HERE))
from pbr_maps import add_maps  # noqa: E402


def load_exporter():
    path = HERE / 'export-replay-models.py'
    if not path.exists():
        sys.exit(f'missing {path} - copy the exporter script there')
    spec = importlib.util.spec_from_file_location('export_replay_models', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def playable_units(assets):
    config = json.loads((assets / 'text_assets/GameConfig').read_text(encoding='utf-8'))
    lineup = config['clientGameConfig']['units']['lineup']
    with open(assets / 'monobehaviour/visuals.csv', newline='', encoding='utf-8') as f:
        visuals = {row[0]: row[1] for row in csv.reader(f) if len(row) > 1}
    i2 = json.loads((assets / 'monobehaviour/I2Languages_en.json').read_text(encoding='utf-8'))
    names = {t['Term']: t['Languages'][0] for t in i2['mSource']['mTerms'] if t['Languages']}
    for unit_id, unit in lineup.items():
        yield {
            'id': unit_id,
            'name': names.get(f'Units/{unit_id}_Name') or unit_id,
            'faction': unit.get('FactionId', ''),
            'mow': 'MachineOfWar' in (unit.get('traits') or []),
            'stem': visuals.get(f'{unit_id}_visual'),
        }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--bundles', type=Path, default=HERE / 'client145/Bundles')
    ap.add_argument('--assets', type=Path, default=REPO / 'extracted_assets_145_marketing')
    ap.add_argument('--detail', choices=['mid', 'low'], default='mid', help='mid is the most detailed')
    ap.add_argument('--only', nargs='+', help='unit ids to (re)convert; other entries are kept')
    args = ap.parse_args()

    exporter = load_exporter()
    if not (args.bundles / 'units').is_dir():
        sys.exit(f'no units folder in {args.bundles}')
    out = HERE / 'build'
    (out / 'units').mkdir(parents=True, exist_ok=True)
    index = out / 'units.json'
    done = {u['id']: u for u in json.loads(index.read_text())['units']} if args.only and index.exists() else {}
    failed = {}
    if not args.only:  # a full build must not leave another version's models behind
        for old in (out / 'units').glob('*.glb'):
            old.unlink()

    units = [u for u in playable_units(args.assets) if not args.only or u['id'] in args.only]
    for i, unit in enumerate(units, 1):
        try:
            if not unit['stem']:
                raise ValueError('no model name in visuals.csv')
            info = exporter.export_unit(args.bundles, unit['stem'], out / 'units', args.detail, add_maps)
            done[unit['id']] = {**unit, 'scale': info['scale'] or 1, 'clips': sorted(info['clips']),
                                'detail': info['detail'], 'verts': info['verts'], 'tracks': info['tracksKept'],
                                'source': args.assets.name,
                                'materials': info['materials'], 'mapped': info['mapped']}
        except Exception as e:  # one broken unit must not stop the batch
            failed[unit['id']] = f'{type(e).__name__}: {e}'
        if i % 20 == 0:
            print(f'  {i}/{len(units)}', flush=True)

    index.write_text(json.dumps({'units': sorted(done.values(), key=lambda u: u['name'].lower())}, indent=1) + '\n')
    print(f'{len(done)} units in {index}, {len(failed)} failed')
    for unit_id, why in failed.items():
        print(f'  FAILED {unit_id}: {why}')


if __name__ == '__main__':
    main()
