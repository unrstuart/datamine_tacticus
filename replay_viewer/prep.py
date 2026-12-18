"""Turn one Tacticus replay into scene.json: everything the renderer draws, with sprite paths resolved.

The replay's messages each carry `OutputStream` (the engine's own log of the action) and `RngEvents` (the rolls), so nothing
is simulated here - this only reads them. Sprite rules, quest battle lookup and tier colours come from the replay gallery's
build_gallery.py in ~/src/kharnage-replays.
"""
import importlib.util
import json
import os
import re
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
GALLERY = os.path.expanduser(os.environ.get(
    'GALLERY_SCRIPT', '~/src/kharnage-replays/.claude/skills/raidman-replay-gallery/scripts/build_gallery.py'))
spec = importlib.util.spec_from_file_location('build_gallery', GALLERY)
bg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bg)

ME, ENEMY = 3, 4   # the player entities in the stream (player ids 11 and 12)
WHITE, GREY, GOLD, RED, BLUE, GREEN = '#f4f4f5', '#9a9aa3', '#ffc107', '#ff5252', '#4ea3ff', '#69d97a'
SIDE_COLOR = {ME: '#6fd3ff', ENEMY: '#ff9f8a'}


class Node:
    def __init__(self, kind, name, entity, source=''):
        self.kind, self.name, self.entity, self.source = kind, name, entity, source
        self.tags, self.children, self.parent = {}, [], None


def parse_stream(text):
    """The OutputStream's indented Group / Action / Tag / Finish_Group lines, as a tree."""
    root = Node('Group', 'root', None)
    stack, last = [root], None
    for line in text.split('\n'):
        line = line.strip()
        if line.startswith('Group=') or line.startswith('Action='):
            m = re.match(r'(Group|Action)=(\w+) Entity=(\w+)(?: Source=(\w*))?', line)
            kind, name, entity, source = m.groups()
            node = Node(kind, name, int(entity) if entity.isdigit() else None, source or '')
            node.parent = stack[-1]
            stack[-1].children.append(node)
            if kind == 'Group':
                stack.append(node)
            last = node
        elif line.startswith('Tag=') and last is not None:
            key, _, value = line[4:].partition(':')
            last.tags[key] = int(value) if re.fullmatch(r'-?\d+', value) else value
        elif line == 'Finish_Group' and len(stack) > 1:
            stack.pop()
            last = stack[-1]
    return root


def walk(node):
    for child in node.children:
        yield child
        yield from walk(child)


def ancestors(node):
    node = node.parent
    while node is not None:
        yield node
        node = node.parent


def pretty(identifier):
    return re.sub(r'(?<=[a-z])(?=[A-Z0-9])', ' ', identifier.replace('_', ' ')).strip()


class Assets:
    def __init__(self, cfg):
        self.assets_dir = os.path.expanduser(cfg['assets_dir'])
        self.sprites = os.path.join(self.assets_dir, 'sprites')
        self.files = {f.lower(): f for f in os.listdir(self.sprites)}
        gameconfig = os.path.join(self.assets_dir, 'text_assets', 'GameConfig')
        self.avatars = bg.load_avatar_ids(gameconfig)
        self.ability_ids = bg.load_ability_ids(gameconfig)
        self.portraits = bg.load_portraits(self.sprites)
        self.terms = bg.load_terms(cfg.get('i2_path'))
        self.battles = bg.load_source_battles(cfg, gameconfig)
        self.missing = set()
        # visuals.csv ("<visual id>_visual,<image name>") is how the game picks an NPC's or summon's art.
        self.visuals = {}
        with open(os.path.join(self.assets_dir, 'monobehaviour', 'visuals.csv')) as f:
            for line in f:
                key, _, image = line.strip().partition(',')
                if key.endswith('_visual'):
                    self.visuals[key[:-7]] = image

    def path(self, name):
        found = self.files.get(name.lower())
        if not found:
            self.missing.add(name)
            return None
        return os.path.join(self.sprites, found)

    def portrait(self, unit, visual=None):
        if unit and 'Decoy' in unit:   # visuals.csv points the decoy at a horror's art
            return self.path('ui_image_RoundPortrait_genes_decoy_01.png')
        for candidate in (unit, visual):
            if not candidate:
                continue
            avatar = self.avatars.get(candidate) or self.avatars.get(bg.plain_unit_id(candidate))
            if avatar and f'ui_image_roundportrait_{avatar}.png'.lower() in self.files:
                return self.path(f'ui_image_RoundPortrait_{avatar}.png')
            found = self.portraits.get(bg.normalize(candidate)) or self.portraits.get(bg.normalize(bg.plain_unit_id(candidate)))
            if found:
                return self.path(found)
        for candidate in (visual, unit):
            image = self.visuals.get(candidate)
            for stem in ('ui_image_RoundPortrait_', 'ui_image_portrait_'):
                if image and f'{stem}{image}.png'.lower() in self.files:
                    return self.path(f'{stem}{image}.png')
        self.missing.add(f'portrait of {unit}')
        return None

    def name(self, unit):
        for candidate in (unit, bg.plain_unit_id(unit)):
            for key in ('_ExtraShortName', '_ShortName', '_Name'):
                if self.terms.get(f'Units/{candidate}{key}'):
                    return re.sub(r'<[^>]+>', '', self.terms[f'Units/{candidate}{key}'])
        return pretty(re.sub(r'^[a-z]+(?:Npc\d|Smn|Boss)?', '', bg.plain_unit_id(unit)) or unit)

    def ability_name(self, ability):
        if ability.endswith('NormalAttack'):
            return 'attack'
        if ability.startswith('Env'):   # EnvFireTileDamage -> "fire"
            return pretty(re.sub(r'^Env|(Ground)?TileDamage$', '', ability)).lower()
        base = ability.split('_')[0]
        for key in (ability, base):
            if self.terms.get(f'Abilities/{key}_Name'):
                return re.sub(r'<[^>]+>', '', self.terms[f'Abilities/{key}_Name'])
        return pretty(ability)

    def ability_icon(self, ability):
        for key in (ability, ability.split('_')[0]):
            if f'ui_icon_ability2_{key}.png'.lower() in self.files:
                return self.path(f'ui_icon_ability2_{key}.png')
        return None


class Replay:
    def __init__(self, path, assets):
        self.data = bg.load_replay(path)
        self.assets = assets
        config = self.data['BattleConfiguration']
        self.config_units = {u['Id']: u for u in config['Units']}
        self.abilities = {}
        for group in config['Abilities'].values():
            self.abilities.update(group)
        self.actives = set(config['Abilities']['ActiveAbilities'])
        self.tiles = {}      # tile entity id -> [column, row]
        self.units = {}      # entity id -> unit record
        self.steps = []
        self.splits = {}     # entity id -> the summon steps its death splits into
        self.stats = {side: {'hits': 0, 'crits': 0, 'crit_expected': 0.0, 'blocks': 0, 'block_expected': 0.0,
                             'rolls': [], 'damage': 0} for side in (ME, ENEMY)}
        self.turns = {ME: 0, ENEMY: 0}

    # ---- naming ----

    def summoned_unit(self, node):
        """Which unit an AddUnit inside an ability creates: the ability configs name it in Constants.unitId."""
        for parent in ancestors(node):
            if parent.source:
                ability = self.abilities.get(parent.source) or self.abilities.get(parent.source.split('_')[0])
                # Abraxas: the first summon is `unitId` (Pink Horror); the `_Summon` trigger makes `unitId_2` (Screamers).
                key = 'unitId_2' if parent.source == 'MasterOfTheTutelaries_Summon' else 'unitId'
                unit = ability and ability.get('Constants', {}).get(key)
                if unit:
                    return unit
        return None

    def identify(self, stats, given=None):
        if given:
            return given
        key = (stats.get('UnitStats_MaxHealth'), stats.get('UnitStats_Attack'), stats.get('UnitStats_FixedArmor'))
        for uid, unit in self.config_units.items():
            if (unit['Health'], unit['Damage'], unit['FixedArmor']) == key:
                return uid
        return None

    def add_unit(self, node, given):
        """node: the `AddUnit` action; its following sibling ChangeStats holds the stats."""
        stats = {}
        for sibling in node.parent.children:
            if sibling.kind == 'Action' and sibling.name == 'ChangeStats' and sibling.entity == node.entity:
                stats.update(sibling.tags)
        found = self.identify(stats, given)
        if node.tags.get('Unit_IsSummoned'):
            if not stats.get('UnitStats_MaxHealth'):
                found = 'genesSmnDecoy'   # a summon with no health is a steppable object (a decoy), whatever the ability's unit ids say
            elif any(p.source == 'CultDemagogue' for p in ancestors(node)):
                ability = self.abilities.get('CultDemagogue') or {}
                found = ability.get('Constants', {}).get('unitId_2', found)   # the real ones it summons are neophytes
        config = self.config_units.get(found, {}) if found else {}
        config = dict(config, VisualId=config.get('VisualId') or self.config_units.get(found, {}).get('Id'))
        uid = found and found.split(':')[0]   # NPC ids carry their level: astraNpc1Guardsman:34
        side = ME if node.tags.get('Unit_Owner_Id') == ME else ENEMY
        label = self.assets.name(uid) if uid else 'Summon'
        twins = sum(1 for u in self.units.values() if u['base'] == label and u['side'] == side)
        record = {
            'id': uid, 'base': label, 'name': f'{label} {twins + 1}' if twins else label, 'side': side,
            'portrait': self.assets.portrait(uid, config.get('VisualId')) if uid else None,
            'maxHp': stats.get('UnitStats_MaxHealth', 1), 'hp': stats.get('UnitStats_InitRemainingHealth', 1),
            'members': stats.get('UnitStats_InitAliveMembers', 1), 'tile': self.tiles.get(node.tags.get('Unit_Foot_Tile_Id_1')),
            'crit': stats.get('UnitStats_CritChance', 0), 'block': stats.get('UnitStats_BlockChance', 0),
        }
        self.units[node.entity] = record
        return record

    # ---- log helpers ----

    def who(self, entity):
        unit = self.units.get(entity)
        if not unit:
            return ['The ground', GREY]
        return [unit['name'], SIDE_COLOR[unit['side']]]

    def step(self, kind, log=None, **fields):
        self.steps.append(dict(type=kind, log=log or [], **fields))
        return self.steps[-1]

    # ---- parsing ----

    def parse(self):
        initial = None
        for message in self.data['Messages']:
            body = json.loads(message['Message']['MessageJson'])
            tree = parse_stream(message.get('OutputStream') or '')
            rolls = []
            for event in message.get('RngEvents') or []:
                m = re.match(r'Next\(min (-?\d+), max (-?\d+)\)', event['Event'])
                if m:
                    rolls.append((int(m.group(1)), int(m.group(2)) - 1, int(event['Output'])))
            if body['Name'] == 'StartBattleMessage':
                initial = {str(e): dict(u) for e, u in self.units.items()}
            self.message(body, tree, rolls)
        return initial

    def message(self, body, tree, rolls):
        given = body.get('UnitId') if body['Name'] == 'AddUnitMessage' else None
        attack, move, roll_at = None, None, 0
        for node in walk(tree):
            tags = node.tags
            if node.name == 'AddTile' and node.kind == 'Action':
                self.tiles[node.entity] = [tags['Tile_Column'], tags['Tile_Row']]
            elif node.name == 'AddUnit' and node.kind == 'Action':
                placed_by_user = any(p.name == 'User_PlaceUnit' for p in ancestors(node))
                unit = self.add_unit(node, given if placed_by_user else self.summoned_unit(node))
                if body['Name'] not in ('AddUnitMessage', 'StartBattleMessage'):
                    attack = move = None
                    added = self.step('summon', [[self.who(node.entity), [' appears', GREY]]], eid=node.entity, unit=dict(unit))
                    if any(p.source == 'Split' for p in ancestors(node)):
                        self.splits.setdefault(tags.get('Unit_Parent_Id'), []).append(added)
            elif node.name == 'PrepareTurn':
                attack = move = None
                side = tags.get('Match_CurrentPlayerId')
                if side in self.turns:
                    self.turns[side] += 1
                    label = f'{"Your" if side == ME else "Enemy"} turn {self.turns[side]}'
                    self.step('turn', [[[f'— {label} —', GOLD]]], side=side, label=label)
            elif node.name == 'User_UseAbility':
                attack = move = None
                source = node.source
                if source in self.actives and not source.endswith('NormalAttack') and source != 'Heal':
                    name = self.assets.ability_name(source)
                    self.step('ability', [[self.who(node.entity), [' uses ', GREY], [name, GOLD]]],
                              eid=node.entity, name=name, icon=self.assets.ability_icon(source))
            elif node.name == 'ChangePosition':
                attack = None
                tile = self.tiles.get(tags.get('Unit_Foot_Tile_Id_1'))
                unit = self.units.get(node.entity)
                if unit is None or tile is None:
                    continue
                if move is None or move['eid'] != node.entity:
                    move = self.step('move', [[self.who(node.entity), [' moves', GREY]]], eid=node.entity, path=[unit['tile']])
                move['path'].append(tile)
                unit['tile'] = tile
                if tags.get('Is_Last_Tile'):
                    move = None
            elif node.name == 'UnitDamaged':
                move = None
                unit = self.units.get(node.entity)
                if unit is None:
                    continue
                attacker = tags.get('Attacker_Id')
                cause = next((p.source for p in ancestors(node) if p.source), '')
                amount = tags.get('Amount', 0)
                unit['hp'] = tags.get('UnitStats_RemainingHealth', unit['hp'])
                unit['members'] = tags.get('UnitStats_NumberOfMembers', unit['members'])
                flags = {k: bool(tags.get(v)) for k, v in (('crit', 'Attack_DidCrit'), ('block', 'Attack_DidBlock'),
                                                           ('evade', 'Attack_DidEvade'), ('overkill', 'Attack_WasOverkill'))}
                if not amount and not any(flags.values()):
                    continue
                # A hit is rolled as damage within a range; where armour applies, a second fixed "range" (min == max) follows
                # with the armoured result. Match on whichever ends up being the amount (a killing blow is cut to the health
                # left). Hits changed further (blocks, shields, damage reduction) stay unmatched rather than guessed.
                roll = None
                killed = bool(tags.get('Attack_WasMemberKilled') or tags.get('Attack_WasOverkill')) or unit['hp'] == 0
                for j in range(roll_at, len(rolls)):
                    low, high, value = rolls[j]
                    if high <= low:
                        continue
                    armoured = j + 1 < len(rolls) and rolls[j + 1][0] == rolls[j + 1][1]
                    result = rolls[j + 1][2] if armoured else value
                    if result == amount or (killed and 0 < amount < result):
                        roll, roll_at = [low, high, value], j + (2 if armoured else 1)
                        break
                if attack is None or attack['eid'] != attacker or attack['cause'] != cause:
                    name = self.assets.ability_name(cause) if cause else 'damage'
                    header = [self.who(attacker), [f' · {name}', GREY]]
                    attack = self.step('attack', [header], eid=attacker if attacker in self.units else None, cause=cause, hits=[])
                attack['hits'].append(dict(target=node.entity, amount=amount, hp=unit['hp'], members=unit['members'],
                                           roll=roll, **flags))
                # Crits and blocks chain: hit k of an attack on a target can only crit (or be blocked) if every earlier one did,
                # so the k-th hit's odds are chance ** k. (Seen across the replays' flags.)
                position = 1 + sum(1 for h in attack['hits'][:-1] if h['target'] == node.entity)
                self.tally(attacker, node.entity, amount, flags, roll, position)
                line = [['  → ', GREY], self.who(node.entity), [f'  {amount:,}' if amount else '  0', WHITE]]
                if roll:
                    percent = round(100 * (roll[2] - roll[0]) / (roll[1] - roll[0]))
                    colour = GREEN if percent >= 67 else RED if percent <= 33 else GREY
                    line.append([f' (roll {percent}%)', colour])
                for flag, word, colour in (('crit', ' CRIT', RED), ('block', ' BLOCK', BLUE), ('evade', ' EVADE', GREY),
                                           ('overkill', ' OVERKILL', RED)):
                    if flags[flag]:
                        line.append([word, colour])
                attack['log'].append(line)
            elif node.name == 'HealInfo':
                attack = move = None
                unit = self.units.get(node.entity)
                if unit is None:
                    continue
                unit['hp'] = tags.get('UnitStats_RemainingHealth', unit['hp'])
                amount = tags.get('Amount', 0)
                if amount:
                    self.step('heal', [[self.who(node.entity), [' heals ', GREY], [f'{amount:,}', GREEN]]],
                              target=node.entity, amount=amount, hp=unit['hp'])
            elif node.name == 'ChangeStats' and node.entity in self.units:
                unit = self.units[node.entity]
                if 'UnitStats_CritChance' in tags:
                    unit['crit'] = tags['UnitStats_CritChance']
                if 'UnitStats_BlockChance' in tags:
                    unit['block'] = tags['UnitStats_BlockChance']
                if 'UnitStats_MaxHealth' in tags and 'UnitStats_InitRemainingHealth' not in tags:
                    unit['maxHp'] = tags['UnitStats_MaxHealth']
                    self.step('maxhp', target=node.entity, maxHp=unit['maxHp'])
                hp = tags.get('UnitStats_RemainingHealth')
                if hp is not None and hp != unit['hp']:
                    unit['hp'] = hp
                    self.step('hp', target=node.entity, hp=hp)
            elif node.name in ('AddOrUpdateShield', 'RemoveShield') and node.entity in self.units:
                value = tags.get('Shields_RemainingAmount', 0) if node.name == 'AddOrUpdateShield' else 0
                self.step('shield', target=node.entity, value=value)
            elif node.name == 'UnitFled':
                attack = move = None
                self.step('log', [[self.who(node.entity), [' flees', GREY]]])
            elif node.name == 'RemoveUnit' and node.entity in self.units:
                attack = move = None
                born = self.splits.pop(node.entity, None)
                if not born:
                    self.step('die', [[self.who(node.entity), [' is gone', RED]]], eid=node.entity)
                    continue
                # The stream creates the Blue Horrors before removing the Pink one; show the death first, then the split.
                log = [[self.who(node.entity), [' splits into ', GREY], [f'{len(born)} Blue Horror{"s" * (len(born) > 1)}', GOLD]]]
                die = dict(type='die', log=log, eid=node.entity)
                self.steps.insert(next(i for i, s in enumerate(self.steps) if s is born[0]), die)

    def tally(self, attacker, target, amount, flags, roll, position):
        a, t = self.units.get(attacker), self.units.get(target)
        if a is None or t is None:
            return
        mine = self.stats[a['side']]
        mine['hits'] += 1
        mine['damage'] += amount
        mine['crits'] += flags['crit']
        mine['crit_expected'] += (a['crit'] / 100) ** position
        if roll:
            mine['rolls'].append((roll[2] - roll[0]) / (roll[1] - roll[0]))
        theirs = self.stats[t['side']]
        theirs['blocks'] += flags['block']
        theirs['block_expected'] += (t['block'] / 100) ** position

    def summary(self):
        lines = [[['Luck summary', GOLD]]]
        for side, title in ((ME, 'Your side'), (ENEMY, 'Enemy')):
            s = self.stats[side]
            lines.append([[title, SIDE_COLOR[side]], [f': {s["damage"]:,} damage, {s["hits"]} hits', WHITE]])
            if s['rolls']:
                lines.append([[f'  average damage roll {round(100 * sum(s["rolls"]) / len(s["rolls"]))}% (50% is average)', GREY]])
            lines.append([[f'  crits {s["crits"]} (about {s["crit_expected"]:.0f} expected)', GREY]])
            lines.append([[f'  blocks {s["blocks"]} (about {s["block_expected"]:.0f} expected)', GREY]])
        return lines

    # ---- team panel ----

    def team(self, loadout):
        stats = {u['ConfigId']['PureId']: u for u in self.data['BattleConfiguration']['Units']}
        ranks = self.data['MetaData'].get('UnitMetaData', {})
        team = []
        for uid, rank, stars, active, passive, rarity in bg.player_units(self.data):
            unit = stats.get(uid, {})
            active_id, passive_id = self.assets.ability_ids.get(uid) or self.assets.ability_ids.get(bg.plain_unit_id(uid), (None, None))
            items = []
            for item in loadout.get(uid, []):
                icon = self.assets.path(f'ui_icon_item_{item["id"]}.png')
                items.append({'img': icon, 'level': item.get('level')})
            team.append({
                'name': self.assets.name(uid), 'portrait': self.assets.portrait(uid, unit.get('VisualId')),
                'rank': self.assets.path(bg.rank_sprite(ranks.get(uid, {}).get('rank', rank))) if rank is not None else None,
                'halo': bg.QUEST_TIERS[rarity][1] if rarity is not None else None,
                'stars': [self.assets.path(bg.STAR_SPRITES[c]) for c, n in bg.star_icons(stars or 0) for _ in range(n)],
                'abilities': [{'img': self.assets.ability_icon(a) if a else None, 'level': level}
                              for a, level in ((active_id, active), (passive_id, passive))],
                'crit': [unit.get('CritChance', 0), unit.get('CritDamage', 0)],
                'block': [unit.get('BlockChance', 0), unit.get('BlockDamage', 0)],
                'items': items,
            })
        return team


def render_board(assets, board_id, spawn_set, out_dir):
    """Board image plus the pixel centre of every logical tile, from board.ts (the datamine repo's hex_map_core)."""
    png = os.path.join(out_dir, f'{board_id}_s{spawn_set}.png')
    done = subprocess.run(['npx', 'tsx', os.path.join(HERE, 'board.ts'), assets.assets_dir, board_id, str(spawn_set), png],
                          cwd=os.path.dirname(HERE), capture_output=True, text=True, check=True)
    info = json.loads(done.stdout.strip().splitlines()[-1])
    info['image'] = png
    return info


def build_scene(replay_path, cfg, out_dir, loadout=None, assets=None):
    assets = assets or Assets(cfg)
    replay = Replay(replay_path, assets)
    title = replay.data['BattleConfiguration']['Id']
    battle = assets.battles[bg.source_index(cfg, title)]
    tier_name, tier_color = bg.QUEST_TIERS[battle['_tier']]
    initial = replay.parse()
    board = replay.data['BattleConfiguration']['Board']['Id']
    os.makedirs(out_dir, exist_ok=True)
    return {
        'tier': {'label': f'{tier_name} {battle["_pos"]}', 'color': tier_color},
        'title': cfg.get('title', ''),
        'board': render_board(assets, board, replay.data['BattleConfiguration']['SpawnPointSetIndex'], out_dir),
        'team': replay.team(loadout or {}),
        'units': initial,
        'steps': replay.steps,
        'summary': replay.summary(),
        'result': replay.data['BattleResult'].get('EndReason'),
    }
