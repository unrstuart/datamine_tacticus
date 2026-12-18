// Writes a battle map image (board texture cropped to the playable hexes, with the hex grid) and prints, as JSON, the pixel
// centre of every logical tile in it. Usage: npx tsx board.ts <extracted_assets_dir> <board id> <spawn set> <out.png>
import * as fs from 'fs';
import * as path from 'path';
import { createCanvas, loadImage } from 'canvas';
import { addHexesToMap, computeCropRect, deriveMetrics, drawableTiles, drawnBounds, tileCenter, visualDims } from '../hex_map_core';

const IMG = 2048;
const SCALE = 0.6;

async function main() {
    const [assetsDir, board, spawnArg, out] = process.argv.slice(2);
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(assetsDir, 'monobehaviour', name), 'utf-8'));
    const level = read(`${board}.json`);
    const config = read(`${board}_Config_Visual.json`);
    const spawnSet = level.SpawnPointSets[Number(spawnArg)] ? Number(spawnArg) : 0;

    const canvas = createCanvas(IMG, IMG);
    // An older dump may lack the board's texture; borrow it from the newest sibling dump that has it.
    const parent = path.dirname(path.resolve(assetsDir));
    const texture = [assetsDir, ...fs.readdirSync(parent).filter((d) => d.startsWith('extracted_assets')).sort().reverse().map((d) => path.join(parent, d))]
        .map((d) => path.join(d, 'texture2d', `${board}_Visual.png`)).find((p) => fs.existsSync(p))!;
    const image = await loadImage(texture);
    addHexesToMap(canvas as any, level, config, image as any, { spawnPointsSetIndex: spawnSet, downsampleFactor: SCALE });
    fs.writeFileSync(out, canvas.toBuffer('image/png'));

    const metrics = deriveMetrics(level.Width, level.Height, visualDims(config));
    const tiles = drawableTiles(level, config);
    const crop = computeCropRect(drawnBounds(metrics, tiles), IMG, IMG, true, SCALE)!;
    const sx = crop.outW / crop.cropW;
    const sy = crop.outH / crop.cropH;
    const centres: Record<string, [number, number]> = {};
    for (const t of tiles) {
        const { x, y } = tileCenter(metrics, t.vCol, t.vRow, t.elevation);
        centres[`${t.column},${t.row}`] = [(x - crop.cropLeft) * sx, (y - crop.cropTop) * sy];
    }
    console.log(JSON.stringify({ width: canvas.width, height: canvas.height, hexWidth: metrics.hexWidth * sx, expected: [crop.outW, crop.outH], tiles: centres }));
}

main();
