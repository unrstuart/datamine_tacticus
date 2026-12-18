import * as fs from 'fs';
import * as path from 'path';

import { createCanvas, loadImage } from 'canvas';

import { extractAbilities } from './extract_abilities';
import { extractAbilityIcons } from './extract_ability_icons';
import { extractArmageddon, formatArmageddonCsv } from './extract_armageddon';
import { discoverBlessedReqBanners, extractBlessedReqBanner, formatBlessedReqBannerFindResults } from './extract_blessed_req_banners';
import { extractCampaignData } from './extract_campaign_data';
import { extractCeGoldMedalRewards } from './extract_ce_gold_medal_rewards';
import { extractCharacterData } from './extract_character_data';
import { extractCharacterPower } from './extract_character_power';
import { getCrusadeShopData, formatCrusadeShopCsv, parsePlayerLevel, parseHasMythic, parseTier } from './extract_crusade_shop';
import { buildAvatarFrameIndex, collectAvatarAssets } from './extract_avatars';
import { extractBoards } from './extract_boards';
import {
    extractEquipmentData,
    collectEquipmentIconAssets,
    collectAllItemIconAssets,
    collectItemFrameAssets,
    findItemIconGaps,
} from './extract_equipment_data';
import { getGuildBossData, summarizeActiveGuildBossSeason } from './extract_guild_boss';
import { getGuildShopData, formatGuildShopCsv } from './extract_guild_shop';
import { extractHeroQuests } from './extract_hero_quests';
import { extractHeroes } from './extract_heroes';
import { discoverHomescreenEvents, extractHomescreenEvent, formatHomescreenEventFindResults } from './extract_homescreen_events';
import { extractIncursionEnemies } from './extract_incursion_enemies';
import { extractL10n } from './extract_l10n';
import { extractLeData } from './extract_le_data';
import { discoverLegendaryEvents, extractLegendaryEventMetadata, formatLegendaryEventFindResults } from './extract_le_metadata';
import { extractMowData } from './extract_mow_data';
import { extractMows } from './extract_mows';
import { extractMythicQuests, formatMythicQuestsText } from './extract_mythic_quests';
import { extractNpcData } from './extract_npc_data';
import { extractOnslaught } from './extract_onslaught';
import { extractOperations } from './extract_operations';
import { extractPierce } from './extract_pierce';
import { extractPlanetData } from './extract_planet_data';
import { discoverCalendars, extractCalendar, printCalendarText, formatCalendarFindResults } from './extract_product_calendars';
import { extractRankUpData } from './extract_rank_up_data';
import { findRealMoneyProducts } from './extract_real_money_products';
import { extractRecipeData } from './extract_recipe_data';
import { getRogueTraderData, formatRogueTraderCsv } from './extract_rogue_trader';
import { discoverShopEvents, extractShopEvent, printShopEventText, formatShopEventFindResults, parseLevel } from './extract_shop_event';
import { discoverSurvivalEvents, extractSurvivalEvent, formatSurvivalEventFindResults } from './extract_survival_events';
import { extractSurvivalOffers } from './extract_survival_offers';
import { extractTraits } from './extract_traits';
import { getWarShopData, formatWarShopCsv } from './extract_war_shop';
import { mergeSeasonLineups, formatMergeSummary } from './merge_season_lineups';
import type { SpriteCopy } from './sprite_lookup';
import { fetchLatestGlobalConfigText, readLokiUserId } from './query_loki';

// ---------------------------------------------------------------------------
// CLI parsing - extract_all.ts owns all command-line parsing now; none of the
// extract_*.ts modules read process.argv themselves.
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): { positional: string; flags: Record<string, string> } {
    const positional = argv[0] && !argv[0].startsWith('--') ? argv[0] : '';
    const rest = positional ? argv.slice(1) : argv;
    const flags: Record<string, string> = {};
    rest.forEach((val, index, array) => {
        if (val.startsWith('--')) {
            const key = val.slice(2);
            const nextValue = array[index + 1];
            if (nextValue && !nextValue.startsWith('--')) {
                flags[key] = nextValue;
            } else {
                flags[key] = 'true';
            }
        }
    });
    return { positional, flags };
}

function requireFlag(flags: Record<string, string>, key: string, usageHint: string): string {
    const value = flags[key];
    if (!value) throw new Error(`Missing required --${key}. ${usageHint}`);
    return value;
}

// ---------------------------------------------------------------------------
// Path resolution - most paths can be derived from a single --assets-dir root
// (matching the extracted-assets directory layout), but every one of them can
// still be overridden individually.
// ---------------------------------------------------------------------------

interface ResolvedPaths {
    gameconfigPath?: string;
    i2Path?: string;
    globalConfigPath?: string;
    assetsDir?: string;
    visualsFilePath?: string;
}

function resolvePath(explicit: string | undefined, assetsDir: string | undefined, conventionalSubpath: string): string | undefined {
    if (explicit) return explicit;
    if (assetsDir) return path.join(assetsDir, conventionalSubpath);
    return undefined;
}

function resolveAllPaths(flags: Record<string, string>): ResolvedPaths {
    const assetsDir = flags['assets-dir'];
    return {
        gameconfigPath: resolvePath(flags.gameconfig, assetsDir, 'text_assets/GameConfig'),
        i2Path: resolvePath(flags.i2, assetsDir, 'monobehaviour/I2Languages_en.json'),
        globalConfigPath: resolvePath(flags['global-config'], assetsDir, 'text_assets/GlobalGameConfig'),
        visualsFilePath: resolvePath(flags['visuals-file'], assetsDir, 'monobehaviour/visuals.csv'),
        assetsDir,
    };
}

function requireResolved(value: string | undefined, flagName: string, usageHint: string): string {
    if (!value) throw new Error(`Missing required --${flagName} (or --assets-dir to derive it). ${usageHint}`);
    return value;
}

// ---------------------------------------------------------------------------
// Live GlobalConfig fetching - jobs that need --global-config (guild_boss,
// planet_data, season_lineups, ability_icons, and "all") fetch it live via
// query_loki.ts instead of requiring a manually-scraped file, unless
// --global-config is passed explicitly.
// ---------------------------------------------------------------------------

const JOBS_NEEDING_GLOBAL_CONFIG = new Set(['guild_boss', 'planet_data', 'season_lineups', 'ability_icons']);

// Derives the dotted patch version (e.g. "1.41") used to name the fetched snapshot, from
// either a "gameconfig.<version>.json" filename or an "extracted_assets_<version>_..."
// directory - the two conventions already used for gameconfig/assets-dir in this repo.
function derivePatchVersion(gameconfigPath: string, assetsDir?: string): string {
    const filenameMatch = path.basename(gameconfigPath).match(/^gameconfig\.([\d.]+)\.json$/i);
    if (filenameMatch) return filenameMatch[1];

    const dirMatch = (assetsDir ?? gameconfigPath).match(/extracted_assets_(\d+)_/);
    if (dirMatch) return `${dirMatch[1].slice(0, 1)}.${dirMatch[1].slice(1)}`;

    throw new Error(
        `Couldn't derive a patch version from "${gameconfigPath}"${assetsDir ? ` or "${assetsDir}"` : ''}. ` +
        `Expected a "gameconfig.<version>.json" filename or an "extracted_assets_<version>_..." directory, ` +
        `or pass --global-config explicitly to skip live fetching.`
    );
}

// Fetches the live GlobalConfig and points paths.globalConfigPath at the saved copy, unless
// --global-config was passed explicitly (which always wins and skips the network call).
async function ensureGlobalConfigPath(paths: ResolvedPaths, flags: Record<string, string>): Promise<void> {
    if (flags['global-config']) return;

    const gameconfigPath = requireResolved(
        paths.gameconfigPath,
        'gameconfig',
        'Auto-fetching the live GlobalConfig needs a patch version, derived from --gameconfig or --assets-dir; pass one of those, or pass --global-config explicitly to skip live fetching.'
    );
    const version = derivePatchVersion(gameconfigPath, paths.assetsDir);
    const { hash, text } = await fetchLatestGlobalConfigText(readLokiUserId());
    const outputPath = path.resolve(`liveconfig.${version}.json`);
    fs.writeFileSync(outputPath, text);
    console.error(`Fetched live GlobalConfig (hash ${hash}) -> ${outputPath}`);
    paths.globalConfigPath = outputPath;
}

// ---------------------------------------------------------------------------
// Filename derivation for the find-then-loop jobs
// ---------------------------------------------------------------------------

const MONTHS = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
];

function kebabCase(s: string): string {
    return s
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/[_\s]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase();
}

function extractYearMonth(name: string): { year: string; month: string; remainder: string } | null {
    const yearMatch = name.match(/(\d{4})/);
    if (!yearMatch) return null;

    const lowerName = name.toLowerCase();
    const monthIndex = MONTHS.findIndex((month) => lowerName.includes(month));
    if (monthIndex === -1) return null;

    const year = yearMatch[1];
    const month = String(monthIndex + 1).padStart(2, '0');
    const remainder = name.replace(yearMatch[1], '').replace(new RegExp(MONTHS[monthIndex], 'i'), '');
    return { year, month, remainder };
}

function deriveProductCalendarFilename(name: string): string {
    const ym = extractYearMonth(name);
    if (ym) {
        const remainderKebab = kebabCase(ym.remainder);
        return `product-calendar-${ym.year}-${ym.month}${remainderKebab ? '-' + remainderKebab : ''}.json`;
    }
    return `product-calendar-${kebabCase(name)}.json`;
}

function deriveShopEventFilename(name: string, title: string | undefined): string {
    const ym = extractYearMonth(name);
    // "Holidays2026" names no month, but the planner only loads YYYY-MM-*.json; the holiday shop runs in December.
    const holidays = name.match(/^Holidays(\d{4})$/);
    let base = ym ? `${ym.year}-${ym.month}` : holidays ? `${holidays[1]}-12` : kebabCase(name);
    if (title) base += `-${kebabCase(title)}`;
    return `${base}.json`;
}

// ---------------------------------------------------------------------------
// "run all" - fixed archival pass, writes every result to --output-dir
// ---------------------------------------------------------------------------

interface JobResult {
    name: string;
    ok: boolean;
    outputPath?: string;
    error?: string;
}

// Maps each fixed `runAll` job name to its destination path (relative to a tacticusplanner
// checkout root), used when `--planner-dir` is passed instead of dumping everything flat into
// `--output-dir`. Verified against the live tacticusplanner repo - see the extraction-mapping plan.
const PLANNER_DESTINATIONS: Record<string, string> = {
    abilities: 'src/fsd/4-entities/abilities/data/new-ability-data.json',
    crusade_shop: 'src/fsd/4-entities/shops/data/new-crusade-shop-data.json',
    guild_boss: 'src/fsd/4-entities/guild_boss/data/guild_boss.json',
    guild_shop: 'src/fsd/4-entities/shops/data/new-guild-shop.json',
    hero_quests: 'src/fsd/4-entities/quests/data/hero-quests.json',
    heroes: 'src/fsd/4-entities/character/data/new-character-data2.json',
    mows: 'src/fsd/4-entities/mow/data/new-mows-data2.json',
    mythic_quests: 'src/fsd/4-entities/mythic_quests/data/mythic-quests.json',
    operations: 'src/fsd/4-entities/operations/data/new-operations-data.json',
    rogue_trader: 'src/fsd/4-entities/shops/data/new-rogue-trader.json',
    traits: 'src/fsd/4-entities/traits/data/new-traits-data.json',
    war_shop: 'src/fsd/4-entities/shops/data/new-war-shop.json',
    recipe_data: 'src/fsd/4-entities/upgrade/data/new-recipe-data.json',
    rank_up_data: 'src/fsd/4-entities/character/data/new-rank-up-data.json',
    character_data: 'src/fsd/4-entities/character/data/new-character-data.json',
    campaign_data: 'src/fsd/4-entities/campaign/data/new-battle-data.json',
    le_data: 'src/fsd/1-pages/plan-lre/new-le-battle-data.json',
    mow_data: 'src/fsd/4-entities/mow/data/new-mow-data.json',
    npc_data: 'src/fsd/4-entities/npc/data/new-npc-data.json',
    equipment_data: 'src/fsd/4-entities/equipment/data/new-equipment-data.json',
    ability_icons: 'src/fsd/5-shared/ui/ability-icons.ts',
};

// The `calendars/data` directory is loaded via `import.meta.glob`, so any correctly-named file
// dropped in is picked up automatically - this just needs to match the `product_calendar_YYYY_MM`
// convention already used there (dropping the extractor's own `-calendar-seasonal-event` remainder).
function plannerProductCalendarPath(name: string): string {
    const ym = extractYearMonth(name);
    const base = ym ? `product_calendar_${ym.year}_${ym.month}` : `product_calendar_${kebabCase(name).replace(/-/g, '_')}`;
    return `src/fsd/4-entities/calendars/data/${base}.json`;
}

function writeJson(outputPath: string, value: unknown): string {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(value, null, 2));
    return outputPath;
}

function writeText(outputPath: string, content: string): string {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, content);
    return outputPath;
}

// ---------------------------------------------------------------------------
// Asset copying - `--planner-dir` mode only. Each extractor already resolves and embeds the
// on-disk-cased sprite filename into its generated JSON/.ts output (see sprite_lookup.ts usage in
// extract_character_data.ts/extract_npc_data.ts/extract_mow_data.ts/extract_recipe_data.ts/
// extract_ability_icons.ts), so rather than threading copy-instructions through every extractor's
// return type, this reads each job's own just-written output back and scans it for
// "snowprint_assets/<subfolder>/<file>.png" references. Equipment/relic icons are the one
// exception (no JSON field carries them - tacticusplanner derives the path from the id at
// runtime), so those come from a dedicated collector instead.
// ---------------------------------------------------------------------------

interface AssetRef {
    destRelPath: string; // relative to src/assets/images/snowprint_assets/
    sourceAbsPath: string | undefined;
}

function findAssetRefs(text: string, assetsDir: string): AssetRef[] {
    const refs: AssetRef[] = [];
    for (const m of text.matchAll(/snowprint_assets\/([^"'\\]+\.png)/g)) {
        const destRelPath = m[1];
        refs.push({ destRelPath, sourceAbsPath: path.join(assetsDir, 'sprites', path.basename(destRelPath)) });
    }
    return refs;
}

type AssetCopyStatus = 'copied' | 'unchanged' | 'unchanged-perceptual' | 'skipped-existing' | 'missing-source';

const DHASH_SIZE = 8; // 8x8 -> 64-bit hash
// Hamming-distance cutoff for "same image" on a 64-bit dHash. Calibrated against a real
// extraction-drift incident (a 141 -> 142 sprite re-dump where every icon came out bytewise
// different from what was committed, purely from texture-decode rounding, not a redraw): true
// near-duplicates landed at distance 0-2 out of 64 on a 300-file sample, max observed was 6. 8
// leaves a little headroom above that noise floor without being loose enough to wave through a
// real content change (which should read far higher - dHash is a coarse structural fingerprint,
// so genuine edits move it a lot).
const DHASH_THRESHOLD = 8;

// Perceptual hash (dHash): downscale to grayscale 9x8, compare each pixel to its right neighbor,
// pack the 64 comparison bits into a hash. Invariant to resizing, recompression, and small
// color/gamma shifts - sensitive to actual structural changes. Used to tell "decoder produced
// slightly different bytes for the same art" apart from "the art actually changed."
async function computeDHash(filePath: string): Promise<bigint> {
    const w = DHASH_SIZE + 1;
    const image = await loadImage(filePath);
    const canvas = createCanvas(w, DHASH_SIZE);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image as any, 0, 0, w, DHASH_SIZE);
    const { data } = ctx.getImageData(0, 0, w, DHASH_SIZE);

    const luminance = (i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];

    let hash = 0n;
    for (let row = 0; row < DHASH_SIZE; row++) {
        for (let col = 0; col < DHASH_SIZE; col++) {
            const left = luminance((row * w + col) * 4);
            const right = luminance((row * w + col + 1) * 4);
            hash = (hash << 1n) | (left > right ? 1n : 0n);
        }
    }
    return hash;
}

function hammingDistance(a: bigint, b: bigint): number {
    let x = a ^ b;
    let count = 0;
    while (x !== 0n) {
        count += Number(x & 1n);
        x >>= 1n;
    }
    return count;
}

// Default is fill-gaps-only: never touch a file that's already there, even if the source dump has
// a byte-different version (checked-in art can legitimately lag the latest data-mine without that
// being a bug this tool should silently "fix" on every run). Pass `refreshAssets: true` (the
// `--refresh-assets` flag) to instead overwrite whenever content actually differs - "differs"
// meaning perceptually, per computeDHash/DHASH_THRESHOLD above, not just bytewise, since a
// texture-decode pipeline drift can make bytewise-identical art come out bytewise different.
async function copyAssetIfNeeded(
    sourceAbsPath: string | undefined,
    destAbsPath: string,
    refreshAssets: boolean
): Promise<AssetCopyStatus> {
    if (!sourceAbsPath || !fs.existsSync(sourceAbsPath)) return 'missing-source';
    if (fs.existsSync(destAbsPath)) {
        if (!refreshAssets) return 'skipped-existing';
        if (fs.readFileSync(destAbsPath).equals(fs.readFileSync(sourceAbsPath))) return 'unchanged';
        try {
            const distance = hammingDistance(await computeDHash(destAbsPath), await computeDHash(sourceAbsPath));
            if (distance <= DHASH_THRESHOLD) return 'unchanged-perceptual';
        } catch {
            // Decode failure (corrupt/non-PNG/etc.) - fall through and copy from source like before.
        }
    }
    fs.mkdirSync(path.dirname(destAbsPath), { recursive: true });
    fs.copyFileSync(sourceAbsPath, destAbsPath);
    return 'copied';
}

// Prints the "=== Assets ===" block both --planner-dir and --tacops-dir runs end with: counts by
// outcome, then each file that was copied / had no source. `maxListed` caps the per-file lists
// (a tacops run copies hundreds of sprites on a first run); the default prints every file.
function printAssetSummary(
    assetResults: Array<{ destRelPath: string; status: AssetCopyStatus }>,
    refreshAssets: boolean,
    maxListed = Infinity
): void {
    console.log('');
    console.log('=== Assets ===' + (refreshAssets ? ` (--refresh-assets, dhash threshold ${DHASH_THRESHOLD})` : ''));
    const copied = assetResults.filter((r) => r.status === 'copied');
    const unchangedExact = assetResults.filter((r) => r.status === 'unchanged');
    const unchangedPerceptual = assetResults.filter((r) => r.status === 'unchanged-perceptual');
    const skipped = assetResults.filter((r) => r.status === 'skipped-existing');
    const missing = assetResults.filter((r) => r.status === 'missing-source');
    console.log(
        `${copied.length} copied, ${unchangedExact.length + unchangedPerceptual.length} unchanged ` +
        `(${unchangedExact.length} exact, ${unchangedPerceptual.length} perceptual match), ` +
        `${skipped.length} already present (skipped), ${missing.length} missing source`
    );
    for (const r of copied.slice(0, maxListed)) console.log(`  COPIED  ${r.destRelPath}`);
    if (copied.length > maxListed) console.log(`  ... and ${copied.length - maxListed} more copied (--verbose lists them all)`);
    for (const r of missing) console.log(`  MISSING ${r.destRelPath}`);
}

function runJob(results: JobResult[], name: string, fn: () => string): void {
    try {
        const outputPath = fn();
        results.push({ name, ok: true, outputPath });
        console.log(`OK   ${name} -> ${outputPath}`);
    } catch (error: any) {
        results.push({ name, ok: false, error: error.message });
        console.error(`FAIL ${name}: ${error.message}`);
    }
}

async function runAll(
    paths: ResolvedPaths,
    outputDir: string,
    plannerDir?: string,
    refreshAssets = false,
    listMissingResources = false
): Promise<void> {
    const gameconfigPath = requireResolved(paths.gameconfigPath, 'gameconfig', '"all" mode requires --gameconfig or --assets-dir');
    const i2Path = requireResolved(paths.i2Path, 'i2', '"all" mode requires --i2 or --assets-dir');
    const globalConfigPath = paths.globalConfigPath;
    const assetsDir = paths.assetsDir;
    const visualsFilePath = paths.visualsFilePath;

    // Resolves where a fixed job's output should go: its mapped destination inside a
    // tacticusplanner checkout when --planner-dir is given, otherwise the flat --output-dir path.
    function resolvePath(jobName: string, filename: string): string {
        if (plannerDir) {
            const relPath = PLANNER_DESTINATIONS[jobName];
            if (!relPath) throw new Error(`No planner destination mapped for job "${jobName}"`);
            return path.join(plannerDir, relPath);
        }
        return path.join(outputDir, filename);
    }

    if (plannerDir) {
        fs.mkdirSync(plannerDir, { recursive: true });
    } else {
        fs.mkdirSync(outputDir, { recursive: true });
    }
    const results: JobResult[] = [];

    runJob(results, 'abilities', () =>
        writeJson(resolvePath('abilities', 'new-ability-data.json'), extractAbilities({ configPath: gameconfigPath, i2Path }))
    );

    runJob(results, 'crusade_shop', () =>
        writeJson(resolvePath('crusade_shop', 'new-crusade-shop-data.json'), getCrusadeShopData({ gameconfigPath }))
    );

    runJob(results, 'guild_boss', () => {
        if (!globalConfigPath) throw new Error('--global-config is required for guild_boss');
        return writeJson(resolvePath('guild_boss', 'guild_boss.json'), getGuildBossData({ globalConfigPath }));
    });

    runJob(results, 'guild_shop', () =>
        writeJson(resolvePath('guild_shop', 'new-guild-shop.json'), getGuildShopData({ gameconfigPath }))
    );

    runJob(results, 'hero_quests', () =>
        writeJson(resolvePath('hero_quests', 'hero-quests.json'), extractHeroQuests({ gameconfigPath }))
    );

    runJob(results, 'heroes', () =>
        writeJson(resolvePath('heroes', 'new-character-data2.json'), extractHeroes({ gameconfigPath }))
    );

    runJob(results, 'mows', () => writeJson(resolvePath('mows', 'new-mows-data2.json'), extractMows({ gameconfigPath })));

    // character_power emits 3 files from one extraction, so - like le_metadata/shop_event/etc.
    // below - it inlines its planner path instead of using PLANNER_DESTINATIONS (one dest per
    // job name), and each file gets its own runJob call so a per-file failure is reported (and
    // the summary line) on its own instead of being folded into one job.
    let characterPowerData: ReturnType<typeof extractCharacterPower> | undefined;
    const characterPowerDest = (filename: string): string =>
        plannerDir
            ? path.join(plannerDir, 'src/fsd/4-entities/unit/character-power/data', filename)
            : path.join(outputDir, filename);

    runJob(results, 'character_power:units', () => {
        characterPowerData = extractCharacterPower({ gameconfigPath });
        return writeJson(characterPowerDest('character-power-units.json'), characterPowerData.units);
    });
    runJob(results, 'character_power:items', () =>
        writeJson(characterPowerDest('character-power-items.json'), characterPowerData!.items)
    );
    runJob(results, 'character_power:upgrades', () =>
        writeJson(characterPowerDest('character-power-upgrades.json'), characterPowerData!.upgrades)
    );

    // l10n runs once per available I2Languages_*.json (needs assetsDir to enumerate them - there's
    // no single --i2 equivalent for "every language") and emits 7 files per language, so - like
    // character_power above - it inlines its planner path instead of using PLANNER_DESTINATIONS.
    // A missing assetsDir (or any other discovery failure) is reported as one l10n:discover
    // failure rather than aborting runAll, matching the find-then-loop :discover blocks below.
    const l10nDest = (lang: string, filename: string): string =>
        plannerDir
            ? path.join(plannerDir, 'src/fsd/5-shared/l10n/data', lang, filename)
            : path.join(outputDir, lang, filename);

    try {
        if (!assetsDir) throw new Error('--assets-dir is required for l10n');
        const l10nBundles = extractL10n({ gameconfigPath, assetsDir, globalConfigPath, listMissingResources });
        for (const [lang, bundle] of Object.entries(l10nBundles)) {
            for (const [file, value] of Object.entries(bundle)) {
                runJob(results, `l10n:${lang}:${file}`, () => writeJson(l10nDest(lang, `${file}.json`), value));
            }
        }
    } catch (error: any) {
        results.push({ name: 'l10n:discover', ok: false, error: error.message });
        console.error(`FAIL l10n:discover: ${error.message}`);
    }

    runJob(results, 'operations', () =>
        writeJson(resolvePath('operations', 'new-operations-data.json'), extractOperations({ gameconfigPath, i2Path }))
    );

    // planet_data has no tacticusplanner destination (it feeds tacops' season folders), so skip it there.
    if (!plannerDir) runJob(results, 'planet_data', () => {
        if (!globalConfigPath) throw new Error('--global-config is required for planet_data');
        return writeJson(resolvePath('planet_data', 'planet-data.json'), extractPlanetData({ globalConfigPath, i2Path }));
    });

    runJob(results, 'mythic_quests', () =>
        writeJson(resolvePath('mythic_quests', 'mythic-quests.json'), extractMythicQuests({ gameconfigPath, i2Path }))
    );

    runJob(results, 'rogue_trader', () =>
        writeJson(resolvePath('rogue_trader', 'new-rogue-trader.json'), getRogueTraderData({ gameconfigPath }))
    );

    runJob(results, 'traits', () => writeJson(resolvePath('traits', 'new-traits-data.json'), extractTraits({ i2Path })));

    runJob(results, 'war_shop', () => writeJson(resolvePath('war_shop', 'new-war-shop.json'), getWarShopData({ gameconfigPath })));

    runJob(results, 'recipe_data', () =>
        writeJson(resolvePath('recipe_data', 'new-recipe-data.json'), extractRecipeData({ gameconfigPath, i2Path, assetsDir }))
    );

    runJob(results, 'rank_up_data', () =>
        writeJson(resolvePath('rank_up_data', 'new-rank-up-data.json'), extractRankUpData({ gameconfigPath }))
    );

    runJob(results, 'character_data', () => {
        if (!assetsDir) throw new Error('--assets-dir is required for character_data');
        if (!visualsFilePath) throw new Error('--visuals-file (or --assets-dir) is required for character_data');
        return writeJson(
            resolvePath('character_data', 'new-character-data.json'),
            extractCharacterData({ gameconfigPath, i2Path, assetsDir, visualsFilePath })
        );
    });

    runJob(results, 'campaign_data', () =>
        writeJson(resolvePath('campaign_data', 'new-campaign-data.json'), extractCampaignData({ gameconfigPath }))
    );

    runJob(results, 'le_data', () => writeJson(resolvePath('le_data', 'new-le-data.json'), extractLeData({ gameconfigPath })));

    // Find-then-loop: le_metadata
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const events = discoverLegendaryEvents(data);
        for (const [id, summary] of events) {
            runJob(results, `le_metadata:${id}`, () => {
                const eventData = extractLegendaryEventMetadata({ gameconfigPath, id, i2Path });
                const filename = `${id}-${kebabCase(summary.name)}.json`;
                const outputPath = plannerDir
                    ? path.join(plannerDir, 'src/fsd/4-entities/lre/data', filename)
                    : path.join(outputDir, filename);
                return writeJson(outputPath, eventData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'le_metadata:discover', ok: false, error: error.message });
        console.error(`FAIL le_metadata:discover: ${error.message}`);
    }

    runJob(results, 'mow_data', () => {
        if (!assetsDir) throw new Error('--assets-dir is required for mow_data');
        return writeJson(resolvePath('mow_data', 'new-mow-data.json'), extractMowData({ gameconfigPath, assetsDir }));
    });

    runJob(results, 'npc_data', () => {
        if (!assetsDir) throw new Error('--assets-dir is required for npc_data');
        if (!visualsFilePath) throw new Error('--visuals-file (or --assets-dir) is required for npc_data');
        return writeJson(
            resolvePath('npc_data', 'new-npc-data.json'),
            extractNpcData({ gameconfigPath, assetsDir, visualsFilePath })
        );
    });

    let equipmentData: ReturnType<typeof extractEquipmentData> | undefined;
    runJob(results, 'equipment_data', () => {
        equipmentData = extractEquipmentData({ gameconfigPath });
        return writeJson(resolvePath('equipment_data', 'new-equipment-data.json'), equipmentData);
    });

    runJob(results, 'ability_icons', () => {
        if (!assetsDir) throw new Error('--assets-dir is required for ability_icons');
        return writeText(
            resolvePath('ability_icons', 'ability-icons.ts'),
            extractAbilityIcons({ gameconfigPath, i2Path, assetsDir, globalConfigPath })
        );
    });

    // Find-then-loop: product_calendars
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const calendars = discoverCalendars(data);
        for (const name of calendars.keys()) {
            runJob(results, `product_calendars:${name}`, () => {
                const calendarData = extractCalendar({ gameconfigPath, calendarName: name, i2Path });
                const outputPath = plannerDir
                    ? path.join(plannerDir, plannerProductCalendarPath(name))
                    : path.join(outputDir, deriveProductCalendarFilename(name));
                return writeJson(outputPath, calendarData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'product_calendars:discover', ok: false, error: error.message });
        console.error(`FAIL product_calendars:discover: ${error.message}`);
    }

    // Find-then-loop: shop_event
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const events = discoverShopEvents(data);
        for (const name of events.keys()) {
            // The pre-weekly "marchEventShop" is still in GameConfig, but the planner has no page for it.
            if (name === 'march') continue;
            runJob(results, `shop_event:${name}`, () => {
                const eventData = extractShopEvent({ gameconfigPath, eventName: name, i2Path, assetsDir });
                // Named after the event's own title ("skull-harvest"), falling back to the shop tab name.
                const filename = deriveShopEventFilename(name, eventData.title ?? eventData.shopTabTitle);
                const outputPath = plannerDir
                    ? path.join(plannerDir, 'src/fsd/4-entities/shops/data', filename)
                    : path.join(outputDir, filename);
                return writeJson(outputPath, eventData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'shop_event:discover', ok: false, error: error.message });
        console.error(`FAIL shop_event:discover: ${error.message}`);
    }

    // Find-then-loop: homescreen_event
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const events = discoverHomescreenEvents(data);
        for (const name of events.keys()) {
            runJob(results, `homescreen_event:${name}`, () => {
                const eventData = extractHomescreenEvent({ gameconfigPath, eventName: name, i2Path, assetsDir });
                const filename = `${kebabCase(name)}.json`;
                // No tacticusplanner destination is confirmed for these yet (plan-hse.tsx is a
                // static calculator today, not data-driven) - this follows the same
                // 4-entities/<domain>/data convention as everything else but, unlike
                // PLANNER_DESTINATIONS, hasn't been checked against the live repo.
                const outputPath = plannerDir
                    ? path.join(plannerDir, 'src/fsd/4-entities/homescreen_events/data', filename)
                    : path.join(outputDir, filename);
                return writeJson(outputPath, eventData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'homescreen_event:discover', ok: false, error: error.message });
        console.error(`FAIL homescreen_event:discover: ${error.message}`);
    }

    // Find-then-loop: survival_event
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const events = discoverSurvivalEvents(data);
        for (const name of events.keys()) {
            runJob(results, `survival_event:${name}`, () => {
                const eventData = extractSurvivalEvent({ gameconfigPath, eventName: name, i2Path });
                const filename = `${kebabCase(name)}.json`;
                // No tacticusplanner destination is confirmed for these yet - follows the same
                // 4-entities/<domain>/data convention as everything else but, unlike
                // PLANNER_DESTINATIONS, hasn't been checked against the live repo.
                const outputPath = plannerDir
                    ? path.join(plannerDir, 'src/fsd/4-entities/survival/data', filename)
                    : path.join(outputDir, filename);
                return writeJson(outputPath, eventData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'survival_event:discover', ok: false, error: error.message });
        console.error(`FAIL survival_event:discover: ${error.message}`);
    }

    // Find-then-loop: blessed_req_banner
    try {
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const banners = discoverBlessedReqBanners(data);
        for (const bannerId of banners.keys()) {
            runJob(results, `blessed_req_banner:${bannerId}`, () => {
                const bannerData = extractBlessedReqBanner({ gameconfigPath, bannerId, i2Path });
                const filename = `${kebabCase(bannerId)}.json`;
                // No tacticusplanner destination is confirmed for these yet - follows the same
                // 4-entities/<domain>/data convention as everything else but, unlike
                // PLANNER_DESTINATIONS, hasn't been checked against the live repo.
                const outputPath = plannerDir
                    ? path.join(plannerDir, 'src/fsd/4-entities/blessed_req_banners/data', filename)
                    : path.join(outputDir, filename);
                return writeJson(outputPath, bannerData);
            });
        }
    } catch (error: any) {
        results.push({ name: 'blessed_req_banner:discover', ok: false, error: error.message });
        console.error(`FAIL blessed_req_banner:discover: ${error.message}`);
    }

    // Asset copying only makes sense against a tacticusplanner checkout - --output-dir's flat
    // dump has no snowprint_assets/<subfolder> convention to target.
    if (plannerDir && assetsDir) {
        const assetRefs: AssetRef[] = [];
        for (const jobName of ['character_data', 'npc_data', 'mow_data', 'recipe_data', 'ability_icons']) {
            const job = results.find((r) => r.name === jobName);
            if (job?.ok && job.outputPath) {
                assetRefs.push(...findAssetRefs(fs.readFileSync(job.outputPath, 'utf-8'), assetsDir));
            }
        }
        // Shop events name their interstitial sprite by file name only (no snowprint_assets/ path to scan for).
        for (const job of results.filter((r) => r.name.startsWith('shop_event:') && r.ok && r.outputPath)) {
            const interstitial = JSON.parse(fs.readFileSync(job.outputPath!, 'utf-8')).interstitial;
            if (interstitial) {
                assetRefs.push({ destRelPath: `misc/${interstitial}`, sourceAbsPath: path.join(assetsDir, 'sprites', interstitial) });
            }
        }
        // Likewise homescreen events name their game mode icon by file name only.
        for (const job of results.filter((r) => r.name.startsWith('homescreen_event:') && r.ok && r.outputPath)) {
            const icon = JSON.parse(fs.readFileSync(job.outputPath!, 'utf-8')).gameModeIcon;
            if (icon) {
                assetRefs.push({ destRelPath: `misc/${icon}`, sourceAbsPath: path.join(assetsDir, 'sprites', icon) });
            }
        }
        const equipmentJob = results.find((r) => r.name === 'equipment_data');
        if (equipmentJob?.ok && equipmentData) {
            assetRefs.push(...collectEquipmentIconAssets(Object.keys(equipmentData), assetsDir));
        }

        const dedupedRefs = [...new Map(assetRefs.map((r) => [r.destRelPath, r])).values()];
        const assetResults: Array<AssetRef & { status: AssetCopyStatus }> = [];
        for (const r of dedupedRefs) {
            const status = await copyAssetIfNeeded(
                r.sourceAbsPath,
                path.join(plannerDir, 'src/assets/images/snowprint_assets', r.destRelPath),
                refreshAssets
            );
            assetResults.push({ ...r, status });
        }

        printAssetSummary(assetResults, refreshAssets);
    }

    console.log('');
    console.log('=== Summary ===');
    const succeeded = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    console.log(`${succeeded.length} succeeded, ${failed.length} failed`);
    for (const r of succeeded) console.log(`  OK   ${r.name} -> ${r.outputPath}`);
    for (const r of failed) console.log(`  FAIL ${r.name}: ${r.error}`);

    if (failed.length > 0) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// "tacops" mode - `all --tacops-dir <tacops checkout>`. The counterpart of --planner-dir for the
// TacOps app: writes the asset categories it consumes straight into that checkout
// (src/assets/<category>/ for bundled assets, board-assets/ for the board backgrounds and spawn
// points that are fetched at runtime instead of bundled). Only the jobs named by --tacops-jobs
// run; the default skips character_power because it overwrites tracked JSON and, like every
// other GameConfig-derived file there, must only come from the live/public GameConfig.
// ---------------------------------------------------------------------------

const TACOPS_JOBS = ['avatars', 'items', 'boards', 'character_power'];
const TACOPS_DEFAULT_JOBS = ['avatars', 'items', 'boards'];

const BOARD_SOURCE_HINT =
    'run asset_extract.py on a build that has them - ~/Downloads/Tacticus 2.app (1.43.94, the marketing build, has all 69 PVP boards) ' +
    'or the bundles under ~/Library/Application Support/com.snowprintstudios.loki.qa - then pass that extraction as --boards-assets-dir';

// Older GameConfig snapshots in the datamine checkout: expired events (e.g. frameHolidays2025) fall out of the
// live config, but their frame sprites stay in the dump.
function findHistoricalGameconfigs(dir: string, mainPath: string): string[] {
    const main = fs.realpathSync(mainPath);
    return fs
        .readdirSync(dir)
        .filter((f) => /^gameconfig[._].*\.json$/i.test(f))
        .map((f) => path.join(dir, f))
        .filter((f) => fs.realpathSync(f) !== main)
        .sort();
}

async function copySpriteCopies(
    copies: SpriteCopy[],
    tacopsDir: string,
    refreshAssets: boolean
): Promise<Array<SpriteCopy & { status: AssetCopyStatus }>> {
    const results: Array<SpriteCopy & { status: AssetCopyStatus }> = [];
    for (const copy of copies) {
        const status = await copyAssetIfNeeded(copy.sourceAbsPath, path.join(tacopsDir, copy.destRelPath), refreshAssets);
        results.push({ ...copy, status });
    }
    return results;
}

async function runTacops(
    paths: ResolvedPaths,
    tacopsDir: string,
    boardsAssetsDir: string | undefined,
    jobs: string[],
    refreshAssets: boolean,
    historyDir: string,
    verbose: boolean,
    plainBoards: boolean,
    boardSpawnSet: number | undefined
): Promise<void> {
    if (!fs.existsSync(tacopsDir) || !fs.statSync(tacopsDir).isDirectory()) {
        throw new Error(`--tacops-dir "${tacopsDir}" is not a directory (expected a tacops checkout)`);
    }
    for (const job of jobs) {
        if (!TACOPS_JOBS.includes(job)) throw new Error(`Unknown --tacops-jobs entry "${job}" - one of: ${TACOPS_JOBS.join(', ')}`);
    }
    const gameconfigPath = requireResolved(paths.gameconfigPath, 'gameconfig', '--tacops-dir needs --gameconfig or --assets-dir');
    const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', '--tacops-dir needs --assets-dir (the sprites folder lives under it)');

    const results: JobResult[] = [];
    const assetResults: Array<{ destRelPath: string; status: AssetCopyStatus }> = [];
    const notes: string[] = [];

    if (jobs.includes('avatars')) {
        const { avatars, frames } = collectAvatarAssets(assetsDir);
        runJob(results, 'avatars', () => {
            const index = buildAvatarFrameIndex([gameconfigPath, ...findHistoricalGameconfigs(historyDir, gameconfigPath)], frames);
            notes.push(`avatars: ${avatars.length} avatar sprites, ${frames.length} frame sprites`);
            notes.push(`avatar-frames/index.json: ${Object.keys(index.index).length} frame ids resolved`);
            if (index.unresolvedIds.length > 0) notes.push(`  frame ids with no (or an ambiguous) sprite, left out: ${index.unresolvedIds.join(', ')}`);
            notes.push(`  frame sprites no frame id maps to, left out of index.json (${index.unmappedFrameFiles.length}): ${index.unmappedFrameFiles.join(', ')}`);
            return writeJson(path.join(tacopsDir, 'src/assets/avatar-frames/index.json'), index.index);
        });
        assetResults.push(...(await copySpriteCopies([...avatars, ...frames], tacopsDir, refreshAssets)));
    }

    if (jobs.includes('items')) {
        const icons = collectAllItemIconAssets(assetsDir);
        const frames = collectItemFrameAssets(assetsDir);
        const data = JSON.parse(fs.readFileSync(gameconfigPath, 'utf-8'));
        const gaps = findItemIconGaps(Object.keys(data.clientGameConfig.items), assetsDir);
        notes.push(`items: ${icons.length} item icons, ${frames.copies.length} rarity frames`);
        if (frames.missing.length > 0) notes.push(`  rarity frames not in the dump: ${frames.missing.join(', ')}`);
        notes.push(`  item ids with no icon sprite (${gaps.idsWithoutSprite.length}): ${gaps.idsWithoutSprite.join(', ')}`);
        notes.push(`  icon sprites no item id points at (${gaps.spritesWithoutId.length}): ${gaps.spritesWithoutId.join(', ')}`);
        results.push({ name: 'items', ok: true, outputPath: path.join(tacopsDir, 'src/assets/item-icons') });
        console.log(`OK   items -> ${path.join(tacopsDir, 'src/assets/{item-icons,item-frames}')}`);
        assetResults.push(...(await copySpriteCopies([...icons, ...frames.copies], tacopsDir, refreshAssets)));
    }

    if (jobs.includes('character_power')) {
        runJob(results, 'character_power', () => {
            const data = extractCharacterPower({ gameconfigPath });
            writeJson(path.join(tacopsDir, 'src/assets/character-power-units.json'), data.units);
            writeJson(path.join(tacopsDir, 'src/assets/character-power-items.json'), data.items);
            return writeJson(path.join(tacopsDir, 'src/assets/character-power-upgrades.json'), data.upgrades);
        });
    }

    if (jobs.includes('boards')) {
        try {
            const boards = await extractBoards({ gameconfigPath, boardsAssetsDir: boardsAssetsDir ?? assetsDir,
                drawOverlay: !plainBoards,
                overlaySpawnSet: boardSpawnSet,
            });
            // Without any board source this would replace the tracked spawn-points.json with an empty one.
            if (boards.images.length === 0) {
                throw new Error(`no board backgrounds found, so nothing was written. ${BOARD_SOURCE_HINT}`);
            }
            for (const image of boards.images) {
                const dest = path.join(tacopsDir, 'board-assets/boards', `${image.boardId}_Visual.png`);
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, image.png);
            }
            // sorted keys (extractBoards builds them in sorted order) keep the file diff-friendly across runs
            const spawnPath = writeJson(path.join(tacopsDir, 'board-assets/spawn-points.json'), boards.spawnPoints);
            results.push({ name: 'boards', ok: true, outputPath: path.join(tacopsDir, 'board-assets') });
            console.log(`OK   boards -> ${path.join(tacopsDir, 'board-assets')} (${boards.images.length} backgrounds, ${spawnPath})`);

            const problems = boards.problems;
            notes.push(
                `boards: ${boards.images.length} backgrounds, cropped + downsampled 0.25, ` +
                    (plainBoards ? 'plain (no grid or spawn points)' : `with the hex grid and ${boardSpawnSet === undefined ? "each board's own SpawnPointsSet" : `SpawnPointSets[${boardSpawnSet}]`} drawn on - the 5 player (blue) and 5 enemy (yellow) lineup spawns`) +
                    '; spawn-point x/y are in that image\'s pixel space'
            );
            if (problems.missingSource.length > 0) {
                notes.push(`  MISSING SOURCE for ${problems.missingSource.length} board(s): ${problems.missingSource.map((p) => p.boardId).join(', ')}`);
                notes.push(`    -> ${BOARD_SOURCE_HINT}`);
            }
            if (problems.needsCalibration.length > 0) {
                notes.push(`  NEEDS CALIBRATION (size not in hex_map_core BOARD_PARAMS, not exported): ${problems.needsCalibration.map((p) => `${p.boardId} (${p.size})`).join(', ')}`);
            }
            if (problems.uncalibratedBoards.length > 0) {
                const sizes = [...new Set(problems.uncalibratedBoards.map((p) => p.size))].join(', ');
                notes.push(`  CHECKED BY EYE ONLY: ${problems.uncalibratedBoards.length} board(s) use a size (${sizes}) whose camera constants are unconfirmed - their spawn pixels can be a few px off`);
            }
            if (problems.unresolvedSpawnPoints.length > 0) {
                notes.push(`  ${problems.unresolvedSpawnPoints.length} spawn point(s) sit on no drawable tile and were left out, e.g. ${JSON.stringify(problems.unresolvedSpawnPoints[0])}`);
            }
            if (problems.ambiguousSpawnPoints > 0) {
                notes.push(`  ${problems.ambiguousSpawnPoints} spawn point(s) map to more than one drawable tile (first used)`);
            }
        } catch (error: any) {
            results.push({ name: 'boards', ok: false, error: error.message });
            console.error(`FAIL boards: ${error.message}`);
        }
    }

    if (assetResults.length > 0) printAssetSummary(assetResults, refreshAssets, verbose ? Infinity : 10);

    console.log('');
    console.log('=== Notes ===');
    for (const note of notes) console.log(note);

    console.log('');
    console.log('=== Summary ===');
    const failed = results.filter((r) => !r.ok);
    console.log(`${results.length - failed.length} succeeded, ${failed.length} failed`);
    for (const r of results.filter((r) => r.ok)) console.log(`  OK   ${r.name} -> ${r.outputPath}`);
    for (const r of failed) console.log(`  FAIL ${r.name}: ${r.error}`);
    if (failed.length > 0) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// "run one" - interactive/manual use, passes through each extractor's own
// options, prints the result to stdout instead of writing a file.
// ---------------------------------------------------------------------------

function printJson(value: unknown): void {
    console.log(JSON.stringify(value, null, 2));
}

const EXTRACTOR_NAMES = [
    'abilities', 'ability_icons', 'armageddon', 'avatars', 'boards', 'campaign_data', 'ce_gold_medal_rewards', 'character_data',
    'character_power', 'crusade_shop', 'equipment_data', 'guild_boss', 'guild_shop', 'hero_quests', 'heroes', 'homescreen_event',
    'incursion_enemies', 'l10n', 'le_data', 'le_metadata', 'mow_data', 'mows', 'mythic_quests', 'npc_data', 'onslaught', 'operations', 'pierce',
    'planet_data', 'product_calendars', 'rank_up_data', 'real_money_products', 'recipe_data', 'rogue_trader', 'season_lineups',
    'shop_event', 'survival_events', 'survival_offers', 'traits', 'war_shop',
];

async function runOne(name: string, flags: Record<string, string>, paths: ResolvedPaths): Promise<void> {
    const format = flags.format ?? 'text';

    switch (name) {
        case 'abilities': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts abilities --gameconfig <p> --i2 <p> (or --assets-dir)');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts abilities --gameconfig <p> --i2 <p> (or --assets-dir)');
            printJson(extractAbilities({ configPath: gc, i2Path: i2 }));
            return;
        }
        case 'ability_icons': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts ability_icons --gameconfig <p> --i2 <p> --assets-dir <p> [--global-config <p>]');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts ability_icons --gameconfig <p> --i2 <p> --assets-dir <p> [--global-config <p>]');
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', 'Usage: extract_all.ts ability_icons --gameconfig <p> --i2 <p> --assets-dir <p> [--global-config <p>]');
            console.log(extractAbilityIcons({ gameconfigPath: gc, i2Path: i2, assetsDir, globalConfigPath: paths.globalConfigPath }));
            return;
        }
        case 'armageddon': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts armageddon --gameconfig <p> [--format text|json] (or --assets-dir)');
            if (format === 'json') {
                printJson(extractArmageddon({ gameconfigPath: gc }));
            } else {
                const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
                console.log(formatArmageddonCsv(data));
            }
            return;
        }
        case 'avatars': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts avatars --gameconfig <p> --assets-dir <p> [--history-gameconfig-dir <p>]');
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', 'Usage: extract_all.ts avatars --gameconfig <p> --assets-dir <p> [--history-gameconfig-dir <p>]');
            const { avatars, frames } = collectAvatarAssets(assetsDir);
            const historyDir = flags['history-gameconfig-dir'] ?? process.cwd();
            const index = buildAvatarFrameIndex([gc, ...findHistoricalGameconfigs(historyDir, gc)], frames);
            printJson({ avatarSprites: avatars.length, frameSprites: frames.length, ...index });
            return;
        }
        case 'boards': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts boards --gameconfig <p> [--boards-assets-dir <p>] [--board <id[,id...]>] (or --assets-dir)');
            const boardsAssetsDir = requireResolved(flags['boards-assets-dir'] ?? paths.assetsDir, 'boards-assets-dir', 'Usage: extract_all.ts boards --gameconfig <p> --boards-assets-dir <p>');
            const boardIds = flags.board && flags.board !== 'true' ? flags.board.split(',') : undefined;
            const result = await extractBoards({ gameconfigPath: gc, boardsAssetsDir, boardIds });
            // Spawn points to stdout like the other single-job extractors; the board PNGs only get written by `all --tacops-dir`.
            printJson(result.spawnPoints);
            console.error(`${result.images.length} board backgrounds rendered (not written in single-job mode); problems: ${JSON.stringify(result.problems)}`);
            if (result.problems.missingSource.length > 0) console.error(`Missing board sources: ${BOARD_SOURCE_HINT}`);
            return;
        }
        case 'blessed_req_banner': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts blessed_req_banner --gameconfig <p> --mode find|extract ... [--i2 <p>] (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts blessed_req_banner --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            const i2 = flags.i2 ?? paths.i2Path;
            if (mode === 'find') {
                console.log(formatBlessedReqBannerFindResults(data, i2, flags.glob));
                return;
            }
            const bannerId = requireFlag(flags, 'id', 'Usage: extract_all.ts blessed_req_banner --gameconfig <p> --mode extract --id <name> [--i2 <p>]');
            printJson(extractBlessedReqBanner({ gameconfigPath: gc, bannerId, i2Path: i2 }));
            return;
        }
        case 'campaign_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts campaign_data --gameconfig <p> (or --assets-dir)');
            printJson(extractCampaignData({ gameconfigPath: gc }));
            return;
        }
        case 'ce_gold_medal_rewards': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts ce_gold_medal_rewards --gameconfig <p> (or --assets-dir)');
            printJson(extractCeGoldMedalRewards({ gameconfigPath: gc }));
            return;
        }
        case 'character_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts character_data --gameconfig <p> --i2 <p> --assets-dir <p> [--visuals-file <p>]');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts character_data --gameconfig <p> --i2 <p> --assets-dir <p> [--visuals-file <p>]');
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', 'Usage: extract_all.ts character_data --gameconfig <p> --i2 <p> --assets-dir <p> [--visuals-file <p>]');
            const visualsFilePath = requireResolved(paths.visualsFilePath, 'visuals-file', 'Usage: extract_all.ts character_data --gameconfig <p> --i2 <p> --assets-dir <p> [--visuals-file <p>]');
            printJson(extractCharacterData({ gameconfigPath: gc, i2Path: i2, assetsDir, visualsFilePath }));
            return;
        }
        case 'character_power': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts character_power --gameconfig <p> [--dataset units|items|upgrades] (or --assets-dir)');
            const data = extractCharacterPower({ gameconfigPath: gc });
            const dataset = flags.dataset;
            if (dataset === 'units' || dataset === 'items' || dataset === 'upgrades') {
                printJson(data[dataset]);
            } else {
                printJson(data);
            }
            return;
        }
        case 'crusade_shop': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts crusade_shop --gameconfig <p> [--pl <n>] [--mythic yes|no] [--tier ...] [--format text|json] (or --assets-dir)');
            const playerLevel = parsePlayerLevel(flags.pl);
            const hasMythic = parseHasMythic(flags.mythic);
            const tier = parseTier(flags.tier);
            const shop = getCrusadeShopData({ gameconfigPath: gc, playerLevel, hasMythic, tier });
            if (format === 'json') {
                printJson(shop);
            } else {
                const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
                console.log(formatCrusadeShopCsv(shop, data));
            }
            return;
        }
        case 'equipment_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts equipment_data --gameconfig <p> (or --assets-dir)');
            printJson(extractEquipmentData({ gameconfigPath: gc }));
            return;
        }
        case 'guild_boss': {
            const gcfg = requireResolved(paths.globalConfigPath, 'global-config', 'Usage: extract_all.ts guild_boss --global-config <p> [--summary] (or --assets-dir)');
            if ('summary' in flags) {
                console.log(summarizeActiveGuildBossSeason({ globalConfigPath: gcfg }));
            } else {
                printJson(getGuildBossData({ globalConfigPath: gcfg }));
            }
            return;
        }
        case 'guild_shop': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts guild_shop --gameconfig <p> [--format text|json] (or --assets-dir)');
            const shop = getGuildShopData({ gameconfigPath: gc });
            if (format === 'json') {
                printJson(shop);
            } else {
                const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
                console.log(formatGuildShopCsv(shop, data));
            }
            return;
        }
        case 'hero_quests': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts hero_quests --gameconfig <p> (or --assets-dir)');
            printJson(extractHeroQuests({ gameconfigPath: gc }));
            return;
        }
        case 'heroes': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts heroes --gameconfig <p> (or --assets-dir)');
            printJson(extractHeroes({ gameconfigPath: gc }));
            return;
        }
        case 'homescreen_event': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts homescreen_event --gameconfig <p> --mode find|extract ... [--i2 <p>] (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts homescreen_event --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            const i2 = flags.i2 ?? paths.i2Path;
            if (mode === 'find') {
                console.log(formatHomescreenEventFindResults(data, i2, flags.glob));
                return;
            }
            const eventName = requireFlag(flags, 'event', 'Usage: extract_all.ts homescreen_event --gameconfig <p> --mode extract --event <name> [--i2 <p>]');
            printJson(extractHomescreenEvent({ gameconfigPath: gc, eventName, i2Path: i2, assetsDir: paths.assetsDir }));
            return;
        }
        case 'incursion_enemies': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts incursion_enemies --gameconfig <p> (or --assets-dir)');
            printJson(extractIncursionEnemies({ gameconfigPath: gc }));
            return;
        }
        case 'l10n': {
            const usage = 'Usage: extract_all.ts l10n --gameconfig <p> --assets-dir <p> [--global-config <p>] [--lang <code>] [--dataset <file>] [--list-missing-resources]';
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', usage);
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', usage);
            const listMissingResources = 'list-missing-resources' in flags;
            const bundles = extractL10n({ gameconfigPath: gc, assetsDir, globalConfigPath: paths.globalConfigPath, listMissingResources });
            const lang = flags.lang;
            const dataset = flags.dataset;
            if (lang && !(lang in bundles)) {
                throw new Error(`Unknown --lang "${lang}". Available: ${Object.keys(bundles).sort().join(', ')}`);
            }
            const selected: Record<string, any> = lang ? { [lang]: bundles[lang] } : bundles;
            if (dataset) {
                const narrowed: Record<string, any> = {};
                for (const [code, bundle] of Object.entries(selected)) narrowed[code] = (bundle as any)[dataset];
                printJson(narrowed);
            } else {
                printJson(selected);
            }
            return;
        }
        case 'le_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts le_data --gameconfig <p> (or --assets-dir)');
            printJson(extractLeData({ gameconfigPath: gc }));
            return;
        }
        case 'le_metadata': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts le_metadata --gameconfig <p> --mode find|extract ... [--i2 <p>] (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts le_metadata --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            if (mode === 'find') {
                console.log(formatLegendaryEventFindResults(data, flags.glob));
                return;
            }
            const id = requireFlag(flags, 'id', 'Usage: extract_all.ts le_metadata --gameconfig <p> --mode extract --id <n> [--i2 <p>]');
            printJson(extractLegendaryEventMetadata({ gameconfigPath: gc, id, i2Path: flags.i2 ?? paths.i2Path }));
            return;
        }
        case 'mow_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts mow_data --gameconfig <p> --assets-dir <p>');
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', 'Usage: extract_all.ts mow_data --gameconfig <p> --assets-dir <p>');
            printJson(extractMowData({ gameconfigPath: gc, assetsDir }));
            return;
        }
        case 'mows': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts mows --gameconfig <p> (or --assets-dir)');
            printJson(extractMows({ gameconfigPath: gc }));
            return;
        }
        case 'mythic_quests': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts mythic_quests --gameconfig <p> --i2 <p> [--format text|json] [--ignore-missing-descriptions] (or --assets-dir)');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts mythic_quests --gameconfig <p> --i2 <p> [--format text|json] [--ignore-missing-descriptions] (or --assets-dir)');
            const result = extractMythicQuests({
                gameconfigPath: gc,
                i2Path: i2,
                ignoreMissingDescriptions: 'ignore-missing-descriptions' in flags,
            });
            if (format === 'json') {
                printJson(result);
            } else {
                console.log(formatMythicQuestsText(result.quests));
            }
            return;
        }
        case 'npc_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts npc_data --gameconfig <p> --assets-dir <p> [--visuals-file <p>]');
            const assetsDir = requireResolved(paths.assetsDir, 'assets-dir', 'Usage: extract_all.ts npc_data --gameconfig <p> --assets-dir <p> [--visuals-file <p>]');
            const visualsFilePath = requireResolved(paths.visualsFilePath, 'visuals-file', 'Usage: extract_all.ts npc_data --gameconfig <p> --assets-dir <p> [--visuals-file <p>]');
            printJson(extractNpcData({ gameconfigPath: gc, assetsDir, visualsFilePath }));
            return;
        }
        case 'onslaught': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts onslaught --gameconfig <p> (or --assets-dir)');
            const result = extractOnslaught({ gameconfigPath: gc });
            if (format === 'json') {
                printJson(result.structuredData);
            } else {
                console.log(result.statsCsv);
            }
            return;
        }
        case 'operations': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts operations --gameconfig <p> --i2 <p> (or --assets-dir)');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts operations --gameconfig <p> --i2 <p> (or --assets-dir)');
            printJson(extractOperations({ gameconfigPath: gc, i2Path: i2 }));
            return;
        }
        case 'pierce': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts pierce --gameconfig <p> (or --assets-dir)');
            printJson(extractPierce({ gameconfigPath: gc }));
            return;
        }
        case 'planet_data': {
            const gcfg = requireResolved(paths.globalConfigPath, 'global-config', 'Usage: extract_all.ts planet_data --global-config <p> --i2 <p> (or --assets-dir)');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts planet_data --global-config <p> --i2 <p> (or --assets-dir)');
            printJson(extractPlanetData({ globalConfigPath: gcfg, i2Path: i2, planetSetId: flags['planet-set'] }));
            return;
        }
        case 'product_calendars': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts product_calendars --gameconfig <p> --mode find|extract ... (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts product_calendars --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            if (mode === 'find') {
                console.log(formatCalendarFindResults(data, flags.glob));
                return;
            }
            const calendarName = requireFlag(flags, 'calendar', 'Usage: extract_all.ts product_calendars --gameconfig <p> --mode extract --calendar <name>');
            const calendarData = extractCalendar({ gameconfigPath: gc, calendarName, i2Path: flags.i2 ?? paths.i2Path });
            if (format === 'json') {
                printJson(calendarData);
            } else {
                console.log(printCalendarText(calendarData, data));
            }
            return;
        }
        case 'rank_up_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts rank_up_data --gameconfig <p> (or --assets-dir)');
            printJson(extractRankUpData({ gameconfigPath: gc }));
            return;
        }
        case 'real_money_products': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts real_money_products --gameconfig <p> --glob_pattern <glob> (or --assets-dir)');
            const globPattern = requireFlag(flags, 'glob_pattern', 'Usage: extract_all.ts real_money_products --gameconfig <p> --glob_pattern <glob>');
            const matches = findRealMoneyProducts({ gameconfigPath: gc, globPattern });
            if (format === 'json') {
                printJson(matches);
            } else if (matches.length === 0) {
                console.log(`No products matched pattern: ${globPattern}`);
            } else {
                for (const m of matches) console.log(`${m.name}  category=${m.category}  price=${m.price}  rewards=${m.rewards}`);
            }
            return;
        }
        case 'recipe_data': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts recipe_data --gameconfig <p> --i2 <p> (or --assets-dir)');
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts recipe_data --gameconfig <p> --i2 <p> (or --assets-dir)');
            printJson(extractRecipeData({ gameconfigPath: gc, i2Path: i2, assetsDir: paths.assetsDir }));
            return;
        }
        case 'rogue_trader': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts rogue_trader --gameconfig <p> [--format text|json] (or --assets-dir)');
            const shop = getRogueTraderData({ gameconfigPath: gc });
            if (format === 'json') {
                printJson(shop);
            } else {
                const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
                console.log(formatRogueTraderCsv(shop, data));
            }
            return;
        }
        case 'season_lineups': {
            const gcfg = requireResolved(
                paths.globalConfigPath,
                'global-config',
                'Usage: extract_all.ts season_lineups --global-config <p> [--overlay season-lineups.json] [--capture-season N] [--captured-at <iso>] (or --assets-dir)'
            );
            const overlayPath = flags.overlay ?? 'season-lineups.json';
            const result = mergeSeasonLineups({
                globalConfigPath: gcfg,
                overlayPath,
                captureSeason: flags['capture-season'] ? Number(flags['capture-season']) : undefined,
                capturedAt: flags['captured-at'],
                configVersion: flags['config-version'],
            });
            console.log(formatMergeSummary(result, overlayPath));
            return;
        }
        case 'shop_event': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts shop_event --gameconfig <p> --mode find|extract ... (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts shop_event --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            if (mode === 'find') {
                console.log(formatShopEventFindResults(data, flags.glob));
                return;
            }
            const eventName = requireFlag(flags, 'event', 'Usage: extract_all.ts shop_event --gameconfig <p> --mode extract --event <name> [--level L|M|H]');
            const level = parseLevel(flags.level);
            const eventData = extractShopEvent({ gameconfigPath: gc, eventName, i2Path: flags.i2 ?? paths.i2Path, level, assetsDir: paths.assetsDir });
            if (format === 'json') {
                printJson(eventData);
            } else {
                console.log(printShopEventText(eventData, data, level));
            }
            return;
        }
        case 'survival_events': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts survival_events --gameconfig <p> --mode find|extract ... [--i2 <p>] (or --assets-dir)');
            const mode = requireFlag(flags, 'mode', 'Usage: extract_all.ts survival_events --gameconfig <p> --mode find|extract ...');
            const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
            if (mode === 'find') {
                console.log(formatSurvivalEventFindResults(data, flags.glob));
                return;
            }
            const eventName = requireFlag(flags, 'event', 'Usage: extract_all.ts survival_events --gameconfig <p> --mode extract --event <name> [--i2 <p>]');
            printJson(extractSurvivalEvent({ gameconfigPath: gc, eventName, i2Path: flags.i2 ?? paths.i2Path }));
            return;
        }
        case 'survival_offers': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts survival_offers --gameconfig <p> (or --assets-dir)');
            printJson(extractSurvivalOffers({ gameconfigPath: gc }));
            return;
        }
        case 'traits': {
            const i2 = requireResolved(paths.i2Path, 'i2', 'Usage: extract_all.ts traits --i2 <p> (or --assets-dir)');
            printJson(extractTraits({ i2Path: i2 }));
            return;
        }
        case 'war_shop': {
            const gc = requireResolved(paths.gameconfigPath, 'gameconfig', 'Usage: extract_all.ts war_shop --gameconfig <p> [--format text|json] (or --assets-dir)');
            const shop = getWarShopData({ gameconfigPath: gc });
            if (format === 'json') {
                printJson(shop);
            } else {
                const data = JSON.parse(fs.readFileSync(gc, 'utf-8'));
                console.log(formatWarShopCsv(shop, data));
            }
            return;
        }
        default:
            throw new Error(`Unknown extractor: ${name}. Run with "all" or one of: ${EXTRACTOR_NAMES.join(', ')}`);
    }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
    const { positional, flags } = parseArgs(process.argv.slice(2));

    if (!positional) {
        console.error('Usage: npx tsx extract_all.ts all --assets-dir <extracted-assets-root> [--output-dir /tmp/mined | --planner-dir <tacticusplanner-checkout>]');
        console.error(
            '       npx tsx extract_all.ts all --gameconfig <p> --i2 <p> [--global-config <p>] [--visuals-file <p>] [--output-dir /tmp/mined | --planner-dir <tacticusplanner-checkout>]'
        );
        console.error(
            '       npx tsx extract_all.ts all --assets-dir <extracted-assets-root> --tacops-dir <tacops-checkout> [--boards-assets-dir <root with all PVP boards>] [--tacops-jobs avatars,items,boards,character_power] [--plain-boards] [--board-spawn-set <n>] [--refresh-assets] [--verbose]'
        );
        console.error('       npx tsx extract_all.ts <extractor-name> --assets-dir <p> [extractor-specific flags]');
        console.error(`       (extractor-name is one of: ${EXTRACTOR_NAMES.join(', ')})`);
        console.error(
            '       (--assets-dir derives --gameconfig=<dir>/text_assets/GameConfig, --i2=<dir>/monobehaviour/I2Languages_en.json, --global-config=<dir>/text_assets/GlobalGameConfig, --visuals-file=<dir>/monobehaviour/visuals.csv - each individually overridable)'
        );
        console.error(
            '       (--planner-dir writes each result straight to its mapped destination inside that tacticusplanner checkout instead of a flat --output-dir dump; the two are mutually exclusive - --planner-dir wins if both are given)'
        );
        console.error(
            '       (--planner-dir also copies referenced portrait/round-portrait/ability/upgrade-material/equipment sprite PNGs into that checkout\'s src/assets/images/snowprint_assets/<subfolder>/ - this does not happen with --output-dir)'
        );
        console.error(
            '       (--tacops-dir writes avatars, avatar frames + index.json, item icons, item rarity frames (src/assets/<category>/) and the PVP board backgrounds + spawn-points.json (board-assets/) into that tacops checkout; the default jobs are avatars,items,boards - character_power is opt-in because it overwrites tracked JSON)');
        console.error(
            '       (asset copying only fills in files that don\'t exist yet by default; pass --refresh-assets to also overwrite existing files whose content has changed in the source dump)'
        );
        process.exit(1);
    }

    try {
        const paths = resolveAllPaths(flags);
        const tacopsDir = flags['tacops-dir'];
        if (tacopsDir && flags['planner-dir']) throw new Error('--tacops-dir and --planner-dir are mutually exclusive');
        if (tacopsDir && positional !== 'all') throw new Error('--tacops-dir only applies to "all" (it runs the tacops jobs)');

        // tacops mode never touches GlobalConfig, so it skips the live fetch "all" otherwise does.
        if ((positional === 'all' && !tacopsDir) || JOBS_NEEDING_GLOBAL_CONFIG.has(positional)) {
            await ensureGlobalConfigPath(paths, flags);
        }

        if (positional === 'all' && tacopsDir) {
            const jobs = flags['tacops-jobs'] ? flags['tacops-jobs'].split(',') : TACOPS_DEFAULT_JOBS;
            await runTacops(
                paths,
                tacopsDir,
                flags['boards-assets-dir'],
                jobs,
                flags['refresh-assets'] === 'true',
                flags['history-gameconfig-dir'] ?? process.cwd(),
                flags.verbose === 'true',
                flags['plain-boards'] === 'true',
                flags['board-spawn-set'] ? parseInt(flags['board-spawn-set'], 10) : undefined
            );
        } else if (positional === 'all') {
            const outputDir = flags['output-dir'] ?? '/tmp/mined';
            const plannerDir = flags['planner-dir'];
            const refreshAssets = flags['refresh-assets'] === 'true';
            const listMissingResources = 'list-missing-resources' in flags;
            await runAll(paths, outputDir, plannerDir, refreshAssets, listMissingResources);
        } else {
            await runOne(positional, flags, paths);
        }
    } catch (error: any) {
        console.error(`Error: ${error.message}`);
        process.exit(1);
    }
}

main();
