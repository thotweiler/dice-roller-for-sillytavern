# Cast Generator

Rolls new-character dice for SillyTavern in JavaScript instead of with `{{random}}` macros in a
preset. Each cast file becomes one macro, `{{castdice-<id>}}`, that writes a fresh dice block every
time SillyTavern builds the prompt, and `{{castdice-active}}` rolls whichever cast is selected.
A cast can be anything: a university, a city, a ship's crew, a fantasy kingdom. Keep one cast per
setting and switch between them in the panel.

## Install

1. In SillyTavern, open Extensions → Install extension and paste this repository's URL
   (or copy this folder into `SillyTavern/data/default-user/extensions/`).
2. Reload SillyTavern. "Cast Generator" appears in the Extensions panel.
3. **Import cast file** for each cast you use, pick one under **Active cast**, and put
   `{{castdice-active}}` in your preset where the dice should go.

The extension ships with no casts of its own. A cast you import is saved in SillyTavern's user
files and stays until you delete it.

## Panel

- **Roll dice**: off makes every cast macro come out blank.
- **Active cast** selects a saved cast. The selection is remembered in SillyTavern settings.
- `{{castdice-active}}` rolls the selected cast by itself every time SillyTavern builds a prompt. Put it in your preset once; switching casts, switching presets and restarting SillyTavern need nothing else. The copy icon beside it only copies the macro.
- The status line under the dropdown says whether the dice went out with the last reply, whether that reply was a quiet scene that needed none, or whether the prompt had no dice from the selected cast (usually a preset without the macro, or with its prompt switched off).
- **Lock to <character>** ties the selected cast to the character or group chat that's open, the way SillyTavern locks a persona to a character: opening that character again selects its cast by itself, and a character without a lock keeps whatever is selected. Click it again to unlock; locking a character to another cast replaces its old lock. A cast's card lists the characters locked to it, and deleting an imported cast drops its locks.
- **Copy macro** copies the selected cast's own `{{castdice-<id>}}` macro, which rolls that cast whichever one is selected.
- The checkbox by the cast's name turns that one cast off.
- **Import cast file** saves a cast and selects it. If the ID is already taken, a numbered ID is assigned instead of overwriting the saved cast.
- **Save as** duplicates the selected cast under a new name and ID.
- **Rename** changes its display name without changing the macro ID.
- **Preview** rolls once and shows it. Nothing is sent.
- **Last roll** shows the dice that went out with the last reply.
- **Export** saves the cast file.
- **Delete** removes an imported cast after confirmation.
- **Reload casts** rereads the files after you edit them.

### Built-in casts

A cast listed in `casts/index.json` loads for everyone who installs this copy of the extension.
The list is empty here. A built-in cast can be taken off the list with **Remove**, and
**Restore built-in casts** brings removed ones back. An imported cast with the same ID as a
built-in one replaces it.

## Cast files

```json
{
  "format": "cast-generator/1",
  "id": "my-setting",
  "name": "My Setting",
  "description": "What this cast rolls.",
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
- `body`: sizes worked out from a rolled weight. `weight` names the generator that rolls it.
  The box (height x width x length) holds `weight / density` cubic feet. `width` and `length`
  are each divided by height, either one number or `[[weight, value], ...]` points with a smooth
  line between them. `vary` lets each body differ by up to that fraction. `parts` are fractions of
  height (paw, head). `"like": "otherBody"` copies another body's rules, so several share one set.
  `"source": "someList"` takes a ready-made size line from a list instead of working one out.
  `fits` adds how the body compares to the player, measured against `player.height` at the top
  of the cast file, with `{player}` filled in from your persona's name. Each part has a `takes`:
  `reach` (where he comes up to), `into` (a crack, armpit or fupa: how far in he goes, by its
  `depth`, plus "all of him lengthwise" when its `length` is longer than he is), `mouth`, `hole`,
  `cover` (hands, footpaws, balls), `cock` (its `length` and `thickness`), or `gas`, `liquid`
  and `solid` for what comes out, sized by `per`: the liters a 155 lb body puts out at once,
  scaled by the body's weight. Sizes are fractions of the body's height, width or length; give
  more than one to add them together (`{"height": 0.36, "width": 0.15}`), for something like how
  much of the player a sitter covers, which grows with both.

`"unique": "line"` keeps a list from repeating within one line (1st, 2nd and 3rd differ) and
`"unique": "render"` keeps it from repeating anywhere in the block (names). When a list is shorter
than the line, it starts over.

Weights are relative: an item at 10 comes up twice as often as one at 5.

### Body shapes and "next to" lists

A `body` generator works sizes out from a rolled weight. Its settings sit in the generator itself:

- `density`: pounds per cubic foot of the height x width x length box. Lower it to make everyone
  bigger for the same weight.
- `width`: width divided by height, one number or `[[weight, value], ...]` points with a smooth
  line between them. Higher means more of the weight goes into width instead of height.
- `length`: length divided by height.
- `vary`: how far one body can differ from those (0.08 = 8%).
- `parts`: paw and head as fractions of height.
- `fits`: the "next to" list, worked out against `player.height` (and `player.weight`, if set)
  at the top of the cast: where the player comes up to on him, what of the player each part takes
  in, and how big what comes out of him is against the player. Raise a part's number and it comes
  out bigger against the player at the same body size.

`ladders` at the top of a cast file replace the built-in comparison wording, one list of
`[threshold, text]` rungs per comparison, so a cast can word its comparisons its own way and
extend them past the built-in top rungs. A `fits` part can also name a ladder of its own with `"ladder"`, so one
body part can get several comparisons (a hand that covers his head, and what one hand closes
around), each on its own rungs.

### Rolling once per row, and switching on it

A generator with `"once": "line"` is rolled once per row: every place the same row refers to it
gets the same value, so other generators can depend on it. A `switch` generator picks a template
by what another generator rolled, trying `cases` (`[pattern, template]` pairs, patterns matched
case-insensitively) in order and falling back to `default`:

```json
"standingAge": {"type": "list", "once": "line", "items": ["freshman, age 21", "5th-year doctoral student, age 31"]},
"feralWeight": {"type": "switch", "on": "standingAge",
  "cases": [["^(?:5th|6th)-year doctoral", "{gradFeralWeight}"]], "default": "{undergradFeralWeight}"}
```

A body rolled from `feralWeight` then always fits the standing the same row shows. Requests still
steer the `once` generator, since the first roll in a row is made with the request applied.

## People your message asks for

Every time a reply is generated, the extension reads your latest message first. A cast with a
`requests` section turns the people the message asks for ("a feral bear", "four bears", "my
roommate is a 25 year old samoyed") into Requested rows, rolled with what you said already in
them. Everything else on the row is rolled as usual, so swiping rolls a different bear. What it
doesn't recognize ("punk rocker") is left for the narrator to add from your message.

It reads words, not meaning, so it can't tell a new bear from one already in the story; a row
nobody uses just goes unused. A sentence that opens on "he's", "she's" or "they're" and goes
straight to what someone is ("One of my roommates is already here. He's an anthro canine, a
freshman.") describes the person just brought up, so it fills in that request instead of adding
a second one. So does a bare descriptor sentence that trails on after a comma ("Anthro canine,
freshman, age 21-24." or "a freshman between ages 21 and 24, totally naked and sweaty"). Naming
someone again does too: a definite mention ("the horse", "that feral", "the big sweaty wolf") or a
"he's a …" sentence whose species and form fit someone the same message already asked for
("I lost a bet to a feral Shire horse.* *The horse is a junior majoring in Spellcraft.") describes
him, and a plural one ("the wolves") describes the group just brought up. A species or form that
doesn't fit, or "the other wolf", is someone new. A mention that says nothing about the person ("Someone
notices…", "the newcomer needs a card") asks for no row of its own, since a row with every roll
left open is what the ordinary rows are for. A sentence ends at its punctuation even when
closing asterisks or quotes follow it. Species names and category words come from the species table and
category lists. `forms`, `tiers`, `people`, `fields` and `self` (patterns for mentions to skip)
can be added to.

`requests.rows` holds one row template per tier, named however the setting needs
(`{"student": "...", "professor": "..."}`, `{"crew": "..."}`, `{"townsfolk": "...", "noble": "..."}`).
Tier words in `requests.tiers` pick a tier; otherwise `tierRoll` rolls one, or the first tier in
`rows` is used.


## Closed-vocabulary requests (1.6.0)

Casts opt in through `requests.tagFields`. Each key names an existing list or choose
generator. A pattern is a regular expression whose first capture contains the requested
text. Exact whole table entries and configured aliases are matched case-insensitively.
Aliases must point to actual entries in that generator. For example:

```json
{
  "tagFields": {
    "temperament": {
      "mode": "append",
      "patterns": ["\\btemperament:\\s*([^.!?;]+)", "\\bhe has\\s+([^.!?;]+)"],
      "aliases": {"anger issues": "hot-tempered"}
    },
    "major": {
      "mode": "replace",
      "patterns": ["\\b(?:studies|major:)\\s+([^.!?;]+)"]
    }
  }
}
```

Add this inside the cast's existing requests section. The values in the example must
exist in the corresponding tables. Append mode retains the full normal draw count
and then appends distinct requested values. Requested entries and their exclusive
alternatives are removed from the random candidate pool. The engine checks whether
each draw leaves enough compatible choices to fill the remaining slots. Repeating
the same request does not create a duplicate. Conflicting explicit requests use the
last distinct requested value. If the pool is too small, return the largest compatible
set instead of looping; choose generators report the shortfall in the console.
Replace mode substitutes a single list value. Existing species, form, age and fixed
field handling stays in place. Old casts without tagFields retain their prior behavior.

This is deterministic text matching, not an AI semantic classifier. Use explicit
field labels or add aliases for wording that is not already represented. Unknown
wording never creates a new tag. The request parser still cannot distinguish every
reference to an existing person, negation, or conditional future arrival from a new
character request. Narrators should use only rows that correspond to actual arrivals
and copy the final returned tag lists without adding invented tags.

## Optional cast features

- `adaptiveDice` (`version: 1`): reads `Encounter pool: quiet` or `open` from the last `<state>`
  block. A quiet scene with no request sends no dice; an open one sends `openLayout`, a smaller
  pool. A message about an arrival, a scene change, an introduction or new people sends the full
  pool anyway. `fullPattern` adds a setting's own words to that list as a regular expression,
  matched case-insensitively (a place name, `waygate|portal`, `new roommate`). `requestedLayout`
  sends only the Requested rows when the message asks for someone.
- `rowResolution`: resolves rolled personality keywords into each row after it is drawn.
  `speciesTraits` lists keywords per species; `supernaturalTraits` and `supernaturalFields`
  (the labels of fields that carry a supernatural payload over a base species, `Hellhound` and
  `Cosmic cat` unless the cast names its own) layer a second nature over the first; `rankUp`
  adds a recalculation block when `trigger` matches the message, under `heading` if the cast
  gives one; `academic` collapses standing, age and field alternatives for requested rows.
- `geometry` (`version: 1` or `2`): adds standing landmark heights to rows that match
  `rowPattern` (Requested, Student and Faculty rows unless the cast gives its own) and fills
  `{{castgeometry}}` from the last state block. `version: 0` or no `geometry` turns both off.

## Tests

`node --test tests/request-regression.test.mjs` runs the regression tests.
`CAST_FILE=/path/to/cast.json node --test tests/request-regression.test.mjs` also checks a cast file of your own.
