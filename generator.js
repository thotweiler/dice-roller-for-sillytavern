// Cast Generator core. Turns a cast file into a dice block.
// Nothing in here touches SillyTavern, so the same file runs in Node for testing.

export const FORMAT = 'cast-generator/1';

// {key} is a roll. {{anything}} is left alone so SillyTavern macros pass through.
const PLACEHOLDER = /(?<!\{)\{([A-Za-z][\w-]*)\}(?!\})/g;
const RESERVED = new Set(['i', 'ordinal']);
const MAX_DEPTH = 8;

export function cryptoRandom() {
    const a = new Uint32Array(2);
    globalThis.crypto.getRandomValues(a);
    return (a[0] * 2 ** 21 + (a[1] >>> 11)) / 2 ** 53;
}

/** Repeatable generator for tests and previews: sfc32 seeded from a string or number. */
export function seededRandom(seed) {
    let h = 1779033703 ^ String(seed).length;
    for (const ch of String(seed)) {
        h = Math.imul(h ^ ch.charCodeAt(0), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    const next = () => {
        h = Math.imul(h ^ (h >>> 16), 2246822507);
        h = Math.imul(h ^ (h >>> 13), 3266489909);
        return (h ^= h >>> 16) >>> 0;
    };
    let a = next(), b = next(), c = next(), d = next();
    return () => {
        a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
        let t = (a + b) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (c << 21) | (c >>> 11);
        d = (d + 1) | 0;
        t = (t + d) | 0;
        c = (c + t) | 0;
        return (t >>> 0) / 4294967296;
    };
}

export function ordinal(n) {
    const s = n % 100;
    if (s >= 11 && s <= 13) return `${n}th`;
    return n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
}

function joinList(parts, join) {
    if (join === 'and' || join === 'or') {
        if (parts.length <= 1) return parts.join('');
        return `${parts.slice(0, -1).join(', ')} ${join} ${parts[parts.length - 1]}`;
    }
    return parts.join(join ?? ', ');
}

function fail(path, msg) {
    throw new Error(`${path}: ${msg}`);
}

/** Weighted table with a cumulative array so big lists pick in log time. */
class Table {
    constructor(entries, path) {
        if (!entries.length) fail(path, 'has no items');
        this.values = [];
        this.cum = [];
        let total = 0;
        for (const [value, weight] of entries) {
            if (!(typeof weight === 'number' && weight > 0 && Number.isFinite(weight))) {
                fail(path, `weight for "${value}" must be a positive number`);
            }
            total += weight;
            this.values.push(value);
            this.cum.push(total);
        }
        this.total = total;
    }

    index(rng) {
        const r = rng() * this.total;
        let lo = 0, hi = this.cum.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this.cum[mid] > r) hi = mid; else lo = mid + 1;
        }
        return lo;
    }

    /** Pick a value whose index is not in `used`. Starts over when every value has been used. */
    pickUnused(rng, used) {
        if (used.size >= this.values.length) used.clear();
        for (let tries = 0; tries < 32; tries++) {
            const i = this.index(rng);
            if (!used.has(i)) {
                used.add(i);
                return this.values[i];
            }
        }
        let rest = 0;
        for (let i = 0; i < this.values.length; i++) if (!used.has(i)) rest += this.weight(i);
        let r = rng() * rest, pick = -1;
        for (let i = 0; i < this.values.length; i++) {
            if (used.has(i)) continue;
            pick = i;
            r -= this.weight(i);
            if (r < 0) break;
        }
        used.add(pick);
        return this.values[pick];
    }

    weight(i) {
        return this.cum[i] - (i ? this.cum[i - 1] : 0);
    }
}

function entriesOf(items, path) {
    if (Array.isArray(items)) {
        const seen = new Set();
        return items.map(v => {
            if (typeof v !== 'string' && typeof v !== 'number') fail(path, 'items must be text or numbers');
            const s = String(v);
            if (seen.has(s)) fail(path, `"${s}" is listed twice; use weights instead of repeats`);
            seen.add(s);
            return [s, 1];
        });
    }
    if (items && typeof items === 'object') return Object.entries(items);
    fail(path, 'items must be a list or an object of weights');
}

function templateKeys(tpl) {
    return [...String(tpl).matchAll(PLACEHOLDER)].map(m => m[1]);
}

/** A number, or [[weight, value], ...] read as a smooth line between those weights (on a log scale). */
function curve(spec, path, name) {
    if (typeof spec === 'number' && spec > 0) return () => spec;
    if (!Array.isArray(spec) || !spec.length || !spec.every(p => Array.isArray(p) && p[0] > 0 && p[1] > 0)) {
        fail(path, `${name} must be a positive number or a list of [weight, value] pairs`);
    }
    const pts = spec.map(([w, v]) => [Math.log(w), v]).sort((a, b) => a[0] - b[0]);
    return w => {
        const x = Math.log(w);
        if (x <= pts[0][0]) return pts[0][1];
        for (let i = 1; i < pts.length; i++) {
            if (x <= pts[i][0]) {
                const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
                return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
            }
        }
        return pts[pts.length - 1][1];
    };
}

/** 7.25 -> "7 ft 3 in", 1.5 -> "18 in", 12 -> "12 ft" */
function feetText(ft) {
    const inches = Math.round(ft * 12);
    if (inches < 24) return `${inches} in`;
    const f = Math.floor(inches / 12), i = inches % 12;
    return i ? `${f} ft ${i} in` : `${f} ft`;
}

function commas(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function compileCast(cast) {
    if (!cast || typeof cast !== 'object') throw new Error('Cast file is not an object');
    if (cast.format !== FORMAT) throw new Error(`Cast file format must be "${FORMAT}"`);
    if (typeof cast.id !== 'string' || !/^[a-zA-Z][\w-]*$/.test(cast.id)) {
        throw new Error('Cast id must start with a letter and use only letters, digits, - and _');
    }
    if (!Array.isArray(cast.layout)) throw new Error('Cast layout must be a list');
    const defs = cast.generators || {};
    const gens = {};

    let shapeOnly = null;
    const refs = new Map(); // generator -> generators it references, for cycle checks
    const noteRefs = (from, tpl, locals = RESERVED) => {
        for (const k of templateKeys(tpl)) {
            if (locals.has(k)) continue;
            if (!(k in defs)) fail(from, `refers to {${k}}, which is not a generator`);
            if (shapeOnly?.has(k)) fail(from, `refers to {${k}}, which is only shape rules for other body rolls`);
            if (!refs.has(from)) refs.set(from, new Set());
            refs.get(from).add(k);
        }
    };

    // A body roll with no weight of its own is a shared set of shape rules that others copy with "like".
    shapeOnly = new Set(Object.entries(defs).filter(([, d]) => d?.type === 'body' && !d.like && !d.weight).map(([k]) => k));

    for (const [key, raw] of Object.entries(defs)) {
        const path = `generators.${key}`;
        let def = raw;
        if (raw?.like !== undefined) {
            const base = defs[raw.like];
            if (!base || base.type !== raw.type) fail(path, `like "${raw.like}" must name a generator of the same type`);
            if (base.like !== undefined) fail(path, `like "${raw.like}" must name a generator that doesn't use like itself`);
            def = { ...base, ...raw };
        }
        if (!/^[A-Za-z][\w-]*$/.test(key) || RESERVED.has(key)) fail(path, 'is not a usable generator name');
        if (def.unique && !['render', 'line'].includes(def.unique)) fail(path, 'unique must be "render" or "line"');
        switch (def.type) {
            case 'list': {
                const table = new Table(entriesOf(def.items, path), path);
                // template: true lets an item roll other generators, e.g. "{hellhoundBase} hellhound".
                if (def.template) table.values.forEach(v => noteRefs(key, v));
                gens[key] = ctx => {
                    const v = def.unique ? table.pickUnused(ctx.rng, ctx.used(def.unique, key)) : table.values[table.index(ctx.rng)];
                    return def.template ? ctx.fill(v) : v;
                };
                break;
            }
            case 'range': {
                const { from, to, step = 1 } = def;
                if (![from, to, step].every(Number.isInteger) || step <= 0 || to < from) fail(path, 'needs whole numbers from <= to and a positive step');
                const values = [];
                for (let v = from; v <= to; v += step) values.push([String(v), 1]);
                const table = new Table(values, path);
                gens[key] = ctx => (def.unique ? table.pickUnused(ctx.rng, ctx.used(def.unique, key)) : table.values[table.index(ctx.rng)]);
                break;
            }
            case 'choose': {
                const entries = entriesOf(def.items, path);
                const count = def.count ?? 1;
                if (!Number.isInteger(count) || count < 1 || count > entries.length) fail(path, 'count must fit the list');
                const index = new Map(entries.map(([v], i) => [v, i]));
                const blocks = entries.map(() => new Set());
                for (const group of def.exclusive || []) {
                    for (const a of group) {
                        if (!index.has(a)) fail(path, `exclusive group names "${a}", which is not an item`);
                        for (const b of group) if (a !== b) blocks[index.get(a)].add(index.get(b));
                    }
                }
                const suffix = def.suffix || {};
                for (const [item, tpl] of Object.entries(suffix)) {
                    if (!index.has(item)) fail(path, `suffix names "${item}", which is not an item`);
                    noteRefs(key, tpl);
                }
                const weights = entries.map(([v, w]) => {
                    if (!(typeof w === 'number' && w > 0)) fail(path, `weight for "${v}" must be a positive number`);
                    return w;
                });
                gens[key] = ctx => {
                    const taken = [];
                    const blocked = new Set();
                    for (let n = 0; n < count; n++) {
                        let total = 0;
                        for (let i = 0; i < entries.length; i++) if (!blocked.has(i)) total += weights[i];
                        if (total <= 0) break;
                        let r = ctx.rng() * total, pick = -1;
                        for (let i = 0; i < entries.length; i++) {
                            if (blocked.has(i)) continue;
                            pick = i;
                            r -= weights[i];
                            if (r < 0) break;
                        }
                        taken.push(pick);
                        blocked.add(pick);
                        for (const b of blocks[pick]) blocked.add(b);
                    }
                    const parts = taken.map(i => {
                        const v = entries[i][0];
                        return suffix[v] ? v + ctx.fill(suffix[v]) : v;
                    });
                    return joinList(parts, def.join);
                };
                break;
            }
            case 'species': {
                const entries = [];
                for (const [species, forms] of Object.entries(def.items || {})) {
                    for (const [form, weight] of Object.entries(forms)) entries.push([[form, species], weight]);
                }
                const table = new Table(entries, path);
                const expand = def.expand || {};
                const format = def.format || '{form} {species}';
                for (const [sp, tpl] of Object.entries(expand)) {
                    if (!(sp in def.items)) fail(path, `expand names "${sp}", which is not a species`);
                    noteRefs(key, tpl);
                }
                noteRefs(key, format, new Set(['form', 'species']));
                gens[key] = ctx => {
                    const [form, species] = table.values[table.index(ctx.rng)];
                    const name = expand[species] ? ctx.fill(expand[species]) : species;
                    return ctx.fill(format, { form, species: name });
                };
                break;
            }
            case 'body': {
                // Sizes worked out from a rolled weight:
                // box (height x width x length) = weight / density; width and length are set relative to height.
                if (shapeOnly.has(key)) {
                    gens[key] = () => {
                        throw new Error(`${key} is a set of shape rules; roll a body that uses "like": "${key}"`);
                    };
                    break;
                }
                if (typeof def.weight !== 'string' || !(def.weight in defs)) fail(path, 'weight must name a generator that rolls the weight');
                if (!(typeof def.density === 'number' && def.density > 0)) fail(path, 'density must be a positive number (lb per cubic foot of the box)');
                const width = curve(def.width, path, 'width');
                const length = curve(def.length, path, 'length');
                const vary = def.vary || {};
                const parts = def.parts || {};
                for (const [name, f] of Object.entries(parts)) {
                    if (!(typeof f === 'number' && f > 0)) fail(path, `part "${name}" must be a positive fraction of height`);
                }
                const locals = new Set(['weight', 'height', 'width', 'length', ...Object.keys(parts)]);
                const format = def.format || '{weight} lb, {height} tall, {width} wide, {length} long';
                noteRefs(key, format, locals);
                if (!refs.has(key)) refs.set(key, new Set());
                refs.get(key).add(def.weight);
                const jitter = (rng, v) => 1 + (v || 0) * (2 * rng() - 1);
                gens[key] = ctx => {
                    const w = Number(String(gens[def.weight](ctx)).replace(/,/g, ''));
                    if (!(w > 0)) throw new Error(`${key}: weight roll "${w}" is not a number`);
                    const rw = width(w) * jitter(ctx.rng, vary.width);
                    const rl = length(w) * jitter(ctx.rng, vary.length);
                    const h = Math.cbrt(w / def.density / (rw * rl));
                    const out = { weight: commas(w), height: feetText(h), width: feetText(h * rw), length: feetText(h * rl) };
                    for (const [name, f] of Object.entries(parts)) out[name] = feetText(h * f);
                    return ctx.fill(format, out);
                };
                break;
            }
            default:
                fail(path, `unknown type "${def.type}"`);
        }
    }

    // A generator that ends up rolling itself would never finish.
    const visiting = new Set(), done = new Set();
    const visit = k => {
        if (done.has(k)) return;
        if (visiting.has(k)) fail(`generators.${k}`, 'refers back to itself');
        visiting.add(k);
        for (const r of refs.get(k) || []) visit(r);
        visiting.delete(k);
        done.add(k);
    };
    Object.keys(defs).forEach(visit);

    cast.layout.forEach((item, n) => {
        const path = `layout[${n}]`;
        if (typeof item === 'string') return noteRefs(path, item);
        if (!item || typeof item !== 'object' || typeof item.item !== 'string') fail(path, 'must be text or a repeat block');
        if (!Number.isInteger(item.repeat) || item.repeat < 1) fail(path, 'repeat must be a whole number');
        noteRefs(path, item.item);
        noteRefs(path, item.prefix || '');
        noteRefs(path, item.suffix || '');
    });

    function render(rng = cryptoRandom) {
        const renderUsed = new Map();
        let lineUsed = new Map();
        const bucket = (map, key) => {
            if (!map.has(key)) map.set(key, new Set());
            return map.get(key);
        };
        let depth = 0;
        const ctx = {
            rng,
            used: (scope, key) => bucket(scope === 'render' ? renderUsed : lineUsed, key),
            fill(tpl, locals = {}) {
                if (++depth > MAX_DEPTH) throw new Error('Templates nest too deeply');
                try {
                    return String(tpl).replace(PLACEHOLDER, (whole, k) => {
                        if (k in locals) return String(locals[k]);
                        if (gens[k]) return gens[k](ctx);
                        return whole;
                    });
                } finally {
                    depth--;
                }
            },
        };
        const out = [];
        for (const item of cast.layout) {
            lineUsed = new Map();
            if (typeof item === 'string') {
                out.push(ctx.fill(item));
                continue;
            }
            const parts = [];
            for (let i = 1; i <= item.repeat; i++) parts.push(ctx.fill(item.item, { i, ordinal: ordinal(i) }));
            out.push(ctx.fill(item.prefix || '') + parts.join(item.join ?? '\n') + ctx.fill(item.suffix || ''));
        }
        return out.join('\n');
    }

    return {
        id: cast.id,
        name: cast.name || cast.id,
        description: cast.description || '',
        macro: `castdice-${cast.id}`,
        render,
    };
}
