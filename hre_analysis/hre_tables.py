#!/usr/bin/env python3
"""HRE (hero release event) free/premium-player tables, 1.45. Reads ONLY extracted_assets_145_marketing/text_assets/GameConfig.
Usage: python3 hre_tables.py > hre_tables.md
Assumptions: all free chains + free BP daily missions done; same leaderboard tier all 14 daily payouts and both crates; chests bought in order;
only the chests needed for the target are bought; shard thresholds are cumulative over heroProgressionStepsPerUnit.default (Epic1*=step 9 ... Leg3*=step 12).
Oh-so-close price (Blackstone) = ascension base + multiplier * shards short (100 + 100*short), config-confirmed by the user."""
import json, itertools, os
CFG = os.path.expanduser('~/src/datamine_tacticus/extracted_assets_145_marketing/text_assets/GameConfig')
new = json.load(open(CFG))['clientGameConfig']
ch, p = new['loot']['chests'], new['shop']['products']
lb = new['leaderboards']['leaderboards']['heroReleaseLeaderboard']
cur = lambda r: int(r.split(':')[1])
def val(c, k):
    r = [x for x in ch[c][0]['rewards'] if x.startswith(k)]
    return cur(r[0]) if r else 0
ev = [e for e in new['liveEvents']['idunLiveEventConfigs'] if e.get('eventType') == 'heroReleaseEvent'][0]
ms = [(m['scorePoints'], cur(m['reward'])) for m in ev['scorePoints']['rewards']]
cum = dict(zip([a for a, _ in ms], itertools.accumulate(c for _, c in ms)))
cumlist = list(itertools.accumulate(c for _, c in ms))
cost = [p[f'product_hre_progress_chest_1_{i:02d}']['cost']['amount'] for i in range(1, 39)]
shd = [val(f'hre_progress_chest_1_{i:02d}', 'hreShards') for i in range(1, 39)]
cc, cs = list(itertools.accumulate(cost)), list(itertools.accumulate(shd))
daily = {x['position']: cur(x['rewardId']) for x in lb['positionRewards']}
t1 = {t['positionAbsolute']: t['rewardId'] for t in lb['rewardSchedules'][0]['rewardTiers']}
t2 = {t['positionAbsolute']: t['rewardId'] for t in lb['rewardSchedules'][1]['rewardTiers']}
steps = new['units']['heroProgressionStepsPerUnit']['default']
thr = list(itertools.accumulate(s['ascensionCosts']['hreShards'] for s in steps[:16]))
TARGETS = [('Epic 1★', 9), ('Epic 2★', 10), ('Epic 3★', 11), ('Leg 3★', 12)]
LAB = {0: 'C0', 1: 'C1', 2: 'C2', 3: 'U2', 4: 'U3', 5: 'U4', 6: 'R4', 7: 'R5', 8: 'R6', 9: 'E1', 10: 'E2', 11: 'E3', 12: 'L3', 13: 'L4', 14: 'L5', 15: 'L6'}
# free sources
q = new['quests']['groups']
def qsum(g, prefix):
    return sum(cur(r) for x in q[g]['quests'] if x['name'].startswith(prefix) for r in x['rewards'] if r.startswith('hreCurrency'))
FREE_Q = qsum('hre_free_chain', 'hre1_')                       # 10-quest + 5-quest + 3-part character chain, slot 1
BP_DAILY = sum(cur(r) for x in q['battlepass_daily']['quests'] if x['name'].startswith('bp44_day_') for r in x['rewards'] if r.startswith('hreCurrency'))
BP_PREM = sum(cur(r) for x in q['battlepass_weekly_premium']['quests'] if x['name'].startswith('bp44_week_') for r in x['rewards'] if r.startswith('hreCurrency'))
PASS = {w: qsum(f'hre_premium_week{w}', 'hre1_') + 180 + 30 * 7 for w in (1, 2)}   # premium chain + pass currency + 7 daily payouts of 30
# scenario = (extra fixed currency, +bonus per payout, number of fixed payouts that get the bonus). Milestone payouts get the bonus too (count depends on points).
BUNDLE = 300                       # event bundle (hreBundle, 1999 tier): 300 currency per week
FIXED_PAYOUTS = 18 + 42 + 10 + 14 + 2 + 14   # free chains 18, free BP daily 42, premium chains 10, daily leaderboard 14, crates 2, pass subscription dailies 14 (+2 BP premium weekly missions when BP premium is bought)
# week-1-only purchase: bonus applies only to payouts made in week 1, assumed spread evenly over the 14 days:
# BP daily 21, daily leaderboard 7, week-1 crate 1, pass subscription 7, premium chain 5, half of the 18 free-chain quests 9 = 50; half of the milestone payouts.
W1_FIXED = 21 + 7 + 1 + 7 + 5 + 9
SCEN = {'free': (0, 0, 0, 1.0), 'pass 1 week': (PASS[1], 0, 0, 1.0), 'pass 2 weeks': (PASS[1] + PASS[2], 0, 0, 1.0),
        'everything': (BP_PREM + PASS[1] + PASS[2] + 2 * BUNDLE, 10, FIXED_PAYOUTS + 2, 1.0),
        'week 1 pass + bonus only': (PASS[1], 10, W1_FIXED, 0.5)}
bounds = sorted(daily); tiers = [b for b in bounds if b + 1 <= 20000]
def rng(i):
    b = tiers[i]; hi = bounds[i + 1] if i + 1 < len(bounds) else 200000
    return f"{b+1:,}" if hi - b == 1 else f"{b+1:,}–{hi:,}"
def pts_for(c, bonus=0):
    if c <= 0: return 0
    for i, ((pt, _), t) in enumerate(zip(ms, cumlist)):
        if t + bonus * (i + 1) >= c: return pt
    return None
def tier_info(b, sc):
    extra, bonus, fixed, _ = sc
    ws = val(t1[b], 'hreShards') + val(t2[b], 'hreShards')
    base = FREE_Q + BP_DAILY + daily[b] * 14 + val(t1[b], 'hreCurrency') + val(t2[b], 'hreCurrency') + extra + bonus * fixed
    return base, ws
def need(b, step, sc):
    base, ws = tier_info(b, sc)
    S = thr[step]; n = next(i + 1 for i, s in enumerate(cs) if s >= max(0, S - ws))
    held = ws + cs[n - 1]
    short = (thr[step + 1] if step + 1 < len(thr) else thr[step]) - held
    return pts_for(cc[n - 1] - base, sc[1] * sc[3]), short, n
fmt = lambda v: 'n/a' if v is None else f"{v:,}"
def table_points(extra):
    sc = extra
    out = ['| Rank | Daily ×14 | Crates (cur / shards) | Free currency | ' + ' | '.join(f'{n} (short / Blackstone)' for n, _ in TARGETS) + ' |', '|' + '---|' * (4 + len(TARGETS))]
    for i, b in enumerate(tiers):
        base, ws = tier_info(b, sc); cells = []
        for _, st in TARGETS:
            pt, short, _ = need(b, st, sc); cells.append(f"{fmt(pt)} ({short} / {100 + 100 * short:,})")
        out.append(f"| {rng(i)} | {daily[b]*14:,} | {val(t1[b],'hreCurrency')+val(t2[b],'hreCurrency'):,} / {ws} | {base:,} | " + ' | '.join(cells) + ' |')
    return '\n'.join(out)
P = [a for a, _ in ms]   # every points milestone, from the first (100) to the last (500,000)
def table_reach(extra):
    sc = extra
    out = ['| Points | ' + ' | '.join(rng(i) for i in range(len(tiers))) + ' |', '|' + '---|' * (1 + len(tiers))]
    for pt in P:
        cells = []
        for b in tiers:
            base, ws = tier_info(b, sc); c = base + cum[pt] + round(sc[1] * sc[3] * sum(1 for a, _ in ms if a <= pt))
            n = max([i + 1 for i in range(38) if cc[i] <= c] or [0]); held = ws + (cs[n - 1] if n else 0)
            step = max([i for i, t in enumerate(thr) if held >= t] or [-1])
            nxt = thr[step + 1] - held if 0 <= step + 1 < len(thr) else None   # shards short of the next star/rarity
            cells.append(f"{LAB.get(step, '<R4')} (-{nxt})" if nxt is not None else f"{LAB.get(step, '<R4')} (max)")
        out.append(f"| {pt:,} | " + ' | '.join(cells) + ' |')
    return '\n'.join(out)
if __name__ == '__main__':
    print(f"# HRE 1.45 tables (generated from GameConfig)\n\nFree sources: character+free chains {FREE_Q}, free BP daily {BP_DAILY}. (Premium BP weekly missions +{BP_PREM} are NOT used in any scenario.) Event premium pass per week: w1 {PASS[1]}, w2 {PASS[2]} (chain + 180 + 7x30).\n")
    for name, extra in SCEN.items():
        print(f"## Scenario: {name} (extra currency {extra})\n\n### Points needed by rank (shards short of next step / Blackstone)\n\n{table_points(extra)}\n\n### How far a player gets, by points and rank (E=Epic n★, L=Legendary n★; shards short of the next star/rarity in brackets)\n\n{table_reach(extra)}\n")
