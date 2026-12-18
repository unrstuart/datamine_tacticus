// The animation: `createPlayer(scene, images)` turns scene.json into a timeline; `player.draw(ctx, t)` paints the frame at t
// seconds. Plain canvas 2D with no dependencies, so the browser preview (view.html) and the video export (render.mjs) are the
// same picture.
(function (root) {
    const W = 1920, H = 1080;
    const LEFT = 440, LOG_X = 1430;
    const MAP = { x: LEFT + 10, y: 10, w: LOG_X - LEFT - 20, h: H - 20 };
    const FONT = '"Chakra Petch", "Helvetica Neue", Arial, sans-serif';
    const TITLE_FADE = 0.25, TITLE_TIME = TITLE_FADE + 0.5 + TITLE_FADE, END_PAUSE = 1, POP_LIFE = 1.3, NUDGE = 0.42, HIT_GAP = 0.15, MOVE_SPEED = 1.3;
    // AFTER_HIT: how long after an attack's last hit the next action starts. The *_SHOW times are how long an effect stays on
    // screen; they run on into the next action instead of holding it up.
    const AFTER_HIT = 0.22, DIE_SHOW = 0.5, SUMMON_SHOW = 0.4, BANNER_SHOW = 0.7;
    const WHITE = '#f4f4f5', GREY = '#9a9aa3', GOLD = '#ffc107', RED = '#ff5252', BLUE = '#4ea3ff', GREEN = '#69d97a';

    const clamp = (x) => Math.max(0, Math.min(1, x));
    // Deterministic "random" spot for popup number n, so a frame always renders the same.
    const rand = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

    function duration(step) {
        switch (step.type) {
            case 'turn': return 0.35;
            case 'move': return (0.25 + 0.26 * (step.path.length - 1)) / MOVE_SPEED;
            case 'ability': return 0.7;
            case 'attack': return Math.max(NUDGE, NUDGE * 0.5 + HIT_GAP * (step.hits.length - 1) + AFTER_HIT);
            case 'heal': return 0.18;
            case 'die': return 0.15;
            case 'summon': return 0.18;
            case 'log': return 0.2;
            default: return 0;
        }
    }

    function createPlayer(scene, images) {
        let at = TITLE_TIME;
        const timed = scene.steps.map((step, i) => {
            const item = { step, i, start: at, end: at + duration(step) };
            at = item.end;
            return item;
        });
        const endStart = at;   // the luck summary joins the log as the battle ends
        const total = at + END_PAUSE;

        const scale = Math.min(MAP.w / scene.board.width, MAP.h / scene.board.height);
        const ox = MAP.x + (MAP.w - scene.board.width * scale) / 2;
        const oy = MAP.y + (MAP.h - scene.board.height * scale) / 2;
        const size = scene.board.hexWidth * scale * 0.66;   // portrait diameter
        const pos = (tile) => {
            const p = tile && scene.board.tiles[`${tile[0]},${tile[1]}`];
            return p ? { x: ox + p[0] * scale, y: oy + p[1] * scale } : { x: -999, y: -999 };
        };

        // Unit states at time t, replayed from the start.
        function statesAt(t) {
            const units = {};
            const add = (eid, u) => { units[eid] = { ...u, ...pos(u.tile), alpha: 1, shield: 0, glow: 0, dx: 0, dy: 0, hpShown: u.hp }; };
            Object.entries(scene.units).forEach(([eid, u]) => add(eid, u));
            const pops = [];
            let popId = 0, banner = null, ability = null;
            for (const { step, start, end } of timed) {
                if (start > t) break;
                const local = t - start, k = clamp(local / Math.max(0.001, end - start));
                const u = step.eid != null ? units[step.eid] : null;
                const target = step.target != null ? units[step.target] : null;
                if (step.type === 'turn') {
                    if (local < BANNER_SHOW) banner = { text: step.label, k: local / BANNER_SHOW };
                } else if (step.type === 'summon') {
                    add(step.eid, step.unit);
                    units[step.eid].alpha = clamp(local / SUMMON_SHOW);
                } else if (step.type === 'move' && u) {
                    const n = step.path.length - 1;
                    const s = k * n, i = Math.min(n - 1, Math.floor(s));
                    const a = pos(step.path[i]), b = pos(step.path[i + 1]), f = clamp(s - i);
                    u.x = a.x + (b.x - a.x) * f;
                    u.y = a.y + (b.y - a.y) * f;
                } else if (step.type === 'ability' && u) {
                    if (t < end) { u.glow = 1; u.spin = local * 5; ability = { ...step, unit: u, k }; }
                } else if (step.type === 'attack') {
                    const first = units[step.hits[0].target];
                    if (u && first && u !== first && local < NUDGE) {
                        const amount = Math.sin(Math.PI * clamp(local / NUDGE)) * 0.55;
                        const vx = first.x - u.x, vy = first.y - u.y, len = Math.hypot(vx, vy) || 1;
                        const reach = Math.min(len * amount, size * 0.8);
                        u.dx = (vx / len) * reach;
                        u.dy = (vy / len) * reach;
                    }
                    step.hits.forEach((hit, h) => {
                        const when = NUDGE * 0.5 + HIT_GAP * h;
                        const id = popId++;
                        const tu = units[hit.target];
                        if (local < when || !tu) return;
                        tu.hpShown = hit.hp;
                        tu.members = hit.members;
                        const age = (local - when) / POP_LIFE;
                        if (age >= 1) return;
                        const px = tu.x + (rand(id * 3 + step.hits.length) - 0.5) * size * 0.8;
                        const py = tu.y - rand(id * 3 + 1) * size * 0.45;
                        if (hit.amount > 0) pops.push({ x: px, y: py, age, text: hit.amount.toLocaleString('en-US'), color: WHITE, px: 30 });
                        const words = [[hit.crit, 'CRIT!', RED], [hit.overkill, 'OVERKILL', RED], [hit.block, 'BLOCK', BLUE], [hit.evade, 'EVADE', GREY]]
                            .filter((w) => w[0]);
                        words.forEach((w, j) => pops.push({ x: px, y: py - 28 - 24 * j, age, text: w[1], color: w[2], px: 24 }));
                    });
                } else if (step.type === 'heal' && target) {
                    target.hpShown = step.hp;
                    if (local < POP_LIFE) pops.push({ x: target.x, y: target.y - size * 0.2, age: local / POP_LIFE, text: `+${step.amount.toLocaleString('en-US')}`, color: GREEN, px: 30 });
                } else if (step.type === 'hp' && target) {
                    target.hpShown = step.hp;
                } else if (step.type === 'maxhp' && target) {
                    target.maxHp = step.maxHp;
                } else if (step.type === 'shield' && target) {
                    target.shield = step.value;
                } else if (step.type === 'die' && u) {
                    u.alpha = 1 - clamp(local / DIE_SHOW);
                }
            }
            return { units, pops, banner, ability };
        }

        function image(ctx, path, x, y, w, h) {
            const img = path && images[path];
            if (img) ctx.drawImage(img, x, y, w, h);
        }

        // An image fitted inside a box, keeping its shape.
        function contain(ctx, path, cx, cy, box) {
            const img = path && images[path];
            if (!img) return;
            const k = box / Math.max(img.width, img.height);
            ctx.drawImage(img, cx - (img.width * k) / 2, cy - (img.height * k) / 2, img.width * k, img.height * k);
        }

        function text(ctx, str, x, y, px, color, align = 'left', weight = 700, outline = false) {
            ctx.font = `${weight} ${px}px ${FONT}`;
            ctx.textAlign = align;
            ctx.textBaseline = 'middle';
            if (outline) {
                ctx.lineJoin = 'round';
                ctx.lineWidth = Math.max(3, px / 6);
                ctx.strokeStyle = 'rgba(0,0,0,.9)';
                ctx.strokeText(str, x, y);
            }
            ctx.fillStyle = color;
            ctx.fillText(str, x, y);
        }

        function circle(ctx, x, y, r) {
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
        }

        function drawUnit(ctx, u) {
            if (u.alpha <= 0) return;
            const x = u.x + u.dx, y = u.y + u.dy, r = size / 2;
            ctx.save();
            ctx.globalAlpha = u.alpha;
            circle(ctx, x, y, r);
            ctx.fillStyle = '#18181b';
            ctx.fill();
            ctx.save();
            ctx.clip();
            if (u.portrait && images[u.portrait]) image(ctx, u.portrait, x - r, y - r, size, size);
            else text(ctx, u.name, x, y, 13, WHITE, 'center');
            ctx.restore();
            circle(ctx, x, y, r);
            ctx.lineWidth = 3;
            ctx.strokeStyle = u.side === 3 ? '#35b8ff' : '#ff5a43';
            ctx.stroke();
            if (u.glow) {
                ctx.shadowColor = GOLD;
                ctx.shadowBlur = 18;
                circle(ctx, x, y, r + 3);
                ctx.lineWidth = 5;
                ctx.strokeStyle = GOLD;
                ctx.stroke();
                for (let i = 0; i < 3; i++) {   // the swirl: three arcs going round
                    ctx.beginPath();
                    ctx.arc(x, y, r + 11, u.spin + (i * Math.PI * 2) / 3, u.spin + (i * Math.PI * 2) / 3 + 1.1);
                    ctx.lineWidth = 4;
                    ctx.stroke();
                }
                ctx.shadowBlur = 0;
            }
            // Health bar (with the shield over it) and, for swarms, the member count.
            const bw = size * 0.86, bx = x - bw / 2, by = y + r - 3;
            ctx.fillStyle = 'rgba(0,0,0,.85)';
            ctx.fillRect(bx - 1, by - 1, bw + 2, 9);
            ctx.fillStyle = u.side === 3 ? '#4cd964' : '#ff5a43';
            ctx.fillRect(bx, by, bw * clamp(u.hpShown / u.maxHp), 7);
            if (u.shield > 0) {
                ctx.fillStyle = '#8fd3ff';
                ctx.fillRect(bx, by, bw * clamp(u.shield / u.maxHp), 3);
            }
            if (u.members > 1) text(ctx, `×${u.members}`, x + r - 4, y - r + 10, 18, WHITE, 'center', 700, true);
            ctx.restore();
        }

        function drawTeam(ctx) {
            ctx.fillStyle = '#111114';
            ctx.fillRect(0, 0, LEFT, H);
            text(ctx, scene.title, LEFT / 2, 30, 22, GREY, 'center', 600);
            text(ctx, scene.tier.label.toUpperCase(), LEFT / 2, 76, 52, scene.tier.color, 'center');
            const rowH = Math.min(190, (H - 120) / Math.max(1, scene.team.length));
            scene.team.forEach((u, i) => {
                const top = 118 + i * rowH, cx = 80, cy = top + 88, r = 50;
                ctx.save();
                ctx.shadowColor = u.halo || 'transparent';
                ctx.shadowBlur = 20;
                circle(ctx, cx, cy, r);
                ctx.fillStyle = u.halo || '#18181b';
                ctx.fill();
                ctx.restore();
                ctx.save();
                circle(ctx, cx, cy, r - 3);
                ctx.clip();
                image(ctx, u.portrait, cx - r + 3, cy - r + 3, 2 * r - 6, 2 * r - 6);
                ctx.restore();
                u.stars.forEach((star, s) => contain(ctx, star, cx + (s - (u.stars.length - 1) / 2) * 24, top + 26, u.stars.length === 1 ? 34 : 24));
                contain(ctx, u.rank, cx - r + 8, cy + r - 10, 48);
                text(ctx, u.name, 150, top + 30, 24, WHITE);
                u.abilities.forEach((a, k) => {
                    const ax = 175 + k * 62;
                    contain(ctx, a.img, ax, top + 74, 50);
                    text(ctx, String(a.level), ax, top + 112, 20, WHITE, 'center');
                });
                text(ctx, `Crit ${u.crit[0]}%  +${u.crit[1].toLocaleString('en-US')}`, 292, top + 62, 17, '#ff8a80', 'left', 600);
                text(ctx, `Block ${u.block[0]}%  −${u.block[1].toLocaleString('en-US')}`, 292, top + 88, 17, '#8cc4ff', 'left', 600);
                u.items.forEach((item, k) => {
                    const ix = 172 + k * 56;
                    contain(ctx, item.img, ix, top + 150, 44);
                    if (item.level) text(ctx, String(item.level), ix + 16, top + 164, 15, WHITE, 'center', 700, true);
                });
            });
        }

        // The log's lines, wrapped to the panel, each with the time it appears.
        let wrapped = null;
        function wrapLog(ctx) {
            const out = [];
            const width = W - LOG_X - 30;
            ctx.font = `600 19px ${FONT}`;
            const push = (when, line) => {
                let row = [], used = 0;
                line.forEach(([str, color]) => {
                    str.split(/(?<= )/).forEach((word) => {
                        const w = ctx.measureText(word).width;
                        if (used + w > width && row.length) {
                            out.push({ when, row });
                            row = [['    ', color]];
                            used = ctx.measureText('    ').width;
                        }
                        row.push([word, color]);
                        used += w;
                    });
                });
                out.push({ when, row });
            };
            timed.forEach(({ step, start }) => {
                step.log.forEach((line, i) => {
                    // an attack's first line is its header; each following line arrives with its hit
                    const when = step.type === 'attack' && i > 0 ? start + NUDGE * 0.5 + HIT_GAP * (i - 1) : start;
                    push(when, line);
                });
            });
            scene.summary.forEach((line) => push(endStart, line));
            return out;
        }

        function drawLog(ctx, t) {
            wrapped = wrapped || wrapLog(ctx);
            ctx.fillStyle = '#111114';
            ctx.fillRect(LOG_X, 0, W - LOG_X, H);
            const lineH = 27, rows = Math.floor((H - 30 - 56) / lineH);   // the bottom 56px is the referral footer
            const visible = wrapped.filter((l) => l.when <= t).slice(-rows);
            visible.forEach((l, i) => {
                let x = LOG_X + 16;
                ctx.font = `600 19px ${FONT}`;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.globalAlpha = clamp((t - l.when) / 0.2);
                l.row.forEach(([str, color]) => {
                    ctx.fillStyle = color;
                    ctx.fillText(str, x, 28 + i * lineH);
                    x += ctx.measureText(str).width;
                });
                ctx.globalAlpha = 1;
            });
        }

        function drawReferral(ctx) {
            ctx.fillStyle = '#18181b';
            ctx.fillRect(LOG_X, H - 56, W - LOG_X, 56);
            text(ctx, 'Referral code', W - 220, H - 28, 20, GREY, 'right', 600);
            text(ctx, 'DUG-38-VAT', W - 20, H - 28, 30, GOLD, 'right');
        }

        function titleCard(ctx, t) {
            // Fades in from black, holds, then fades out to reveal the battle.
            const out = clamp((TITLE_TIME - t) / TITLE_FADE);
            ctx.save();
            ctx.globalAlpha = out;
            ctx.fillStyle = '#09090b';
            ctx.fillRect(0, 0, W, H);
            ctx.globalAlpha = out * clamp(t / TITLE_FADE);
            text(ctx, scene.title, W / 2, 230, 48, GREY, 'center', 600);
            text(ctx, scene.tier.label.toUpperCase(), W / 2, 370, 150, scene.tier.color, 'center');
            const gap = 230, x0 = W / 2 - (gap * (scene.team.length - 1)) / 2;
            scene.team.forEach((u, i) => {
                const x = x0 + i * gap, y = 650, r = 85;
                ctx.save();
                ctx.shadowColor = u.halo || 'transparent';
                ctx.shadowBlur = 30;
                circle(ctx, x, y, r);
                ctx.fillStyle = u.halo || '#18181b';
                ctx.fill();
                ctx.restore();
                ctx.save();
                circle(ctx, x, y, r - 4);
                ctx.clip();
                image(ctx, u.portrait, x - r + 4, y - r + 4, 2 * r - 8, 2 * r - 8);
                ctx.restore();
                u.stars.forEach((star, s) => contain(ctx, star, x + (s - (u.stars.length - 1) / 2) * 34, y - r - 28, u.stars.length === 1 ? 54 : 36));
                contain(ctx, u.rank, x - r + 12, y + r - 14, 76);
                u.abilities.forEach((a, k) => {
                    contain(ctx, a.img, x - 45 + k * 90, y + 150, 76);
                    text(ctx, String(a.level), x - 45 + k * 90, y + 212, 30, WHITE, 'center');
                });
                text(ctx, u.name, x, y + 260, 28, WHITE, 'center');
            });
            ctx.restore();
        }

        function draw(ctx, t) {
            ctx.fillStyle = '#09090b';
            ctx.fillRect(0, 0, W, H);
            image(ctx, scene.board.image, ox, oy, scene.board.width * scale, scene.board.height * scale);
            const state = statesAt(t);
            const units = Object.values(state.units);
            units.sort((a, b) => (a.glow - b.glow) || (Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy)) || (a.y - b.y));
            units.forEach((u) => drawUnit(ctx, u));
            if (state.ability) {
                const { unit, name, icon } = state.ability;
                const y = unit.y - size * 0.95;
                ctx.font = `700 24px ${FONT}`;
                const w = ctx.measureText(name).width + 62;
                const x = Math.max(MAP.x + 4, Math.min(LOG_X - w - 14, unit.x - w / 2));
                ctx.fillStyle = 'rgba(9,9,11,.92)';
                ctx.fillRect(x, y - 22, w, 44);
                ctx.strokeStyle = GOLD;
                ctx.lineWidth = 2;
                ctx.strokeRect(x, y - 22, w, 44);
                contain(ctx, icon, x + 24, y, 40);
                text(ctx, name, x + 50, y + 1, 24, GOLD);
            }
            state.pops.forEach((p) => {
                ctx.globalAlpha = 1 - Math.max(0, p.age - 0.45) / 0.55;
                text(ctx, p.text, p.x, p.y - p.age * 34, p.px, p.color, 'center', 700, true);
                ctx.globalAlpha = 1;
            });
            if (state.banner) {
                ctx.globalAlpha = Math.min(1, Math.sin(Math.PI * state.banner.k) * 2);
                ctx.fillStyle = 'rgba(9,9,11,.85)';
                ctx.fillRect(MAP.x, H / 2 - 50, MAP.w, 100);
                text(ctx, state.banner.text.toUpperCase(), MAP.x + MAP.w / 2, H / 2, 54, GOLD, 'center');
                ctx.globalAlpha = 1;
            }
            drawTeam(ctx);
            drawLog(ctx, t);
            drawReferral(ctx);
            if (t < TITLE_TIME) titleCard(ctx, t);
        }

        return { draw, total, stills: { title: TITLE_TIME / 2, end: total - 0.1 }, timed };
    }

    // Every image a scene needs.
    function imagePaths(scene) {
        const paths = new Set([scene.board.image]);
        Object.values(scene.units).forEach((u) => paths.add(u.portrait));
        scene.steps.forEach((s) => { paths.add(s.icon); if (s.unit) paths.add(s.unit.portrait); });
        scene.team.forEach((u) => {
            paths.add(u.portrait).add(u.rank);
            u.stars.forEach((p) => paths.add(p));
            u.abilities.forEach((a) => paths.add(a.img));
            u.items.forEach((i) => paths.add(i.img));
        });
        return [...paths].filter(Boolean);
    }

    // A global rather than an export, so the same file works as a browser <script> and as a Node import.
    root.ReplayDraw = { createPlayer, imagePaths, W, H };
})(globalThis);
