import { geometryContext, generationHistory } from './geometry.js';
// Cast Generator for SillyTavern.
// Each cast file becomes a macro, {{castdice-<id>}}, that rolls a fresh dice block every time
// SillyTavern fills in the prompt. Put the macro where the preset's old dice pool was.
import { compileCast, cryptoRandom } from './generator.js';

const MODULE = 'castGenerator';
const BASE = new URL('.', import.meta.url);
const DEFAULTS = { enabled: true, disabled: [], imported: [], activeId: '', labels: [], hidden: [], locks: {} };
let busy = true;

/** id -> { compiled, json, source: 'built-in' | 'imported', file?, path?, error? } */
const casts = new Map();
const builtins = new Map();
/** built-in casts the user removed from the list: id -> file */
const hiddenBuiltins = new Map();
const errors = [];
// SillyTavern fills in a prompt more than once per reply (token counts, dry runs), so every fill rolls.
// Keep the recent rolls and record whichever one actually went out with the request.
const recentRolls = new Map();
const lastSent = new Map();
const lastAttempt = new Map();
const promptStatus = new Map();
let promptEventCount = 0;
let generationType;
function generationStarted(type, params, dryRun) {
    if (!dryRun) generationType = type;
    applyLock();
    registerAll();
}
function generationFinished() { generationType = undefined; }

const ctx = () => SillyTavern.getContext();

function settings() {
    const all = ctx().extensionSettings;
    all[MODULE] ??= structuredClone(DEFAULTS);
    for (const [k, v] of Object.entries(DEFAULTS)) all[MODULE][k] ??= structuredClone(v);
    return all[MODULE];
}

function save() {
    ctx().saveSettingsDebounced();
}

/** The player's latest message: what the new people get fitted to. */
function lastPlayerMessage() {
    const chat = ctx().chat || [];
    for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i]?.is_user && !chat[i].is_system) return String(chat[i].mes || '');
    }
    return '';
}

// Messages that call for the full pool even after a quiet state: arrivals, scene changes,
// introductions and explicit requests for new people or dice. A cast adds its own setting's
// words with adaptiveDice.fullPattern (a regular expression, matched case-insensitively).
const FULL_POOL = /\b(?:arriv(?:e|es|ed|ing|al)|enter(?:s|ed|ing)?|walk(?:s|ed|ing)?\s+in|comes?\s+in|knock(?:s|ed|ing)?|new\s+(?:person|people|character|characters|face|faces)|strangers?|introduc(?:e|es|ed|ing|tion)|generat(?:e|es|ed|ing)|roll\s+(?:the\s+)?dice|full\s+(?:dice|pool)|(?:head|go|walk|travel|move)(?:s|ed|ing)?\s+(?:to|towards?|into|out|away|outside|downstairs|upstairs))\b/i;

// Only casts that opt in (adaptiveDice) use this hint; the generator keeps full previews and
// full layouts for explicit requests. Read the latest completed assistant state,
// not an older state hidden inside chat history.
function encounterPool(message, cfg) {
    const chat = generationHistory(ctx().chat, generationType);
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (m?.is_user || m?.is_system) continue;
        const raw = String(m?.mes || '');
        const state = raw.match(/<state>\s*([\s\S]*?)<\/state>\s*$/i);
        const mode = state?.[1].match(/^Encounter pool:[ \t]*(quiet|open)(?:[ \t]+\([^()\r\n]*\))?[ \t]*\r?$/im)?.[1]?.toLowerCase();
        if (!mode) return 'full';
        if (FULL_POOL.test(message)) return 'full';
        if (cfg?.fullPattern) {
            try {
                if (new RegExp(cfg.fullPattern, 'i').test(message)) return 'full';
            } catch (e) {
                console.warn('[Cast Generator] adaptiveDice.fullPattern is not a valid regular expression', e);
            }
        }
        return mode;
    }
    return 'full';
}

function roll(id) {
    const s = settings();
    // Preserve the named macro of any older cast whose ID is active.
    if (id === 'active' && !casts.has(id)) id = s.activeId;
    const cast = casts.get(id);
    const attempt = { time: new Date().toISOString(), count: (lastAttempt.get(id)?.count ?? 0) + 1, cast: cast?.compiled.name ?? id, status: 'started', promptEvent: promptEventCount };
    lastAttempt.set(id, attempt);
    if (!s.enabled || s.disabled.includes(id) || !cast) {
        attempt.status = !s.enabled ? 'dice disabled globally' : !cast ? 'cast not loaded' : 'cast disabled';
        return '';
    }
    try {
        const message = lastPlayerMessage();
        const mode = cast.json.adaptiveDice?.version === 1 ? encounterPool(message, cast.json.adaptiveDice) : 'full';
        const text = cast.compiled.render(cryptoRandom, { player: ctx().name1 || 'the player' }, { message, encounterPool: mode });
        attempt.suppressed = !text && mode === 'quiet';
        attempt.status = text ? 'generated' : attempt.suppressed ? 'suppressed (Encounter pool: quiet)' : 'empty result';
        attempt.text = text;
        const list = recentRolls.get(id) ?? [];
        list.push(text);
        if (list.length > 12) list.shift();
        recentRolls.set(id, list);
        return text;
    } catch (e) {
        attempt.status = 'generator error';
        attempt.error = e?.message ?? String(e);
        console.error(`[Cast Generator] ${id} failed to roll`, e);
        return '';
    }
}

// SillyTavern has two macro engines and lets you switch between them without a reload,
// so each cast is registered with whichever engine is on, whenever that changes.
const inNew = new Set();
const inLegacy = new Set();

function registerMacro(id) {
    const c = ctx();
    const name = `castdice-${id}`;
    const description = `Cast Generator: a fresh dice block from the "${id}" cast.`;
    if (c.macros?.register && !inNew.has(id)) {
        c.macros.register(name, { category: 'random', description, handler: () => roll(id) });
        inNew.add(id);
    }
    if (!c.powerUserSettings?.experimental_macro_engine && !inLegacy.has(id)) {
        c.registerMacro(name, () => roll(id), description);
        inLegacy.add(id);
    }
}

function unregisterMacro(id) {
    const c = ctx();
    const name = `castdice-${id}`;
    if (inNew.has(id)) {
        try {
            c.macros.registry.unregisterMacro(name);
        } catch { /* already gone */ }
        inNew.delete(id);
    }
    if (inLegacy.has(id) && !c.powerUserSettings?.experimental_macro_engine) {
        try {
            c.unregisterMacro(name);
        } catch { /* already gone */ }
        inLegacy.delete(id);
    }
}

const normalizeRoll = text => text.replace(/\s+/g, ' ').trim();
function noteSent(data) {
    const { chat, dryRun } = data ?? {};
    if (dryRun || data?.dry_run) return;
    promptEventCount++;
    const time = new Date().toISOString();
    const valid = Array.isArray(chat);
    const text = valid ? chat.map(m => typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map(p => p?.text ?? '').join('\n') : '').join('\n') : '';
    const normalized = normalizeRoll(text);
    for (const id of casts.keys()) {
        const list = recentRolls.get(id) ?? [];
        const candidates = [...list].reverse().filter(r => r && r.trim());
        const exact = valid && candidates.find(r => text.includes(r));
        const formatted = !exact && valid && candidates.find(r => normalized.includes(normalizeRoll(r)));
        const sent = exact || formatted;
        const attempt = lastAttempt.get(id);
        const suppressed = !sent && attempt?.suppressed && attempt.promptEvent === promptEventCount - 1;
        promptStatus.set(id, { time, event: promptEventCount, messages: valid ? chat.length : null,
            match: !valid ? 'unexpected prompt event payload' : exact ? 'exact match' : formatted ? 'whitespace-normalized match' : suppressed ? 'intentionally suppressed (Encounter pool: quiet)' : 'no matching nonempty roll' });
        if (sent) lastSent.set(id, {text: sent, time, event: promptEventCount});
    }
    drawStatus();
}

function rollReport(id) {
    const a = lastAttempt.get(id);
    const p = promptStatus.get(id);
    const confirmed = lastSent.get(id);
    const s = settings();
    const cast = casts.get(id);
    const lines = [
        'Loaded cast: ' + (cast?.compiled.name ?? id),
        'Cast ID: ' + id,
        'Active cast ID: ' + (s.activeId || '(none)'),
        'Roll dice enabled: ' + (s.enabled && !s.disabled.includes(id)),
        'Macro invocations this session: ' + (a?.count ?? 0),
        'Latest macro result: ' + (a?.status ?? 'macro not invoked this session'),
        'Non-dry-run prompt-ready events: ' + promptEventCount,
        'Latest prompt match: ' + (p?.match ?? 'no prompt-ready event observed for this cast'),
    ];
    if (a?.time) lines.push('Macro time: ' + a.time);
    if (a?.error) lines.push('Generator error: ' + a.error);
    if (p?.time) lines.push('Prompt time: ' + p.time);
    if (p?.messages != null) lines.push('Prompt messages: ' + p.messages);
    if (confirmed) lines.push('\n--- LAST MATCHED ASSEMBLED PROMPT (' + confirmed.time + ') ---\n' + confirmed.text);
    if (a?.text && a.text !== confirmed?.text) lines.push('\n--- LATEST GENERATED ROLL (NOT CONFIRMED IN PROMPT) ---\n' + a.text);
    if (p?.match === 'intentionally suppressed (Encounter pool: quiet)') {
        lines.push('\nLatest prompt event followed an intentional quiet-mode suppression. Any matched roll above is historical.');
    } else if (a?.suppressed && a.promptEvent === promptEventCount) {
        lines.push('\nLatest macro intentionally produced no dice (quiet mode); not yet confirmed by a prompt event.');
    } else if (!confirmed) lines.push('\nNo nonempty roll has been matched to an assembled prompt this session.');
    return lines.join('\n');
}

// Geometry has its own macro so a quiet encounter still receives position data.
let geometryNew = false;
let geometryLegacy = false;
function registerGeometry() {
    const c = ctx();
    const name = 'castgeometry';
    const description = 'Resolve prior-state live landmarks from the active cast and current chat.';
    const handler = () => {
        const cast = casts.get(settings().activeId);
        return geometryContext(ctx().chat, ctx().name1 || 'the player', cast?.json.geometry, {type:generationType});
    };
    if (c.macros?.register && !geometryNew) {
        c.macros.register(name, { category: 'other', description, handler });
        geometryNew = true;
    }
    if (!c.powerUserSettings?.experimental_macro_engine && !geometryLegacy) {
        c.registerMacro(name, handler, description);
        geometryLegacy = true;
    }
}
function registerAll() {
    for (const id of casts.keys()) registerMacro(id);
    registerMacro('active');
    registerGeometry();
}

async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.json();
}

function addCast(json, info) {
    const compiled = compileCast(json);
    const entry = { compiled, json, ...info };
    if (info.source === 'built-in') builtins.set(compiled.id, entry);
    // An imported cast with the same id replaces the built-in one.
    if (info.source === 'imported' || !casts.has(compiled.id) || casts.get(compiled.id).source === 'built-in') {
        casts.set(compiled.id, entry);
    }
    registerMacro(compiled.id);
    return compiled.id;
}

async function loadAll() {
    casts.clear();
    builtins.clear();
    hiddenBuiltins.clear();
    errors.length = 0;
    let files = [];
    try {
        files = await fetchJson(new URL('casts/index.json', BASE));
    } catch (e) {
        errors.push(`casts/index.json: ${e.message}`);
    }
    for (const file of files) {
        try {
            const json = await fetchJson(new URL(`casts/${file}`, BASE));
            if (settings().hidden.includes(json?.id)) {
                hiddenBuiltins.set(json.id, file);
                continue;
            }
            addCast(json, { source: 'built-in', file });
        } catch (e) {
            errors.push(`casts/${file}: ${e.message}`);
        }
    }
    for (const { path } of settings().imported) {
        try {
            addCast(await fetchJson(path), { source: 'imported', path });
        } catch (e) {
            errors.push(`${path}: ${e.message}`);
        }
    }
    for (const id of new Set([...inNew, ...inLegacy])) {
        if (id !== 'active' && !casts.has(id)) unregisterMacro(id);
    }
    registerAll();
    ensureSelection();
    drawList();
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

function castName(id, cast) {
    return settings().labels.find(x => x.id === id)?.name || cast.compiled.name;
}

function sortedCasts() {
    return [...casts].sort((a, b) => castName(a[0], a[1]).localeCompare(castName(b[0], b[1])) || a[0].localeCompare(b[0]));
}

function ensureSelection() {
    const s = settings();
    // Preserve the saved ID if its file temporarily fails to load.
    if (!s.activeId && casts.size) {
        s.activeId = sortedCasts()[0][0];
        save();
    }
}

function selectCast(id) {
    settings().activeId = id;
    save();
    const out = document.querySelector('.castgen-output');
    if (out) out.hidden = true;
    drawList();
}

function uniqueId(base) {
    const used = new Set([...casts.keys(), ...builtins.keys(), ...settings().imported.map(x => x.id), 'active']);
    let id = base;
    for (let n = 2; used.has(id); n++) id = base + '-' + n;
    return id;
}

async function withAction(fn) {
    if (busy) return;
    busy = true;
    const select = document.getElementById('castgen_active');
    if (select) select.disabled = true;
    try {
        await fn();
    } catch (e) {
        toastr.error(e.message, 'Cast Generator');
    } finally {
        busy = false;
        drawList();
    }
}

async function importFile(file) {
    const text = await file.text();
    let json;
    try {
        json = JSON.parse(text);
    } catch (e) {
        throw new Error(`Not valid JSON: ${e.message}`);
    }
    const original = compileCast(json);
    return storeNewCast({ ...json, id: uniqueId(original.id) });
}

async function storeNewCast(json) {
    const compiled = compileCast(json);
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ name: `castgen-${compiled.id}.json`, data: toBase64(JSON.stringify(json)) }),
    });
    if (!res.ok) throw new Error(`Upload failed: ${await res.text()}`);
    const { path } = await res.json();
    const s = settings();
    s.imported.push({ id: compiled.id, path });
    s.disabled = s.disabled.filter(x => x !== compiled.id);
    s.labels = s.labels.filter(x => x.id !== compiled.id);
    s.activeId = compiled.id;
    save();
    await loadAll();
    return compiled;
}

// A built-in cast ships with the extension, so removing it only takes it off this list.
async function hideBuiltin(id) {
    const s = settings();
    if (!s.hidden.includes(id)) s.hidden.push(id);
    s.labels = s.labels.filter(x => x.id !== id);
    s.disabled = s.disabled.filter(x => x !== id);
    if (s.activeId === id) s.activeId = '';
    recentRolls.delete(id);
    lastSent.delete(id);
    lastAttempt.delete(id);
    promptStatus.delete(id);
    save();
    await loadAll();
}

async function removeImported(id) {
    const s = settings();
    const item = s.imported.find(x => x.id === id);
    if (!item) return;
    s.imported = s.imported.filter(x => x.id !== id);
    s.labels = s.labels.filter(x => x.id !== id);
    if (!builtins.has(id)) for (const [key, lock] of Object.entries(s.locks)) if (lock.cast === id) delete s.locks[key];
    if (!builtins.has(id)) {
        s.disabled = s.disabled.filter(x => x !== id);
        if (s.activeId === id) s.activeId = '';
    }
    recentRolls.delete(id);
    lastSent.delete(id);
    lastAttempt.delete(id);
    promptStatus.delete(id);
    save();
    await fetch('/api/files/delete', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ path: item.path }),
    }).catch(() => {});
    await loadAll();
}

function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function show(title, text) {
    const out = document.getElementById('castgen_output');
    document.getElementById('castgen_output_title').textContent = title;
    out.value = text;
    out.closest('.castgen-output').hidden = false;
}

const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
};

function lockedNames(id) {
    return Object.values(settings().locks).filter(l => l.cast === id).map(l => l.name).sort((a, b) => a.localeCompare(b));
}

function drawList() {
    const list = document.getElementById('castgen_list');
    if (!list) return;
    const s = settings();
    const select = document.getElementById('castgen_active');
    const entries = sortedCasts();
    select.replaceChildren();
    if (!casts.has(s.activeId)) {
        select.append(el('option', { value: s.activeId, textContent: s.activeId ? 'Unavailable: ' + s.activeId : 'No casts loaded' }));
    }
    for (const [id, cast] of entries) {
        select.append(el('option', { value: id, textContent: castName(id, cast) + ' (' + id + ')' }));
    }
    select.value = s.activeId;
    select.disabled = busy || !entries.length;
    const alias = document.getElementById('castgen_active_macro');
    alias.hidden = casts.has('active');
    list.replaceChildren();
    if (!casts.size) list.append(el('div', { className: 'castgen-empty', textContent: 'No casts loaded.' }));
    for (const [id, cast] of entries.filter(([id]) => id === s.activeId)) {
        const macro = `{{castdice-${id}}}`;
        const on = el('input', { type: 'checkbox', checked: !s.disabled.includes(id), title: 'Roll this cast' });
        on.addEventListener('change', () => {
            s.disabled = s.disabled.filter(x => x !== id);
            if (!on.checked) s.disabled.push(id);
            save();
            drawStatus();
        });
        const button = (label, icon, fn) => {
            const b = el('div', { className: 'menu_button menu_button_icon', title: label }, el('i', { className: `fa-solid ${icon}` }), el('span', { textContent: label }));
            b.addEventListener('click', () => { if (!busy) fn(); });
            return b;
        };
        const source = cast.source === 'imported' && builtins.has(id) ? 'imported, replaces built-in' : cast.source;
        const name = castName(id, cast);
        const buttons = [
            button('Copy macro', 'fa-copy', async () => {
                try {
                    await navigator.clipboard.writeText(macro);
                    toastr.info(`${macro} copied. It rolls this cast whichever cast is selected.`);
                } catch {
                    toastr.info(`Copy ${macro} into a preset.`);
                }
            }),
            button('Save as', 'fa-copy', () => withAction(async () => {
                const label = window.prompt('Name for the new cast', name + ' (copy)');
                if (!label?.trim()) return;
                const copy = await storeNewCast({ ...cast.json, id: uniqueId(id), name: label.trim() });
                toastr.success(copy.name + ' saved');
            })),
            button('Rename', 'fa-pen', () => {
                const label = window.prompt('Cast display name', name);
                if (!label?.trim()) return;
                s.labels = s.labels.filter(x => x.id !== id);
                s.labels.push({ id, name: label.trim() });
                save();
                drawList();
            }),
            button('Preview', 'fa-dice', () => show(`${name}: preview roll (not sent)`, cast.compiled.render(cryptoRandom, { player: ctx().name1 || 'the player' }, { message: lastPlayerMessage() }))),
            button('Last roll', 'fa-clock-rotate-left', () => show(`${name}: roll diagnostics`, rollReport(id))),
            button('Export', 'fa-file-export', () => download(`${id}.json`, JSON.stringify({ ...cast.json, name }, null, 1))),
        ];
        if (cast.source === 'imported') buttons.push(button('Delete', 'fa-trash-can', () => withAction(async () => {
            if (!window.confirm('Delete the saved cast "' + name + '"?' + (builtins.has(id) ? ' The built-in version will remain.' : ''))) return;
            await removeImported(id);
            toastr.info('Cast removed');
        })));
        else buttons.push(button('Remove', 'fa-trash-can', () => withAction(async () => {
            if (!window.confirm('Remove the built-in cast "' + name + '" from the list? Restore built-in casts brings it back.')) return;
            await hideBuiltin(id);
            toastr.info('Cast removed from the list');
        })));
        list.append(el('div', { className: 'castgen-cast' },
            el('div', { className: 'castgen-head' },
                el('label', { className: 'checkbox_label' }, on, el('b', { textContent: name })),
                el('small', { textContent: source })),
            lockedNames(id).length ? el('div', { className: 'castgen-desc', textContent: 'Locked to: ' + lockedNames(id).join(', ') }) : '',
            cast.compiled.description ? el('div', { className: 'castgen-desc', textContent: cast.compiled.description }) : '',
            el('div', { className: 'castgen-buttons' }, ...buttons)));
    }
    if (hiddenBuiltins.size) {
        const restore = el('div', { className: 'menu_button menu_button_icon', title: 'Put removed built-in casts back on the list' },
            el('i', { className: 'fa-solid fa-rotate-left' }), el('span', { textContent: `Restore built-in casts (${hiddenBuiltins.size})` }));
        restore.addEventListener('click', () => withAction(async () => {
            settings().hidden = [];
            save();
            await loadAll();
        }));
        list.append(el('div', { className: 'castgen-buttons' }, restore));
    }
    for (const msg of errors) list.append(el('div', { className: 'castgen-error', textContent: msg }));
    drawStatus();
    drawLock();
}

// Casts locked to characters, like SillyTavern's persona lock: opening a character or group
// chat with a lock selects its cast; one without a lock keeps whatever is selected.
// locks: { 'char:<avatar file>' | 'group:<id>': { cast: '<cast id>', name: '<display name>' } }
function currentCharacter() {
    const c = ctx();
    if (c.groupId) {
        const g = (c.groups || []).find(x => String(x.id) === String(c.groupId));
        return g ? { key: 'group:' + g.id, name: g.name || 'this group' } : null;
    }
    const ch = c.characterId !== undefined && c.characterId !== null ? c.characters?.[c.characterId] : null;
    return ch?.avatar ? { key: 'char:' + ch.avatar, name: ch.name || ch.avatar } : null;
}

function applyLock() {
    const who = currentCharacter();
    if (!who) return;
    const s = settings();
    const lock = s.locks[who.key];
    if (!lock || !casts.has(lock.cast) || s.activeId === lock.cast) return;
    s.activeId = lock.cast;
    save();
    drawList();
    toastr.info(`${castName(lock.cast, casts.get(lock.cast))} selected for ${who.name}`, 'Cast Generator');
}

function drawLock() {
    const box = document.getElementById('castgen_lock');
    if (!box) return;
    box.replaceChildren();
    const s = settings();
    const who = currentCharacter();
    if (!who) {
        box.append(el('small', { textContent: 'Open a character or group chat to lock a cast to it.' }));
        return;
    }
    if (s.locks[who.key] && s.locks[who.key].name !== who.name) {
        s.locks[who.key].name = who.name;
        save();
    }
    const lock = s.locks[who.key];
    const lockedHere = lock && lock.cast === s.activeId;
    const label = lockedHere ? `Locked to ${who.name}` : `Lock to ${who.name}`;
    const icon = lockedHere ? 'fa-lock' : 'fa-lock-open';
    const title = lockedHere
        ? `Opening ${who.name} selects this cast. Click to unlock.`
        : lock && casts.has(lock.cast)
            ? `${who.name} is locked to ${castName(lock.cast, casts.get(lock.cast))}. Click to lock it to the selected cast instead.`
            : `Select this cast whenever ${who.name} is opened.`;
    const b = el('div', { className: 'menu_button menu_button_icon' + (lockedHere ? ' castgen-locked' : ''), title }, el('i', { className: `fa-solid ${icon}` }), el('span', { textContent: label }));
    b.addEventListener('click', () => {
        if (busy || !casts.has(s.activeId)) return;
        if (lockedHere) delete s.locks[who.key];
        else s.locks[who.key] = { cast: s.activeId, name: who.name };
        save();
        drawList();
    });
    box.append(b);
    if (lock && !lockedHere && casts.has(lock.cast)) {
        box.append(el('small', { textContent: ` ${who.name} is locked to ${castName(lock.cast, casts.get(lock.cast))}.` }));
    }
}

// One line under the dropdown saying whether the dice are reaching the prompt.
function drawStatus() {
    const box = document.getElementById('castgen_status');
    if (!box) return;
    const s = settings();
    const id = s.activeId;
    const p = promptStatus.get(id);
    let text;
    let warn = false;
    if (!s.enabled) [text, warn] = ['Roll dice is off, so every cast macro comes out blank.', true];
    else if (casts.has('active')) [text, warn] = ['A cast uses the ID "active", so {{castdice-active}} rolls that cast. Use each cast\'s own macro instead.', true];
    else if (!casts.has(id)) [text, warn] = [casts.size ? 'Pick a cast above.' : 'Import a cast file to start.', true];
    else if (s.disabled.includes(id)) [text, warn] = ['This cast is switched off by its checkbox below.', true];
    else if (!p) text = 'Ready: the dice roll with your next reply.';
    else {
        const at = new Date(p.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        if (p.match === 'exact match' || p.match === 'whitespace-normalized match') text = `Working: dice went out with the last reply (${at}).`;
        else if (p.match.startsWith('intentionally suppressed')) text = `Working: the last reply (${at}) was a quiet scene with nobody new, so it needed no dice.`;
        else [text, warn] = [`The last reply (${at}) had no dice from this cast. Check that {{castdice-active}} is in a prompt your preset has switched on.`, true];
    }
    box.textContent = text;
    box.classList.toggle('castgen-warn', warn);
}

function drawPanel() {
    const html = `
<div class="castgen-settings">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>Cast Generator</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <label class="checkbox_label" title="Off: every cast macro comes out blank"><input type="checkbox" id="castgen_enabled"> <span>Roll dice</span></label>
      <label for="castgen_active">Active cast</label>
      <select id="castgen_active" class="text_pole" disabled></select>
      <div class="castgen-hint"><small>The selected cast rolls by itself for every reply, wherever <code>{{castdice-active}}</code> is in your preset. There is nothing to click.</small>
        <i class="castgen-copy fa-solid fa-copy" id="castgen_active_macro" role="button" tabindex="0" title="Copy {{castdice-active}} to paste into a preset"></i></div>
      <div class="castgen-status" id="castgen_status"></div>
      <div class="castgen-lock" id="castgen_lock"></div>
      <div id="castgen_list"></div>
      <div class="castgen-buttons">
        <div class="menu_button menu_button_icon" id="castgen_import"><i class="fa-solid fa-file-import"></i><span>Import cast file</span></div>
        <div class="menu_button menu_button_icon" id="castgen_reload"><i class="fa-solid fa-rotate"></i><span>Reload casts</span></div>
        <input type="file" id="castgen_file" accept=".json,application/json" hidden>
      </div>
      <div class="castgen-output" hidden>
        <div class="castgen-head"><b id="castgen_output_title"></b><div class="menu_button menu_button_icon" id="castgen_close"><i class="fa-solid fa-xmark"></i></div></div>
        <textarea id="castgen_output" class="text_pole" rows="14" readonly></textarea>
      </div>
    </div>
  </div>
</div>`;
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    host.insertAdjacentHTML('beforeend', html);
    const s = settings();
    const enabled = document.getElementById('castgen_enabled');
    enabled.checked = s.enabled;
    enabled.addEventListener('change', () => {
        s.enabled = enabled.checked;
        save();
        drawStatus();
    });
    const select = document.getElementById('castgen_active');
    select.addEventListener('change', () => { if (!busy && casts.has(select.value)) selectCast(select.value); });
    const activeMacro = document.getElementById('castgen_active_macro');
    async function copyActive() {
        if (casts.has('active')) return;
        try {
            await navigator.clipboard.writeText('{{castdice-active}}');
            toastr.info('{{castdice-active}} copied');
        } catch {
            toastr.info('Copy {{castdice-active}} into your preset.');
        }
    }
    activeMacro.addEventListener('click', copyActive);
    activeMacro.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copyActive(); } });
    const file = document.getElementById('castgen_file');
    document.getElementById('castgen_import').addEventListener('click', () => { if (!busy) file.click(); });
    file.addEventListener('change', async () => {
        const f = file.files?.[0];
        file.value = '';
        if (!f) return;
        await withAction(async () => {
            const c = await importFile(f);
            toastr.success(`Use {{castdice-${c.id}}} or the active cast macro in a prompt`, `${c.name} imported`);
        });
    });
    document.getElementById('castgen_reload').addEventListener('click', () => withAction(async () => {
        await loadAll();
        toastr.info(`${casts.size} cast${casts.size === 1 ? '' : 's'} loaded`);
    }));
    document.getElementById('castgen_close').addEventListener('click', () => {
        document.querySelector('.castgen-output').hidden = true;
    });
}

jQuery(async () => {
    settings();
    drawPanel();
    try {
        await loadAll();
    } finally {
        busy = false;
        applyLock();
        drawList();
    }
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.GENERATION_STARTED, generationStarted);
    for (const event of [eventTypes.GENERATION_ENDED, eventTypes.GENERATION_STOPPED, eventTypes.CHAT_CHANGED]) {
        if (event) eventSource.on(event, generationFinished);
    }
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, noteSent);
    if (eventTypes.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, () => { applyLock(); drawList(); });
    jQuery(document).on('input', '#experimental_macro_engine', () => setTimeout(registerAll));
});
