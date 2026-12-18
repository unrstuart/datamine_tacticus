// scene.json -> mp4 (frames piped to ffmpeg), or PNG stills.
//   node render.mjs <scene.json> <out.mp4> [--speed 1] [--fps 30]
//   node render.mjs <scene.json> <out-prefix> --stills 1,20,45
import { spawn } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createCanvas, loadImage } = require('canvas');
await import('./draw.js');
const { createPlayer, imagePaths, W, H } = globalThis.ReplayDraw;

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i < 0 ? fallback : args.splice(i, 2)[1];
};
const speed = Number(option('speed', 1));
const fps = Number(option('fps', 30));
const stills = option('stills', null);
const [scenePath, out] = args;

const scene = JSON.parse(fs.readFileSync(scenePath, 'utf-8'));
const images = {};
for (const p of imagePaths(scene)) images[p] = await loadImage(p);
const player = createPlayer(scene, images);
const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');

if (stills) {
    for (const t of stills.split(',').map(Number)) {
        player.draw(ctx, t);
        fs.writeFileSync(`${out}-${t}.png`, canvas.toBuffer('image/png'));
    }
    console.log(`length ${player.total.toFixed(1)}s`);
} else {
    const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${W}x${H}`,
        '-r', String(fps), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', out],
        { stdio: ['pipe', 'inherit', 'inherit'] });
    const frames = Math.ceil((player.total / speed) * fps);
    for (let f = 0; f < frames; f++) {
        player.draw(ctx, (f / fps) * speed);
        if (!ffmpeg.stdin.write(canvas.toBuffer('raw'))) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    }
    ffmpeg.stdin.end();
    await new Promise((resolve, reject) => ffmpeg.on('close', (code) => (code ? reject(new Error(`ffmpeg ${code}`)) : resolve())));
    console.log(`${out}: ${(frames / fps).toFixed(1)}s`);
}
