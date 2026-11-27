// Cast Generator for SillyTavern.
// Each cast file becomes a macro, {{castdice-<id>}}, that rolls a fresh dice block every time
// SillyTavern fills in the prompt. Put the macro where the preset's old dice pool was.
import { compileCast, cryptoRandom } from './generator.js';

const MODULE = 'castGenerator';
const BASE = new URL('.', import.meta.url);
const DEFAULTS = { enabled: true, disabled: [], imported: [] };

/** id -> { compiled, json, source: 'built-in' | 'imported', file?, path?, error? } */
const casts = new Map();
const builtins = new Map();
const errors = [];
// SillyTavern fills in a prompt more than once per reply (token counts, dry runs), so every fill rolls.
// Keep the recent rolls and record whichever one actually went out with the request.
const recentRolls = new Map();
const lastSent = new Map();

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

function roll(id) {
    const s = settings();
    const cast = casts.get(id);
    if (!s.enabled || s.disabled.includes(id) || !cast) return '';
    try {
        const text = cast.compiled.render(cryptoRandom, { player: ctx().name1 || 'the player' }, { message: lastPlayerMessage() });
        const list = recentRolls.get(id) ?? [];
        list.push(text);
        if (list.length > 12) list.shift();
        recentRolls.set(id, list);
        return text;
    } catch (e) {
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

function noteSent({ chat, dryRun }) {
    if (dryRun || !Array.isArray(chat)) return;
    const text = chat.map(m => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map(p => p?.text ?? '').join('\n') : '')).join('\n');
    for (const [id, list] of recentRolls) {
        const sent = [...list].reverse().find(r => r && text.includes(r));
        if (sent) lastSent.set(id, sent);
    }
}

function registerAll() {
    for (const id of casts.keys()) registerMacro(id);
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
    errors.length = 0;
    let files = [];
    try {
        files = await fetchJson(new URL('casts/index.json', BASE));
    } catch (e) {
        errors.push(`casts/index.json: ${e.message}`);
    }
    for (const file of files) {
        try {
            addCast(await fetchJson(new URL(`casts/${file}`, BASE)), { source: 'built-in', file });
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
        if (!casts.has(id)) unregisterMacro(id);
    }
    drawList();
}

function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

async function importFile(file) {
    const text = await file.text();
    let json;
    try {
        json = JSON.parse(text);
    } catch (e) {
        throw new Error(`Not valid JSON: ${e.message}`);
    }
    const compiled = compileCast(json); // check it before storing anything
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ name: `castgen-${compiled.id}.json`, data: toBase64(JSON.stringify(json)) }),
    });
    if (!res.ok) throw new Error(`Upload failed: ${await res.text()}`);
    const { path } = await res.json();
    const s = settings();
    s.imported = s.imported.filter(x => x.id !== compiled.id);
    s.imported.push({ id: compiled.id, path });
    save();
    await loadAll();
    return compiled;
}

async function removeImported(id) {
    const s = settings();
    const item = s.imported.find(x => x.id === id);
    if (!item) return;
    s.imported = s.imported.filter(x => x.id !== id);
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

function drawList() {
    const list = document.getElementById('castgen_list');
    if (!list) return;
    const s = settings();
    list.replaceChildren();
    if (!casts.size) list.append(el('div', { className: 'castgen-empty', textContent: 'No casts loaded.' }));
    for (const [id, cast] of [...casts].sort((a, b) => a[1].compiled.name.localeCompare(b[1].compiled.name))) {
        const macro = `{{castdice-${id}}}`;
        const on = el('input', { type: 'checkbox', checked: !s.disabled.includes(id), title: 'Roll this cast' });
        on.addEventListener('change', () => {
            s.disabled = s.disabled.filter(x => x !== id);
            if (!on.checked) s.disabled.push(id);
            save();
        });
        const code = el('code', { className: 'castgen-macro', textContent: macro, title: 'Copy' });
        code.addEventListener('click', async () => {
            await navigator.clipboard?.writeText(macro);
            toastr.info(`${macro} copied`);
        });
        const button = (label, icon, fn) => {
            const b = el('div', { className: 'menu_button menu_button_icon', title: label }, el('i', { className: `fa-solid ${icon}` }), el('span', { textContent: label }));
            b.addEventListener('click', fn);
            return b;
        };
        const source = cast.source === 'imported' && builtins.has(id) ? 'imported, replaces built-in' : cast.source;
        const buttons = [
            button('Preview', 'fa-dice', () => show(`${cast.compiled.name}: preview roll (not sent)`, cast.compiled.render(cryptoRandom, { player: ctx().name1 || 'the player' }, { message: lastPlayerMessage() }))),
            button('Last roll', 'fa-clock-rotate-left', () => show(`${cast.compiled.name}: dice sent with the last reply`, lastSent.get(id) ?? 'Nothing sent yet this session.')),
            button('Export', 'fa-file-export', () => download(`${id}.json`, JSON.stringify(cast.json, null, 1))),
        ];
        if (cast.source === 'imported') buttons.push(button('Remove', 'fa-trash-can', () => removeImported(id)));
        list.append(el('div', { className: 'castgen-cast' },
            el('div', { className: 'castgen-head' },
                el('label', { className: 'checkbox_label' }, on, el('b', { textContent: cast.compiled.name })),
                el('small', { textContent: source })),
            code,
            cast.compiled.description ? el('div', { className: 'castgen-desc', textContent: cast.compiled.description }) : '',
            el('div', { className: 'castgen-buttons' }, ...buttons)));
    }
    for (const msg of errors) list.append(el('div', { className: 'castgen-error', textContent: msg }));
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
    });
    const file = document.getElementById('castgen_file');
    document.getElementById('castgen_import').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
        const f = file.files?.[0];
        file.value = '';
        if (!f) return;
        try {
            const c = await importFile(f);
            toastr.success(`Use {{castdice-${c.id}}} in a prompt`, `${c.name} imported`);
        } catch (e) {
            toastr.error(e.message, 'Cast file not imported');
        }
    });
    document.getElementById('castgen_reload').addEventListener('click', async () => {
        await loadAll();
        toastr.info(`${casts.size} cast${casts.size === 1 ? '' : 's'} loaded`);
    });
    document.getElementById('castgen_close').addEventListener('click', () => {
        document.querySelector('.castgen-output').hidden = true;
    });
}

jQuery(async () => {
    settings();
    drawPanel();
    await loadAll();
    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.GENERATION_STARTED, registerAll);
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, noteSent);
    jQuery(document).on('input', '#experimental_macro_engine', () => setTimeout(registerAll));
});
