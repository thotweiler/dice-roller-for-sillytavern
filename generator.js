import { augmentStandingRow } from './geometry.js';
// Cast Generator core. Turns a cast file into a dice block.
// Nothing in here touches SillyTavern, so the same file runs in Node for testing.

export const FORMAT = 'cast-generator/1';

// {key} is a roll. {{anything}} is left alone so SillyTavern macros pass through.
const PLACEHOLDER = /(?<!\{)\{([A-Za-z][\w-]*)\}(?!\})/g;
const RESERVED = new Set(['i', 'ordinal', 'player']);
const MAX_DEPTH = 8;

// Recoverable request errors must not erase unrelated rows.
class RequestMismatchError extends Error {}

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

    /** Weighted pick among values that pass a test; undefined when none do. */
    pickWhere(rng, test) {
        let total = 0;
        const ok = [];
        for (let i = 0; i < this.values.length; i++) {
            if (test(this.values[i])) {
                ok.push(i);
                total += this.weight(i);
            }
        }
        if (!ok.length) return undefined;
        let r = rng() * total;
        for (const i of ok) {
            r -= this.weight(i);
            if (r < 0) return this.values[i];
        }
        return this.values[ok[ok.length - 1]];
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

// How a body compares to the player, by a measure as a fraction of the player's height
// (or, for what comes out of a body, of the player's volume). Each rung applies below its number;
// the last covers everything bigger. Phrases are written for one part ("takes"); a part marked
// plural gets the plural verb ("take").
const LADDERS = {
    // where the player comes up to: his height divided by theirs
    reachAnthro: [[0.3, 'comes up to his knee'], [0.45, 'comes up to his thigh'], [0.55, 'comes up to his crotch'], [0.64, 'comes up to his gut'],
        [0.74, 'comes up to his chest'], [0.83, 'comes up to his shoulder'], [0.92, 'comes up to his chin'], [1.05, 'comes up to his eyes'], [Infinity, 'stands over his head']],
    reachFeral: [[0.25, 'comes up to his wrist'], [0.5, 'comes up to his elbow'], [0.75, 'comes up to his chest'], [1, 'comes up to his shoulder'],
        [1.3, 'looks over his back'], [Infinity, 'stands well over his back']],
    // a crack, an armpit or leg pit, a fupa: how far in he goes, head first
    into: [[0.08, 'takes his face'], [0.16, 'takes his head'], [0.3, 'takes his head and shoulders'], [1, 'takes his upper body'], [Infinity, 'takes all of him']],
    // a mouth: how wide it opens
    mouth: [[0.12, 'takes his mouth and nose'], [0.2, 'takes his face'], [0.3, 'takes his head'], [0.5, 'takes his head and shoulders'], [0.9, 'takes his upper body'], [Infinity, 'takes all of him']],
    // an asshole: how wide it is
    hole: [[0.06, 'takes only his tongue'], [0.12, 'covers his mouth and nose'], [0.16, 'covers his face'], [Infinity, 'swallows his head']],
    // a hand, a footpaw, balls: how much of him it covers
    cover: [[0.2, 'covers his face'], [0.75, 'covers his head'], [Infinity, 'covers all of him']],
    // a cock: its length and its thickness
    length: [[0.13, 'as long as his hand'], [0.22, 'as long as his forearm'], [0.42, 'as long as his arm'], [0.6, 'as long as his leg'], [1.05, 'nearly as long as he is tall'], [Infinity, 'longer than he is tall']],
    thickness: [[0.04, 'as thick as his wrist'], [0.06, 'as thick as his forearm'], [0.085, 'as thick as his calf'], [0.13, 'as thick as his thigh'], [0.22, 'as thick as his waist'], [Infinity, 'thicker than his whole body']],
    // what comes out of a body, by volume against his whole body's volume
    gas: [[0.05, 'is as big as his face'], [0.12, 'is as big as his head'], [0.3, 'is as big as his head and shoulders'], [0.6, 'is as big as his upper body'], [1.3, 'is as big as all of him'],
        [3, 'is twice his size'], [6, 'is four times his size'], [15, 'is ten times his size'], [Infinity, 'would fill a room']],
    liquid: [[0.0005, 'is a mouthful'], [0.002, 'is a few mouthfuls'], [0.01, 'is more than he can swallow'], [0.06, 'would soak his head and chest'], [0.3, 'would soak him head to toe'],
        [0.7, 'would soak him head to toe and puddle all around him'], [1.5, "is about his own body's worth"], [4, 'would fill a tub around him'], [Infinity, "is several tubs' worth"]],
    solid: [[0.01, 'is a handful'], [0.05, 'would cover his face'], [0.15, 'would bury his head'], [0.5, 'would bury his upper body'], [1.5, 'would bury all of him'], [Infinity, 'is a pile taller than he is']],
};

function rung(ladder, x) {
    return ladder.find(([upTo]) => x < upTo)[1];
}

/** "8,550 lb, 7 ft 3 in tall, 6 ft 1 in wide, ..." -> { weight, height, width, length } in pounds and feet */
function readSize(text) {
    const feet = t => {
        const m = /^(?:(\d+) ft)?\s*(?:(\d+) in)?$/.exec(t.trim());
        return m && (m[1] || m[2]) ? Number(m[1] || 0) + Number(m[2] || 0) / 12 : NaN;
    };
    const grab = re => (re.exec(text) || [])[1];
    return {
        weight: Number((grab(/^([\d,]+) lb/) || '').replace(/,/g, '')),
        height: feet(grab(/lb, (.+?) tall/) || ''),
        width: feet(grab(/, ([^,]+?) wide/) || ''),
        length: feet(grab(/wide, ([^,]+?) long/) || ''),
    };
}

function commas(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}


const NUMBER_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, 'a couple of': 2, 'a pair of': 2 };
const escapeRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reads the player's message for people it asks for, using the cast's own words:
 * its species names and category words, form and tier words, and patterns for
 * things like age, name and wiping. Each person becomes a set of constraints the
 * rolls respect; everything not mentioned is rolled as usual.
 */
function compileRequests(spec, defs, noteRefs) {
    const path = 'requests';
    const speciesKey = spec.species || 'species';
    const speciesDef = defs[speciesKey];
    if (!speciesDef || speciesDef.type !== 'species') fail(path, `species must name a species generator`);
    if (!spec.rows || typeof spec.rows !== 'object' || !Object.keys(spec.rows).length) fail(path, 'rows needs at least one row template, one per tier');
    const firstTier = Object.keys(spec.rows)[0];
    for (const [tier, tpl] of Object.entries(spec.rows)) noteRefs(`${path}.rows.${tier}`, tpl);
    noteRefs(`${path}.heading`, spec.heading || '');

    const itemsOf = key => {
        const d = defs[key];
        if (!d) fail(path, `"${key}" is not a generator`);
        return Array.isArray(d.items) ? d.items.map(String) : Object.keys(d.items);
    };
    const variants = w => {
        const out = new Set([w, `${w}s`, `${w}es`]);
        if (/f$/.test(w)) out.add(`${w.slice(0, -1)}ves`);
        if (/y$/.test(w)) out.add(`${w.slice(0, -1)}ies`);
        if (/é/.test(w)) variants(w.replace(/é/g, 'e')).forEach(v => out.add(v));
        return [...out];
    };

    // word -> species names it means
    const speciesWords = new Map();
    // which of those words are plurals ("wolves", "horses"), so "the wolves" can mean everyone just brought up
    const baseWords = new Set(), pluralWords = new Set();
    const addSpecies = (word, names) => {
        const lower = word.toLowerCase();
        baseWords.add(lower);
        for (const v of variants(lower)) {
            if (!speciesWords.has(v)) speciesWords.set(v, new Set());
            names.forEach(n => speciesWords.get(v).add(n));
            if (v !== lower) pluralWords.add(v);
        }
    };
    const speciesNames = Object.keys(speciesDef.items);
    speciesNames.forEach(n => addSpecies(n, [n]));
    for (const [word, keys] of Object.entries(spec.categories || {})) {
        const names = [].concat(keys).flatMap(itemsOf).filter(n => n in speciesDef.items);
        addSpecies(word, names);
    }
    baseWords.forEach(w => pluralWords.delete(w));
    const byLength = [...speciesWords.keys()].sort((a, b) => b.length - a.length);
    const speciesRe = new RegExp(`(?<![\\w'’-])(${byLength.map(escapeRe).join('|')})(?![\\w'’-])`, 'gi');

    // a species written right before one that takes a base is that base: "Doberman protogen"
    const bases = spec.bases || {};
    const baseItems = Object.fromEntries(Object.entries(bases).map(([sp, key]) => [sp, itemsOf(key)]));

    const wordList = (words, make) => words.map(w => ({ re: new RegExp(`(?<![\\w'’-])${escapeRe(w)}(?![\\w'’-])`, 'gi'), make }));
    const markers = [];
    for (const [form, words] of Object.entries(spec.forms || {})) markers.push(...wordList(words, () => ({ form })));
    for (const [tier, words] of Object.entries(spec.tiers || {})) markers.push(...wordList(words, () => ({ tier })));
    for (const f of spec.fields || []) {
        markers.push({
            re: new RegExp(f.match, f.caseSensitive ? 'g' : 'gi'),
            make: m => {
                const sub = t => String(t).replace(/\$(\d)/g, (_, d) => m[d] ?? '');
                const got = {};
                if (f.fix) got.fix = Object.fromEntries(Object.entries(f.fix).map(([k, v]) => [k, sub(v)]));
                if (f.contains) got.contains = Object.fromEntries(Object.entries(f.contains).map(([k, v]) => [k, sub(v).toLowerCase()]));
                if (f.tier) got.tier = f.tier;
                return got;
            },
        });
        for (const k of [...Object.keys(f.fix || {}), ...Object.keys(f.contains || {})]) {
            if (!defs[k]) fail(path, `field "${f.match}" names "${k}", which is not a generator`);
        }
    }
    // Optional cast-defined closed vocabulary. A pattern's first capture is the
    // requested text; longest whole labels or aliases win, never invented tags.
    for (const [key, config] of Object.entries(spec.tagFields || {})) {
        const d = defs[key];
        if (!d || !['choose', 'list'].includes(d.type)) fail(path, 'tagFields: ' + key + ' must be a list or choose generator');
        const mode = config.mode || (d.type === 'choose' ? 'append' : 'replace');
        if (!['append', 'replace'].includes(mode) || (mode === 'replace' && d.type !== 'list'))
            fail(path, 'tagFields: invalid mode for ' + key);
        const values = itemsOf(d.like && !d.items ? d.like : key);
        const words = new Map(values.map(v => [v.toLowerCase(), v]));
        for (const [alias, value] of Object.entries(config.aliases || {})) {
            if (!values.includes(value)) fail(path, 'tagFields: alias for ' + key + ' names unknown item ' + value);
            const lower = alias.toLowerCase();
            if (words.has(lower) && words.get(lower) !== value) fail(path, 'tagFields: ambiguous alias ' + alias);
            words.set(lower, value);
        }
        const terms = [...words.keys()].sort((a, b) => b.length - a.length);
        const matchTag = new RegExp('(?<![\\w\\x27’-])(' + terms.map(escapeRe).join('|') + ')(?![\\w\\x27’-])', 'gi');
        const patterns = config.patterns || ['\\b' + escapeRe(key) + '\\s*:\\s*([^.;!?\n]+)'];
        for (const pattern of patterns) {
            markers.push({
                re: new RegExp(pattern, 'gdi'),
                scan: m => {
                    const fragment = m[1] || '';
                    const offset = m.indices[1]?.[0] ?? m.index;
                    const hits = [];
                    for (const hit of fragment.matchAll(matchTag)) {
                        const before = fragment.slice(0, hit.index);
                        if (/\b(?:not|never|no|without|isn't|doesn't like)\s+(?:a\s+|an\s+|very\s+)?$/i.test(before)) continue;
                        const value = words.get(hit[1].toLowerCase());
                        hits.push({
                            start: offset + hit.index,
                            end: offset + hit.index + hit[0].length,
                            got: mode === 'append' ? { add: { [key]: [value] } } : { fix: { [key]: value } },
                        });
                    }
                    return hits;
                },
            });
        }
    }
    const loneWords = new RegExp(`(?<![\\w'’-])(${(spec.people || []).map(escapeRe).join('|') || '(?!)'})(?![\\w'’-])`, 'gi');
    const self = new RegExp(spec.self || "\\b(?:i'?m|i am)\\s+(?:a|an)\\s+(?:[\\w'’-]+\\s+){0,2}$", 'i');
    const count = /\b(two|three|four|five|six|a couple of|a pair of|[2-6])\s+(?:[\w'’-]+\s+){0,3}$/i;
    const continues = /^\s*(?:he|he's|he is|his|him)\b/i;
    const max = spec.maxPeople || 6;
    // Opt-in: age intervals are constraints, not extra people or exact ages.
    const agePattern = /\b(?:between\s+(?:the\s+)?ages?\s+(\d{2})\s+and\s+(\d{2})|(?:ages?|aged)\s+(\d{2})\s*(?:[-–—]|to)\s*(\d{2})|between\s+(\d{2})\s+and\s+(\d{2})\s+years?\s+old)\b/gi;
    if (spec.ageBounds) {
        for (const [group,type] of [['listGenerators','list'],['rangeGenerators','range']]) {
            if (!Array.isArray(spec.ageBounds[group]) || spec.ageBounds[group].some(k => defs[k]?.type !== type))
                fail(path, 'ageBounds.' + group + ' must name ' + type + ' generators');
        }
    }

    // Whether a later description can be the same person as one already asked for, and folding it in.
    const overlap = (a, b) => !a || !b || [...a].some(x => b.has(x));
    const fits = (q, p) => (!p.tier || !q.tier || p.tier === q.tier) &&
        overlap(q.species.names, p.species.names) && overlap(q.species.forms, p.species.forms) &&
        Object.entries(p.fix).every(([k, v]) => q.fix[k] === undefined || q.fix[k] === v);
    const fold = (q, p) => {
        if (p.species.names) q.species.names = q.species.names ? new Set([...q.species.names].filter(n => p.species.names.has(n))) : new Set(p.species.names);
        if (p.species.forms) q.species.forms = q.species.forms ? new Set([...q.species.forms].filter(f => p.species.forms.has(f))) : new Set(p.species.forms);
        if (p.tier) q.tier ??= p.tier;
        Object.assign(q.fix, p.fix);
        for (const [k, v] of Object.entries(p.contains)) (q.contains[k] ??= []).push(...v);
        for (const [k, v] of Object.entries(p.add)) (q.add[k] ??= []).push(...v);
        if (p.ageRange) q.ageRange = [...p.ageRange];
    };
    // "the horse", "that feral", "the big sweaty Shire horse": a definite mention, with nothing between
    // the article and the species or form but describing words.
    const definite = /\b(?:the|that|this|these|those)\s+(?:(?!(?:a|an|and|or|but|to|of|for|with|from|by|at|on|in|into|onto|over|under|behind|beside|near|like|than|is|was|are|were|other|another|second|third|fourth|fifth|sixth|next|new|different|last)\b)[\w'’-]+,?\s+){0,4}$/i;

    const merge = (person, got) => {
        if (got.ageRange) person.ageRange = [...got.ageRange];
        if (got.form) (person.species.forms ??= new Set()).add(got.form);
        if (got.tier) person.tier ??= got.tier;
        if (got.fix) Object.assign(person.fix, got.fix);
        if (got.add) for (const [k, vs] of Object.entries(got.add)) (person.add[k] ??= []).push(...vs);
        if (got.contains) for (const [k, v] of Object.entries(got.contains)) (person.contains[k] ??= []).push(v);
    };

    function read(message) {
        const people = [];
        let last = null;
        let lastGroup = [];
        for (const sentence of String(message).replace(/<(scene-task|player-pose)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '\n').split(/(?<=[.!?;][*_)"”’']*)\s+|\n+/)) {
            if (!sentence.trim()) continue;
            // who this sentence brings up
            let anchors = [];
            for (const m of sentence.matchAll(speciesRe)) {
                const word = m[1].toLowerCase();
                const before = sentence.slice(0, m.index);
                const prev = anchors[anchors.length - 1];
                const names = speciesWords.get(word);
                const takesBase = [...names].find(n => n in bases);
                if (prev && takesBase && names.size === 1 && /^\s*$/.test(sentence.slice(prev.end, m.index))) {
                    // "Doberman protogen": the earlier word was this one's base
                    // a base can itself be built on a base: "{hellhoundBase} hellhound"
                    const plain = b => b.replace(/\{[^}]+\}\s*/g, '').toLowerCase();
                    const base = baseItems[takesBase].find(b => prev.names.has(b) || plain(b) === prev.word || [...prev.names].some(n => n.toLowerCase() === plain(b)));
                    if (base) prev.fix[bases[takesBase]] = base;
                    prev.names = new Set([takesBase]);
                    prev.end = m.index + m[0].length;
                    prev.word = word;
                    continue;
                }
                if (self.test(before)) continue;
                const n = (before.match(count) || [])[1];
                anchors.push({ start: m.index, end: m.index + m[0].length, word, names: new Set(names), fix: {}, count: n ? (NUMBER_WORDS[n.toLowerCase()] || Number(n)) : 1 });
            }
            const found = [];
            for (const { re, make, scan } of markers) for (const m of sentence.matchAll(re)) {
                if (scan) found.push(...scan(m));
                else found.push({ start: m.index, end: m.index + m[0].length, got: make(m) });
            }
            if (spec.ageBounds) {
                for (const m of sentence.matchAll(agePattern)) {
                    const lo = Number(m[1] ?? m[3] ?? m[5]);
                    const hi = Number(m[2] ?? m[4] ?? m[6]);
                    if (lo > hi) continue;
                    const end = m.index + m[0].length;
                    // A range beginning with "aged 21" is not a request for exact age 21.
                    for (let j = found.length - 1; j >= 0; j--) {
                        const f = found[j];
                        if (f.start < end && f.end > m.index && Object.keys(f.got.fix || {}).some(k => spec.ageBounds.rangeGenerators.includes(k))) found.splice(j, 1);
                    }
                    found.push({start: m.index, end, got: {ageRange: [lo, hi]}});
                }
            }
            if (spec.ageBounds && !found.some(f => f.got.ageRange)) {
                for (const m of sentence.matchAll(/\bfreshm[ae]n\s*[,:(]?\s*(\d{2})\s*[-–—]\s*(\d{2})(?=\s*[*).,;!?]*\s*$)/gi)) {
                    const lo=Number(m[1]), hi=Number(m[2]);
                    if (lo <= hi) found.push({start:m.index,end:m.index+m[0].length,got:{ageRange:[lo,hi]}});
                }
            }
            if (spec.tagFields) found.sort((a, b) => a.start - b.start || a.end - b.end);
            // "Two anthro canines; both freshmen aged 21–24" is one group, not three people.
            if (spec.groupClauses && !anchors.length && lastGroup.length > 1 && /^\s*[*_(]*\s*(?:both|all(?:\s+of\s+them)?)\b/i.test(sentence) && found.length) {
                for (const p of lastGroup) for (const f of found) merge(p, f.got);
                continue;
            }
            if (!anchors.length) {
                // nobody named by species: a role, a form or a word like "someone" still brings someone in
                const lone = [...sentence.matchAll(loneWords)].map(m => ({ start: m.index, end: m.index + m[0].length }))
                    .concat(found.filter(f => f.got.form || f.got.tier).map(f => ({ start: f.start, end: f.end })))
                    .sort((a, b) => a.start - b.start)
                    .filter(a => !self.test(sentence.slice(0, a.start)));
                if (lone.length) {
                    const n = (sentence.slice(0, lone[0].start).match(count) || [])[1];
                    anchors = [{ start: lone[0].start, end: lone[0].end, names: null, fix: {}, count: n ? (NUMBER_WORDS[n.toLowerCase()] || Number(n)) : 1 }];
                }
            }
            if (!anchors.length) {
                // "He's 25 and doesn't wipe." goes with the person before it
                if (last && continues.test(sentence)) found.forEach(f => merge(last, f.got));
                continue;
            }
            const made = anchors.map(a => ({ species: { names: a.names, forms: null }, tier: null, fix: { ...a.fix }, contains: {}, add: {}, count: a.count, at: a }));
            for (const f of found) {
                let best = null, gap = Infinity;
                for (const p of made) {
                    const a = p.at;
                    const g = f.end <= a.start ? a.start - f.end : f.start >= a.end ? f.start - a.end : 0;
                    if (g < gap || (g === gap && f.end <= a.start)) {
                        best = p;
                        gap = g;
                    }
                }
                merge(best, f.got);
            }
            // "A feral Shire horse won the bet. The horse is a junior majoring in Spellcraft." names
            // him again rather than bringing in a second horse: a definite mention of a species or a
            // form that fits someone already asked for in this message describes him. A plural one
            // ("the wolves") describes the group just brought up. "The other wolf" is someone new.
            // Someone named earlier in the same sentence counts too: "a feral horse won, and the horse…".
            for (let i = 0; i < made.length; i++) {
                const p = made[i];
                if (!definite.test(sentence.slice(0, p.at.start))) continue;
                let targets = null;
                if ((p.at.word && pluralWords.has(p.at.word)) || p.count > 1) {
                    if (lastGroup.length > 1 && lastGroup.every(q => fits(q, p))) targets = lastGroup;
                } else {
                    const q = made.slice(0, i).reverse().find(q => fits(q, p)) || [...people].reverse().find(q => fits(q, p));
                    if (q) targets = [q];
                }
                if (!targets) continue;
                for (const q of targets) fold(q, p);
                made.splice(i--, 1);
                if (targets.every(q => people.includes(q))) {
                    last = targets[targets.length - 1];
                    lastGroup = targets;
                }
            }
            if (!made.length) continue;
            // "One of my roommates is here. He's an anthro canine, a freshman." describes the
            // person just brought up rather than a second one: a sentence that opens on a
            // pronoun and goes straight to what he is refines the previous request when one
            // of the two hasn't named a species yet.
            if (made.length === 1 && lastGroup.length) {
                const p = made[0];
                const lead = sentence.slice(0, p.at.start);
                const what = '(?:(?:a|an|one|two|three|four|five|six|both|all)\\s+)?(?:(?!(?:with|to|for|beside|next|near|by|and|or|from|behind|of|at|on|in|into|onto|over|under|like|than|talking|looking|sitting|standing|lying|watching|holding|carrying|followed|joined)\\b)[\\w\'’-]+,?\\s+){0,6}$';
                const he = new RegExp('^\\s*[*_(]*\\s*(?:he|she)(?:[\'’]s|\\s+(?:is|was|looks like|seems like))\\s+' + what, 'i');
                const they = new RegExp('^\\s*[*_(]*\\s*(?:they)(?:[\'’]re|\\s+(?:are|were|look like|seem like))\\s+' + what, 'i');
                const sameOne = (he.test(lead) && lastGroup.length === 1) ||
                    (they.test(lead) && (p.count === lastGroup.length || (p.count === 1 && lastGroup.length > 1)));
                const unnamed = !p.species.names || lastGroup.every(q => q.species.names === null);
                // "A feral Shire horse won the bet. He's a Shire horse junior." is still him.
                if (sameOne && !unnamed && lastGroup.every(q => fits(q, p))) {
                    for (const q of lastGroup) fold(q, p);
                    last = lastGroup[lastGroup.length - 1];
                    continue;
                }
                if (sameOne && unnamed) {
                    for (const q of lastGroup) {
                        if (p.species.names) q.species.names = new Set(p.species.names);
                        if (p.species.forms) q.species.forms = new Set([...(q.species.forms || []), ...p.species.forms]);
                        if (p.tier) q.tier = p.tier;
                        Object.assign(q.fix, p.fix);
                        for (const [k, v] of Object.entries(p.contains)) (q.contains[k] ??= []).push(...v);
                        for (const [k, v] of Object.entries(p.add)) (q.add[k] ??= []).push(...v);
                        if (p.ageRange) q.ageRange = [...p.ageRange];
                    }
                    last = lastGroup[lastGroup.length - 1];
                    continue;
                }
            }
            // Bare descriptors extend the preceding request, including a singular roommate.
            if (spec.groupClauses && made.length === 1 && lastGroup.length) {
                const p = made[0];
                const prefix = sentence.slice(0, p.at.start);
                const suffix = sentence.slice(p.at.end);
                const bareSpecies = p.species.names?.size &&
                    /^\s*[*_(]*\s*(?:(?:a|an|one|two|three|four|five|six|a couple of|a pair of|[1-6])\s+)?(?:anthro(?:s|pomorphic)?|ferals?)?\s*$/i.test(prefix) &&
                    /^(?:\s*[,;:—–][\s\S]*)?[\s*_.!?,;:)]*$/.test(suffix);
                const academicOnly = !p.species.names && !p.species.forms &&
                    /^\s*[*_(]*\s*(?:(?:a|an|both|all|each)\s+)?(?:freshm[ae]n|sophomores?|juniors?|seniors?)\b/i.test(sentence) &&
                    /^\s*(?:between\s+(?:the\s+)?ages?\s+\d{2}\s+and\s+\d{2}|(?:ages?|aged)\s+\d{2}\s*(?:[-–—]|to)\s*\d{2}|(?:,\s*)?\d{2}\s*[-–—]\s*\d{2})?(?:\s*[,;:—–][\s\S]*)?[\s*_.!?,;:)]*$/i.test(suffix);
                if ((bareSpecies && lastGroup.every(q => q.species.names === null) && p.count === lastGroup.length) ||
                    (academicOnly && lastGroup.every(q => q.species.names?.size) && (lastGroup.length === 1 || /^\s*[*_(]*\s*(?:both|all|each)\b/i.test(sentence)))) {
                    for (const q of lastGroup) {
                        if (p.species.names) q.species.names = new Set(p.species.names);
                        if (p.species.forms) q.species.forms = new Set(p.species.forms);
                        if (p.tier) q.tier = p.tier;
                        Object.assign(q.fix,p.fix);
                        for (const [k,v] of Object.entries(p.contains)) (q.contains[k] ??= []).push(...v);
                        for (const [k,v] of Object.entries(p.add)) (q.add[k] ??= []).push(...v);
                        if (p.ageRange) q.ageRange = [...p.ageRange];
                    }
                    last = lastGroup[lastGroup.length - 1];
                    continue;
                }
            }
            // A bare counted species fragment may refine the immediately preceding
            // role-only group ("two roommates are inside. Two anthro canines.").
            if (spec.groupClauses && made.length === 1 && lastGroup.length > 1 &&
                made[0].count === lastGroup.length && made[0].species.names?.size &&
                lastGroup.every(p => p.species.names === null) &&
                /^\s*[*_(]*\s*(?:two|three|four|five|six|a couple of|a pair of|[2-6])\s+(?:[\w'’-]+\s+){0,3}$/i.test(sentence.slice(0, made[0].at.start)) &&
                /^[\s*_.!?,;:)]*$/.test(sentence.slice(made[0].at.end))) {
                const p = made[0];
                for (const previous of lastGroup) {
                    previous.species.names = new Set(p.species.names);
                    if (p.species.forms) previous.species.forms = new Set(p.species.forms);
                    if (p.tier) previous.tier = p.tier;
                    Object.assign(previous.fix,p.fix);
                    for (const [k,v] of Object.entries(p.contains)) (previous.contains[k] ??= []).push(...v);
                    for (const [k,v] of Object.entries(p.add)) (previous.add[k] ??= []).push(...v);
                    if (p.ageRange) previous.ageRange = [...p.ageRange];
                }
                last = lastGroup[lastGroup.length - 1];
                continue;
            }
            const firstNew = people.length;
            for (const p of made) {
                delete p.at;
                for (let k = 0; k < p.count && people.length < max; k++) people.push({ ...p, species: { names: p.species.names && new Set(p.species.names), forms: p.species.forms && new Set(p.species.forms) }, fix: { ...p.fix }, contains: Object.fromEntries(Object.entries(p.contains).map(([k,v]) => [k,[...v]])), add: Object.fromEntries(Object.entries(p.add).map(([k,v]) => [k,[...v]])) });
                last = people[people.length - 1] || last;
            }
            lastGroup = people.slice(firstNew);
        }
        // "Someone notices…" or "newcomer needs a card" with nothing said about him asks for
        // nobody in particular; a row with every roll left open is what the ordinary rows are for.
        return people.filter(p => p.species.names || p.species.forms || p.tier || p.ageRange ||
            Object.keys(p.fix).length || Object.keys(p.contains).length || Object.keys(p.add).length);
    }

    const roll = spec.tierRoll;
    return {
        heading: spec.heading || '',
        rows: spec.rows,
        read,
        tierFromRoll: ctx => {
            if (!roll) return firstTier;
            const v = String(ctx.fill(`{${roll.generator}}`));
            const tier = Object.entries(roll.tiers).find(([, vals]) => [].concat(vals).includes(v))?.[0];
            return tier && spec.rows[tier] ? tier : firstTier;
        },
    };
}

// Reads a rolled nature strength. Two scales are understood. The older one is "N/6 — label": 1/6 has no
// tendencies, each step above it adds one keyword, and 6/6 has all of them. The trait-count scale says how many
// keywords he has: "1 trait" up to "all 5 traits", or "1 very strong trait". lvl puts both on the older scale
// so displacement and rank-up comparisons work the same for either.
function natureStrength(text) {
    const s = String(text ?? '').trim();
    const old = s.match(/^([1-6])\/6\b/);
    if (old) {
        const lvl = Number(old[1]);
        return { lvl, count: lvl === 1 ? 0 : lvl === 6 ? Infinity : lvl - 1 };
    }
    const m = s.match(/^(all\s+)?(\d+)\s+(very\s+strong\s+)?traits?\b/i);
    if (!m) return null;
    const count = Number(m[2]);
    return { lvl: Math.min(6, count + 1), count: m[1] ? Infinity : count, strong: Boolean(m[3]) };
}

function resolveCharacterFields(line, person, tier, config, rng) {
    if (config?.version !== 1) return line;
    const parts = line.split(' | ');
    const find = label => parts.findIndex(p => p.startsWith(label + ': '));
    const value = label => { const i = find(label); return i < 0 ? undefined : parts[i].slice(label.length + 2); };
    const pickFrom = (list, count) => {
        const pool = [...list];
        const out = [];
        const n = Math.min(count, pool.length);
        for (let i = 0; i < n; i++) {
            const j = Math.floor(rng() * pool.length);
            out.push(pool.splice(j, 1)[0]);
        }
        return out;
    };
    const species = value('Default')?.replace(/^(?:anthro|feral)\s+/i, '').toLowerCase();
    // Fields that carry a supernatural payload layered over a base species. A cast can name its own.
    const superFields = Array.isArray(config.supernaturalFields) && config.supernaturalFields.length ? config.supernaturalFields : ['Hellhound', 'Cosmic cat'];
    const natureIndex = find('Breed nature');
    let baseLvl = null;
    let baseStrength = null;
    let baseKws = null;
    if (species && natureIndex >= 0 && config.speciesTraits) {
        const base = Object.keys(config.speciesTraits).sort((a,b) => b.length-a.length).find(n => species === n.toLowerCase() || superFields.some(f => species.startsWith(n.toLowerCase() + ' ' + f.toLowerCase())));
        const traits = base && config.speciesTraits[base];
        const strength = value('Breed nature');
        baseStrength = strength;
        if (Array.isArray(traits) && traits.length) {
            const ns = natureStrength(strength);
            if (ns) {
                baseLvl = ns.lvl;
                baseKws = ns.count === 0 ? [] : ns.count >= traits.length ? [...traits] : pickFrom(traits, ns.count);
            } else if (strength === 'one strong trait') parts[natureIndex] += ' (' + traits[Math.floor(rng() * traits.length)] + ')';
            else if (strength === 'against type') parts[natureIndex] += ' (typical tendencies are not characteristic of this individual: ' + traits.join(', ') + ')';
            else if (['strong','moderate','faint'].includes(strength)) parts[natureIndex] += ' (' + traits.join(', ') + ')';
        }
    }
    const superIndex = superFields.map(find).find(i => i >= 0) ?? -1;
    let superApplied = false;
    if (superIndex >= 0 && config.supernaturalTraits) {
        const superPart = parts[superIndex];
        const payload = superPart.slice(superPart.indexOf(': ') + 2);
        const superKey = Object.keys(config.supernaturalTraits).sort((a,b) => b.length-a.length).find(k => payload.toLowerCase().includes(k.toLowerCase()));
        const superTraits = superKey && config.supernaturalTraits[superKey];
        const markerRe = new RegExp('(' + superFields.map(f => escapeRe(f.split(' ')[0])).join('|') + ') nature: ((?:[1-6]\\/6 — |(?:all )?\\d+ (?:very strong )?traits?)[^;.]*); Breed displacement: (unchanged|partial|heavy|total)\\.');
        const sm = superTraits && superPart.match(markerRe);
        if (sm) {
            const [, kindLabel, superStrength, rawDisplace] = sm;
            const superNs = natureStrength(superStrength);
            const superLvl = superNs.lvl;
            const superKws = superNs.count === 0 ? [] : superNs.count >= superTraits.length ? [...superTraits] : pickFrom(superTraits, superNs.count);
            let survivingBase = baseKws ? [...baseKws] : null;
            let displaceDesc = rawDisplace;
            if (baseLvl === 1) {
                displaceDesc = 'none (base breed already outlier)';
            } else if (superLvl === 1) {
                displaceDesc = 'none (alignment personality outlier)';
            } else if (baseLvl && baseKws) {
                const shuffledBase = baseLvl === 6 ? pickFrom(baseKws, baseKws.length) : [...baseKws];
                if (rawDisplace === 'unchanged') {
                    survivingBase = [...baseKws];
                    displaceDesc = 'unchanged (base breed coexists in full)';
                } else if (rawDisplace === 'partial') {
                    const keep = Math.max(1, Math.ceil(shuffledBase.length / 2));
                    survivingBase = shuffledBase.slice(0, keep);
                    displaceDesc = survivingBase.length === baseKws.length
                        ? 'partial (single base trait held on)'
                        : 'partial (~half of base breed overwritten)';
                } else if (rawDisplace === 'heavy') {
                    survivingBase = shuffledBase.slice(0, 1);
                    displaceDesc = survivingBase.length === baseKws.length
                        ? 'heavy (single base trait held on)'
                        : 'heavy (base breed reduced to 1 survivor)';
                } else if (rawDisplace === 'total') {
                    survivingBase = [];
                    displaceDesc = 'total (base breed completely overwritten)';
                }
            }
            const shared = new Set((survivingBase || []).filter(k => superKws.includes(k)));
            const superKwText = superLvl === 1
                ? 'no alignment tendencies'
                : superKws.map(k => shared.has(k) ? k + ' (reinforced)' : k).join(', ');
            parts[superIndex] = superPart.replace(
                markerRe,
                `${kindLabel} nature: ${superStrength} (${superKwText}); Breed displacement: ${displaceDesc}.`,
            );
            if (natureIndex >= 0 && baseLvl !== null && survivingBase !== null) {
                if (baseLvl === 1) {
                    parts[natureIndex] = `Breed nature: ${baseStrength} (no breed tendencies)`;
                } else if (superLvl === 1 || rawDisplace === 'unchanged') {
                    parts[natureIndex] = `Breed nature: ${baseStrength} (${survivingBase.join(', ')})`;
                } else if (rawDisplace === 'total') {
                    parts[natureIndex] = `Breed nature: overwritten by ${superKey} nature (originally ${/^[1-6]\/6\b/.test(baseStrength) ? baseLvl + '/6' : baseStrength} — zero breed tendencies remain)`;
                } else if (survivingBase.length === baseKws.length) {
                    parts[natureIndex] = `Breed nature: ${baseStrength} (${survivingBase[0]}; held onto his one base trait despite ${superKey} influence)`;
                } else {
                    const adv = rawDisplace === 'heavy' ? 'heavily' : 'partially';
                    parts[natureIndex] = `Breed nature: ${baseStrength} (${survivingBase.join(', ')}; ${adv} displaced from ${baseKws.length} traits by ${superKey} nature)`;
                }
                superApplied = true;
            }
        }
    }
    if (!superApplied && natureIndex >= 0 && baseLvl !== null && baseKws !== null) {
        parts[natureIndex] += baseLvl === 1 ? ' (no breed tendencies)' : ' (' + baseKws.join(', ') + ')';
    }
    if (!person || !config.academic) return parts.join(' | ');
    const standingMarkers = (person.contains?.standingAge || []).filter(v => !/^age \d+$/i.test(v));
    const rankMarkers = (person.contains?.facultyStandingAge || []).filter(v => !/^age \d+$/i.test(v));
    // An unspecified student standing can depend on the existing scene or roommate relationship.
    // Preserve conditional alternatives in that case. Explicit standing and rank use the correlated roll.
    const label = tier === 'faculty' ? 'Rank & Age' : 'Standing & Age';
    if (tier !== 'faculty' && !standingMarkers.length) return parts.join(' | ');
    const raw = value(label);
    const match = raw?.match(/^(.+), age (\d+)$/);
    if (!match) return parts.join(' | ');
    const [,standing,ageText] = match;
    const age = Number(ageText);
    const markers = tier === 'faculty' ? rankMarkers : standingMarkers;
    if (markers.some(v => !raw.toLowerCase().includes(String(v).toLowerCase()))) return parts.join(' | ');
    if (person.ageRange && (age < person.ageRange[0] || age > person.ageRange[1])) return parts.join(' | ');
    const fieldLabel = tier === 'faculty' ? 'Field' : /doctoral/i.test(standing) ? 'Doctoral Field' : /master/i.test(standing) ? "Master's Field" : 'Undergrad Field';
    const field = value(fieldLabel);
    if (!field) return parts.join(' | ');
    const alternatives = new Set(['Standing & Age','Roommate Standing & Age','Freshman Age','Sophomore Age','Junior Age','Senior Age','Masters Age','Doctoral Age','Staff Age','Undergrad Field',"Master's Field",'Doctoral Field','Staff Division','Rank & Age','Faculty Age','Field']);
    const result = [];
    for (const part of parts) {
        const key = part.split(': ',1)[0];
        if (key === label) result.push('Standing: ' + standing,'Age: ' + age,'Field: ' + field);
        else if (!alternatives.has(key)) result.push(part);
    }
    return result.join(' | ');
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

    const playerHeight = cast.player?.height ?? 5;
    if (!(typeof playerHeight === 'number' && playerHeight > 0)) throw new Error('player.height must be a number of feet');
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
    shapeOnly = new Set(Object.entries(defs).filter(([, d]) => d?.type === 'body' && !d.like && !d.weight && !d.source).map(([k]) => k));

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
        if (def.once !== undefined && def.once !== 'line') fail(path, 'once must be "line"');
        switch (def.type) {
            case 'list': {
                const table = new Table(entriesOf(def.items, path), path);
                // template: true lets an item roll other generators, e.g. "{hellhoundBase} hellhound".
                if (def.template) table.values.forEach(v => noteRefs(key, v));
                gens[key] = ctx => {
                    const want = ctx.person;
                    if (want?.fix && key in want.fix) return def.template ? ctx.fill(want.fix[key]) : want.fix[key];
                    // A requested row must choose a compatible form BEFORE rolling
                    // its nested species/body generator. Preserve ordinary cast weights.
                    if (cast.requests?.strictRowForms?.includes(key) && want?.species && (want.species.forms || want.species.names)) {
                        const { forms, names } = want.species;
                        const eligible = tpl => {
                            const first = /^\{([A-Za-z][\w-]*)\}/.exec(tpl)?.[1];
                            const branch = defs[first];
                            return branch?.type === 'species' && Object.entries(branch.items || {}).some(([sp, fs]) =>
                                (!names || names.has(sp)) && Object.keys(fs).some(f => !forms || forms.has(f)));
                        };
                        const has = want?.contains?.[key] || [];
                        // Size words are approximate sentence-level hints, not
                        // dimensional constraints. Contradictory hints cancel,
                        // but all other explicit constraints still apply.
                        const conflictingSizes = has.includes('sizelarge') && has.includes('sizesmall');
                        const required = conflictingSizes ? has.filter(t => t !== 'sizelarge' && t !== 'sizesmall') : has;
                        const v = table.pickWhere(ctx.rng, tpl => eligible(tpl) && required.every(t => tpl.toLowerCase().includes(t)));
                        if (v === undefined) throw new RequestMismatchError('No compatible requested species/form/size branch for ' + key);
                        return ctx.fill(v);
                    }
                    const extra = [...new Set(want?.add?.[key] || [])].filter(v => table.values.includes(v));
                    if (extra.length) {
                        const candidates = table.values.filter(v => !extra.includes(v));
                        const rolled = table.pickWhere(ctx.rng, v => candidates.includes(v));
                        const parts = [...(rolled === undefined ? [] : [rolled]), ...extra];
                        return joinList(parts.map(v => def.template ? ctx.fill(v) : v), def.join || 'and');
                    }
                    const has = want?.contains?.[key];
                    const ageRange = want?.ageRange;
                    if (ageRange && cast.requests?.ageBounds?.listGenerators.includes(key)) {
                        const v = table.pickWhere(ctx.rng, x => {
                            const age = Number(/\bage\s+(\d+)\b/i.exec(x)?.[1]);
                            return age >= ageRange[0] && age <= ageRange[1] && (!has || has.every(t => x.toLowerCase().includes(t)));
                        });
                        if (v !== undefined) return def.template ? ctx.fill(v) : v;
                        // Unused standing alternatives can have disjoint age domains.
                        // Leave those alternatives on their normal generator path.
                    }
                    if (has) {
                        const v = table.pickWhere(ctx.rng, x => has.every(t => x.toLowerCase().includes(t)));
                        if (v !== undefined) return def.template ? ctx.fill(v) : v;
                        // MU: Never silently substitute a different explicitly requested supernatural roll.
                        if (key === 'cosmicCatTraits' || key === 'hellhoundTraits') {
                            throw new RequestMismatchError('Incompatible supernatural request for ' + key + ': ' + has.join(', ') + '. No matching type/power tier; refusing a random substitute.');
                        }
                    }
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
                gens[key] = ctx => {
                    if (ctx.person?.fix && key in ctx.person.fix) return String(ctx.person.fix[key]);
                    const ageRange = ctx.person?.ageRange;
                    if (ageRange && cast.requests?.ageBounds?.rangeGenerators.includes(key)) {
                        const v = table.pickWhere(ctx.rng, x => Number(x) >= ageRange[0] && Number(x) <= ageRange[1]);
                        if (v !== undefined) return v;
                    }
                    return def.unique ? table.pickUnused(ctx.rng, ctx.used(def.unique, key)) : table.values[table.index(ctx.rng)];
                };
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
                    // Reserve requested entries first. Later explicit requests win if two
                    // requests themselves conflict; duplicates reserve only one slot.
                    const requested = [];
                    for (const value of ctx.person?.add?.[key] || []) {
                        const i = index.get(value);
                        if (i === undefined || requested.includes(i)) continue;
                        for (let k = requested.length - 1; k >= 0; k--) {
                            if (blocks[i].has(requested[k])) requested.splice(k, 1);
                        }
                        requested.push(i);
                    }
                    const taken = [];
                    const blocked = new Set();
                    for (const i of requested) {
                        blocked.add(i);
                        for (const b of blocks[i]) blocked.add(b);
                    }
                    // Do not accidentally strand a slot by drawing a mutually exclusive
                    // option first. Opt-in fields also preserve counts on ordinary rolls.
                    function canFill(available, need) {
                        if (need <= 0) return true;
                        if (available.length < need) return false;
                        if (need === 1) return true;
                        for (let p = 0; p <= available.length - need; p++) {
                            const i = available[p];
                            if (canFill(available.slice(p + 1).filter(j => !blocks[i].has(j)), need - 1)) return true;
                        }
                        return false;
                    }
                    const fullCount = requested.length > 0 || Boolean(cast.requests?.tagFields?.[key]);
                    let target = count;
                    if (fullCount) {
                        const available = entries.map((_, i) => i).filter(i => !blocked.has(i));
                        while (target && !canFill(available, target)) target--;
                        if (target < count) console.warn('[Cast Generator] ' + key + ': only ' + target + ' of ' + count + ' random slots can be filled with compatible entries.');
                    }
                    for (let n = 0; n < target; n++) {
                        const available = entries.map((_, i) => i).filter(i => !blocked.has(i));
                        const eligible = new Set(fullCount && target - n > 1 && (def.exclusive || []).length ? available.filter(i =>
                            canFill(available.filter(j => j !== i && !blocks[i].has(j)), target - n - 1)
                        ) : available);
                        let total = 0;
                        for (let i = 0; i < entries.length; i++) if (eligible.has(i)) total += weights[i];
                        if (total <= 0) break;
                        let r = ctx.rng() * total, pick = -1;
                        for (let i = 0; i < entries.length; i++) {
                            if (!eligible.has(i)) continue;
                            pick = i;
                            r -= weights[i];
                            if (r < 0) break;
                        }
                        taken.push(pick);
                        blocked.add(pick);
                        for (const b of blocks[pick]) blocked.add(b);
                    }
                    const parts = [...taken, ...requested].map(i => {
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
                    const want = ctx.person?.species;
                    let pick;
                    if (want) {
                        const fits = ([form, sp]) => (!want.forms || want.forms.has(form)) && (!want.names || want.names.has(sp));
                        pick = table.pickWhere(ctx.rng, fits);
                        if (pick === undefined && cast.requests?.strictRowForms && (want.names || want.forms)) {
                            throw new RequestMismatchError('No compatible species/form in requested generator ' + key);
                        }
                        // Legacy casts retain the previous fallback.
                        if (pick === undefined && want.names) pick = table.pickWhere(ctx.rng, ([, sp]) => want.names.has(sp));
                    }
                    const [form, species] = pick ?? table.values[table.index(ctx.rng)];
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
                const fits = def.fits;
                const ladders = { ...LADDERS, ...(cast.ladders || {}) };
                const KINDS = {
                    reach: ['ladder'], into: ['depth', 'length?'], mouth: ['size'], hole: ['size'], cover: ['size'],
                    cock: ['length', 'thickness'], gas: ['per'], liquid: ['per'], solid: ['per'],
                };
                let fitParts = [];
                if (fits) {
                    if (!Array.isArray(fits.parts)) fail(path, 'fits.parts must be a list');
                    fitParts = fits.parts.map((f, n) => {
                        const at = `${path}.fits.parts[${n}]`;
                        if (typeof f.part !== 'string' || !KINDS[f.takes]) fail(at, `needs a part name and takes: ${Object.keys(KINDS).join(', ')}`);
                        const measure = name => {
                            const spec = f[name];
                            if (spec === undefined) return null;
                            // One measure or several added together: {"width": 0.25} or {"height": 0.36, "width": 0.15}.
                            const terms = Object.entries(spec);
                            if (!terms.length || terms.some(([of, frac]) => !['height', 'width', 'length'].includes(of) || !(frac > 0))) {
                                fail(at, `${name} must be like {"width": 0.25} or {"height": 0.36, "width": 0.15}`);
                            }
                            return dims => terms.reduce((sum, [of, frac]) => sum + dims[of] * frac, 0);
                        };
                        const need = name => measure(name) || fail(at, `needs ${name}`);
                        const ladder = name => ladders[name] || fail(at, `there is no ladder called "${name}"`);
                        switch (f.takes) {
                            case 'reach': return { ...f, ladder: ladder(f.ladder), size: dims => dims.height };
                            case 'into': return { ...f, ladder: ladder('into'), size: need('depth'), long: measure('length') };
                            case 'cock': return { ...f, size: need('length'), thick: need('thickness') };
                            case 'gas': case 'liquid': case 'solid':
                                if (!(f.per > 0)) fail(at, 'per must be the liters a 155 lb body puts out at once');
                                return { ...f, ladder: ladder(f.takes) };
                            // A part can name its own ladder from the cast's ladders: {"takes": "cover", "ladder": "grip"}.
                            default: return { ...f, ladder: ladder(f.ladder || f.takes), size: need('size') };
                        }
                    });
                    noteRefs(key, fits.label || '');
                }
                // The player's volume in cubic feet: from player.weight if given, otherwise from his height.
                const playerVolume = cast.player?.weight > 0 ? cast.player.weight / 62.4 : 0.016 * playerHeight ** 3;
                const plural = text => text.replace(/^(\w+?)s\b/, '$1');
                const fitText = (ctx, dims) => {
                    if (!fits) return '';
                    const you = playerHeight;
                    const name = ctx.fill('{player}');
                    const said = fitParts.map(p => {
                        let r;
                        if (p.takes === 'reach') return `${name} ${rung(p.ladder, you / p.size(dims))}`;
                        if (p.takes === 'cock') {
                            return `${p.part} ${rung(ladders.length, p.size(dims) / you)} and ${rung(ladders.thickness, p.thick(dims) / you)}`;
                        }
                        if (['gas', 'liquid', 'solid'].includes(p.takes)) {
                            const cubicFeet = (p.per * dims.weight) / 155 / 28.317;
                            r = rung(p.ladder, cubicFeet / playerVolume);
                        } else {
                            r = rung(p.ladder, p.size(dims) / you);
                            if (p.long && p.long(dims) >= you && p.size(dims) >= 0.2 * you && !r.endsWith('all of him')) r += ' deep or all of him lengthwise';
                        }
                        return `${p.part} ${p.plural ? plural(r) : r}`;
                    });
                    return `; ${ctx.fill(fits.label || 'next to {player}')}: ${said.join(', ')}`;
                };
                if (!refs.has(key)) refs.set(key, new Set());

                if (def.source !== undefined) {
                    // A ready-made size line from a list; only the fits are worked out.
                    if (typeof def.source !== 'string' || !(def.source in defs)) fail(path, 'source must name a generator that rolls a size line');
                    refs.get(key).add(def.source);
                    gens[key] = ctx => {
                        const line = String(gens[def.source](ctx));
                        const dims = readSize(line);
                        if (!(dims.height > 0 && dims.width > 0 && dims.weight > 0)) throw new Error(`${key}: can't read weight, height and width from "${line}"`);
                        return line + fitText(ctx, dims);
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
                    return ctx.fill(format, out) + fitText(ctx, { weight: w, height: h, width: h * rw, length: h * rl });
                };
                break;
            }
            case 'switch': {
                // Picks a template by what another generator rolled for this line, e.g. a body by standing.
                // The generator it reads should use "once": "line" so the row shows the same roll.
                if (typeof def.on !== 'string' || !(def.on in defs)) fail(path, 'on must name a generator');
                if (!Array.isArray(def.cases)) fail(path, 'cases must be a list of [pattern, template] pairs');
                if (typeof def.default !== 'string') fail(path, 'default must be a template');
                if (!refs.has(key)) refs.set(key, new Set());
                refs.get(key).add(def.on);
                const cases = def.cases.map((c, n) => {
                    if (!Array.isArray(c) || c.length !== 2 || typeof c[0] !== 'string' || typeof c[1] !== 'string') fail(path, `cases[${n}] must be [pattern, template]`);
                    let re;
                    try { re = new RegExp(c[0], 'i'); } catch (err) { fail(path, `cases[${n}] pattern: ${err.message}`); }
                    noteRefs(key, c[1]);
                    return [re, c[1]];
                });
                noteRefs(key, def.default);
                gens[key] = ctx => {
                    const v = String(gens[def.on](ctx));
                    const hit = cases.find(([re]) => re.test(v));
                    return ctx.fill(hit ? hit[1] : def.default);
                };
                break;
            }
            default:
                fail(path, `unknown type "${def.type}"`);
        }
        if (def.once === 'line') {
            // Rolled once per row: every reference in the same row gets the same value.
            const roll = gens[key];
            gens[key] = ctx => ctx.memo(key, () => roll(ctx));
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

    const requests = cast.requests ? compileRequests(cast.requests, defs, noteRefs) : null;
    cast.layout.forEach((item, n) => {
        const path = `layout[${n}]`;
        if (typeof item === 'string') return noteRefs(path, item);
        if (item && item.requests === true) {
            if (!requests) fail(path, 'a requests entry needs a "requests" section in the cast');
            return;
        }
        if (!item || typeof item !== 'object' || typeof item.item !== 'string') fail(path, 'must be text or a repeat block');
        if (!Number.isInteger(item.repeat) || item.repeat < 1) fail(path, 'repeat must be a whole number');
        noteRefs(path, item.item);
        noteRefs(path, item.prefix || '');
        noteRefs(path, item.suffix || '');
    });

    // Opt-in adaptive dice layouts. Unconfigured casts and previews retain their full layout.
    let adaptiveOpen = null;
    if (cast.adaptiveDice?.version === 1) {
        const cfg = cast.adaptiveDice;
        if (!Array.isArray(cfg.openLayout) || !cfg.openLayout.length) fail('adaptiveDice.openLayout', 'must contain layout indices');
        if (new Set(cfg.openLayout).size !== cfg.openLayout.length) fail('adaptiveDice.openLayout', 'indices must be unique');
        adaptiveOpen = cfg.openLayout.map(i => {
            if (!Number.isInteger(i) || i < 0 || i >= cast.layout.length) fail('adaptiveDice.openLayout', 'invalid layout index');
            const item = cast.layout[i];
            const n = cfg.openRepeats?.[i];
            if (n === undefined) return item;
            if (!item || typeof item !== 'object' || !Number.isInteger(item.repeat) || !Number.isInteger(n) || n < 1 || n > item.repeat) fail('adaptiveDice.openRepeats', 'invalid repeat override');
            return { ...item, repeat: n };
        });
        if (requests && !adaptiveOpen.some(item => item?.requests === true)) fail('adaptiveDice.openLayout', 'must preserve requested rows');
    }

    // A cast may explicitly opt into a request-only layout. This applies even
    // when a request arrives in a previously quiet scene or during full preview
    // mode with a supplied message. Empty-message previews still use full layout.
    let requestedOnly = null;
    if (cast.adaptiveDice?.requestedLayout !== undefined) {
        const indices = cast.adaptiveDice.requestedLayout;
        if (!requests || !Array.isArray(indices) || !indices.length ||
            new Set(indices).size !== indices.length ||
            indices.some(i => !Number.isInteger(i) || i < 0 || i >= cast.layout.length))
            fail('adaptiveDice.requestedLayout', 'must contain unique valid layout indices and a request generator');
        requestedOnly = indices.map(i => cast.layout[i]);
        if (requestedOnly.filter(item => item?.requests === true).length !== 1 ||
            requestedOnly.some(item => typeof item !== 'string' && item?.requests !== true))
            fail('adaptiveDice.requestedLayout', 'must contain one requests block and optional text headings only');
    }

    const rankUpCfg = cast.rowResolution?.rankUp;
    const rankUpRe = rankUpCfg?.trigger ? new RegExp(rankUpCfg.trigger, 'i') : null;

    function render(rng = cryptoRandom, vars = {}, { message = '', encounterPool = 'full' } = {}) {
        const asked = requests && message ? requests.read(message) : [];
        const wantRankUp = Boolean(rankUpRe && message && rankUpRe.test(message));
        // Requests take their opt-in layout; older casts retain the full layout.
        // Quiet scenes without requests or rank-ups need no dice. Open scenes retain a small incidental pool.
        if (adaptiveOpen && encounterPool === 'quiet' && !asked.length && !wantRankUp) return '';
        const layout = requestedOnly && asked.length
            ? requestedOnly
            : adaptiveOpen && encounterPool === 'quiet' && !asked.length && wantRankUp
                ? []
                : adaptiveOpen && encounterPool === 'open' && !asked.length
                    ? adaptiveOpen
                    : cast.layout;
        const given = { player: 'the player', ...vars };
        const renderUsed = new Map();
        let lineUsed = new Map();
        let lineMemo = new Map();
        const bucket = (map, key) => {
            if (!map.has(key)) map.set(key, new Set());
            return map.get(key);
        };
        let depth = 0;
        const ctx = {
            rng,
            person: null,
            used: (scope, key) => bucket(scope === 'render' ? renderUsed : lineUsed, key),
            memo(key, roll) {
                if (!lineMemo.has(key)) lineMemo.set(key, roll());
                return lineMemo.get(key);
            },
            fill(tpl, locals = {}) {
                if (++depth > MAX_DEPTH) throw new Error('Templates nest too deeply');
                try {
                    return String(tpl).replace(PLACEHOLDER, (whole, k) => {
                        if (k in locals) return String(locals[k]);
                        if (k in given) return String(given[k]);
                        if (gens[k]) return gens[k](ctx);
                        return whole;
                    });
                } finally {
                    depth--;
                }
            },
        };
        const out = [];
        for (const item of layout) {
            lineUsed = new Map();
            lineMemo = new Map();
            if (typeof item === 'string') {
                out.push(ctx.fill(item));
                continue;
            }
            if (item.requests === true) {
                if (!asked.length) continue;
                out.push(ctx.fill(requests.heading));
                asked.forEach((person, n) => {
                    lineUsed = new Map();
                    lineMemo = new Map();
                    const tier = person.tier || requests.tierFromRoll(ctx);
                    ctx.person = person;
                    try {
                        out.push(resolveCharacterFields(ctx.fill(requests.rows[tier], { i: n + 1, ordinal: ordinal(n + 1) }), person, tier, cast.rowResolution, rng));
                    } catch (err) {
                        if (!(err instanceof RequestMismatchError)) throw err;
                        out.push(`Requested ${n + 1} (${tier}): [MISMATCH - ${err.message}]`);
                    } finally {
                        ctx.person = null;
                    }
                });
                continue;
            }
            const parts = [];
            for (let i = 1; i <= item.repeat; i++) {
                lineMemo = new Map();
                const line = ctx.fill(item.item, { i, ordinal: ordinal(i) });
                parts.push(resolveCharacterFields(line, null, null, cast.rowResolution, rng));
            }
            out.push(ctx.fill(item.prefix || '') + parts.join(item.join ?? '\n') + ctx.fill(item.suffix || ''));
        }
        if (wantRankUp) {
            const tiers = rankUpCfg.tiers || ['Moderate', 'Strong', 'Extreme', 'Maximum'];
            const tierRolls = tiers.map(t => {
                const imp = gens['superImpact' + t] ? gens['superImpact' + t](ctx) : '';
                const disp = gens['breedDisplace' + t] ? gens['breedDisplace' + t](ctx) : '';
                return `${t}: impact ${imp}, displacement ${disp}`;
            });
            const shuffle = list => {
                const pool = [...list];
                const res = [];
                while (pool.length) res.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
                return res;
            };
            const traitOrders = Object.entries(cast.rowResolution?.supernaturalTraits || {})
                .map(([k, list]) => `${k}: ${shuffle(list).join(', ')}`)
                .join(' | ');
            if (!out.length) out.push('[DICE FOR THIS REPLY]');
            out.push(rankUpCfg.heading ||
                '[RANK-UP RECALCULATION ROLLS — use ONLY when an established character advances to a higher power tier in this reply; ignore for new characters whose row already resolved their tier. Strictly monotonic: keep max(old, rolled) for both impact (1/6–6/6) and displacement (unchanged < partial < heavy < total). Keep all existing alignment keywords and add only newly gained ones by taking the first unowned keyword(s) in order from the shuffled pool below.]',
            );
            out.push('New-tier rolls: ' + tierRolls.join(' | '));
            if (traitOrders) out.push('Shuffled alignment keyword draw order: ' + traitOrders);
        }
        return out.join('\n').split('\n').map(line => augmentStandingRow(line, cast.geometry)).join('\n');
    }

    return {
        id: cast.id,
        name: cast.name || cast.id,
        description: cast.description || '',
        macro: `castdice-${cast.id}`,
        render,
        read: message => (requests ? requests.read(message) : []),
    };
}
