# Cast Generator

Rolls the new-character dice in JavaScript instead of with `{{random}}` macros in the preset.
Each cast file becomes one macro, `{{castdice-<id>}}`, that writes a fresh dice block every
time SillyTavern builds the prompt. The Millennium University cast writes the same
`[DICE FOR THIS REPLY]` block the v15 preset's dice pool did, line for line.

## Install

1. Copy this `cast-generator` folder into `SillyTavern/data/default-user/extensions/`
   (or into `SillyTavern/public/scripts/extensions/third-party/` to give it to every user).
2. Reload SillyTavern. "Cast Generator" appears in the Extensions panel.
3. Import `Narrator 31 - Millennium University - v16.json` as a chat-completion preset. It is v15
   with the dice pool's content replaced by `{{castdice-millennium}}`; nothing else changed.

## Panel

- **Roll dice**: off makes every cast macro come out blank.
- The checkbox by each cast turns that one cast off.
- **Preview** rolls once and shows it. Nothing is sent.
- **Last roll** shows the dice that went out with the last reply.
- **Export** saves the cast file.
- **Import cast file** adds a cast without touching the extension folder. It is stored in
  SillyTavern's user files, and replaces a built-in cast with the same id.
- **Reload casts** rereads the files after you edit them.

## Cast files

Built-in casts live in `casts/` and are listed in `casts/index.json`.

```json
{
  "format": "cast-generator/1",
  "id": "millennium",
  "name": "Millennium University",
  "layout": [ "...lines of the block..." ],
  "generators": { "...named rolls..." }
}
```

`layout` is the block, one entry per line. A text entry is written as-is, with `{name}` replaced
by a roll of that generator. A repeat entry writes several items on one line:

```json
{ "repeat": 3, "prefix": "Dog breed: ", "item": "{ordinal}: {catDogBreed}", "join": " | " }
```

Inside a repeat, `{i}` is 1, 2, 3 and `{ordinal}` is 1st, 2nd, 3rd. `{{double braces}}` are left
for SillyTavern, so its own macros still work in a cast.

Generator types:

- `list`: one item. `items` is a list (all equal) or an object of weights,
  e.g. `{"student": 5, "professor": 1}`. With `"template": true` an item can roll other
  generators, e.g. `"{hellhoundBase} hellhound"`.
- `range`: a whole number from `from` to `to`, optionally in steps of `step`.
- `choose`: `count` different items, joined `a, b and c` with `"join": "and"`. `exclusive` lists
  groups that never come up together. `suffix` adds text to particular items, and can roll,
  e.g. `" at {hyperTimes} times their weight a day"`.
- `species`: `items` maps each species to a weight per form, e.g. `{"anthro": 11, "feral": 11}`;
  the result is `{form} {species}`. `expand` rolls a base for species that need one.

`"unique": "line"` keeps a list from repeating within one line (1st, 2nd and 3rd differ) and
`"unique": "render"` keeps it from repeating anywhere in the block (names). When a list is shorter
than the line, it starts over.

Weights are relative: an item at 10 comes up twice as often as one at 5.
