# Sticker Album

A private desktop app that recreates the joy of filling a World Cup–style
sticker album — with original fictional collections. Opening a pack records a
real deposit into your savings account (the app only records the amount; no
bank connection).

**The loop:** confirm savings deposit → open pack → reveal stickers → collect
new copies and duplicates → manually apply stickers → watch the album fill.

## Vice Shop

Only spare copies you explicitly choose are converted into vice points, and
one copy is always protected for the album. Open a sticker's inspection
dialog, choose **Vice Conversion**, and enter how many spares to convert.

| Rarity | Points per spare |
|---|---:|
| Common | 1 |
| Uncommon | 1 |
| Rare | 3 |
| Epic | 8 |
| Legendary | 40 |

The Vice Shop stores editable indulgences with a name, description, point
price, and available quantity. Claiming deducts the price and reduces the
quantity by one. Points and offerings are part of progress backups and resets.

## Run

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python main.py
```

Built with Python + [Flet](https://flet.dev) 0.28 (desktop, Linux-friendly,
packageable for other platforms later).

## Tests

```bash
.venv/bin/python -m pytest tests/
```

## Layout

| Path | Purpose |
|---|---|
| `data/` | Static catalog: `collections.json`, `characters.json`, `stickers.json`, `packs.json`; plus `drafts.json` for Creator drafts |
| `app_data/user_state.json` | Mutable progress: inventory, placements, favorite, savings, vice points and offerings (created on first run, saved atomically) |
| `app_data/settings.json` | App settings: Creator screen toggle (off by default) |
| `assets/` | Optional artwork (see `assets/README.txt`); anything missing renders as a styled placeholder |
| `models/` | Frozen dataclasses + centralized rarity/selector/money rules |
| `repositories/` | JSON loading and user-state persistence (no UI code) |
| `services/` | Pack opening (injectable RNG), album placement rules, home summaries |
| `views/`, `components/` | Flet screens and reusable controls |
| `game/` | Sticker Game domain: templates, profiles, deck building, engine, abilities, AI, match log (no Flet) |
| `game_data/` | `sticker_templates.json` (the 37 mechanical templates + the Blank) and `character_profiles.json` (optional profile overrides) |
| `seed.py` | Deterministic demo catalog generator (only runs when `data/` is empty; `python seed.py --force` regenerates) |

## Sticker Game (prototype v0.1)

The **Play** tab turns the collection into a small offline match. It is
additive: matches award nothing and change nothing — no sticker, placement,
saving, vice point or catalog record is ever touched by a match.

Each side fields three characters: a left starter, a right starter, and a
reserve. The two starters' twenty stickers become one shared deck and hand;
sticking a sticker into a lane adds its Strength, and after **every**
individual turn each open lane's stronger side deals the full Power
difference to the opposing character. Win both lanes to win; split them and
the reserves settle it in a fresh central lane.

- **Sandbox Match** treats every slot as owned — for rules and balance
  testing. **Collection Match** uses what you actually own and replaces each
  uncollected slot with a Cost 0 / Strength 0 Blank.
- A character's mechanics come from one Core, one Style and one Signature.
  Explicit assignments can be written into `game_data/character_profiles.json`;
  everything else derives from the SHA-256 digest of the character's stable id,
  so every character is playable and plays the same way on every machine.
- Foil is cosmetic only, and the same seed with the same squads deals exactly
  the same match — the seed is shown on the setup screen and in the match log.
- Drag a sticker onto a lane to place it where you aimed; clicking a card and
  then a lane does the same with a settled position.

Balance evidence comes from the headless runner, which plays AI-vs-AI matches
with no UI and no app data:

```bash
.venv/bin/python -m game.simulate --matches 200 --seed 1
```

## Settings, backups, and resets

The **Settings** screen exports/imports/resets playthrough progress and holds
the optional Creator screen toggle (off by default). The **Creator** screen has
matching backup/restore/reset actions for the catalog itself. Catalog backups
are self-contained: collections, characters, stickers, packs, drafts, album
covers, pack/sticker/character artwork, sticker masks, and referenced authored
media are embedded in the JSON export and restored into `assets/`. Playthrough
progress is separate. Both resets ask for confirmation; catalog reset still
leaves packs and asset files untouched.

## Adding a collection

Use the **Creator** screen (enable it in Settings): pick a unique
three-letter code, name the collection, then fill in its 10 characters and
their 10 stickers each (3× common, 3× uncommon, 2× rare,
1× epic, and 1× legendary by slot). Cover, portrait,
and sticker images can be imported from disk at any point. Incomplete
collections stay as drafts, visible only in the Creator; once every character
has a name and 10 named stickers, the Publish button moves it into the
catalog.

After publishing, open a collection's **Hot-edit** screen and switch to
**Packs** to create its packs, import 16:9 pack art, set the price and foil
chance, and choose how many stickers of each rarity it contains. The Creator
only shows packs whose pools and explicit sticker references all belong to
that collection.

Cross-collection packs stay outside the Creator and are added by hand in
`data/packs.json`. Legacy distributions use
`pool` (a collection or character ID), `value`, and `quantity`. Custom
distributions use weighted `pools`, `rarity_weights`, and `quantity`; optional
`include` and `exclude` sticker-ID lists provide exact control. See the
example below. Prices are integer cents (`2500` → `R$ 25,00`).

```json
{
  "quantity": 5,
  "pools": [
    {"pool": "MRC", "weight": 0.6},
    {"pool": "MGA", "weight": 0.4}
  ],
  "rarity_weights": {
    "rare": 0.7,
    "epic": 0.25,
    "legendary": 0.05
  },
  "exclude": ["MRC_099"]
}
```

Published collections can be edited again in two ways (both need the
Creator enabled, via icons on the collection card):

- **Hot-edit** (pencil): edits the live collection in place — names,
  descriptions, flavor text, cover/tile/card/sticker images, and sounds.
  Structure and rarities are fixed, every name must stay filled in, and
  your progress is untouched.
- **Revert to draft**: turns it back into a fully pre-filled draft for
  structural rework. The collection leaves play, so its progress (owned
  copies and placements) is erased after a confirmation — savings records
  are kept.

Hand-editing the catalog files also still works — follow the existing shape,
and never rename published sticker `id`s like `HGT_042` (saved user state
references them).

## World Hub content

Sticker Album can consume [World Hub](../WorldHub) publications (Package
Protocol 1, Application Contract 1) — one production per collection, several
installable side by side. The authoritative contract lives at
`worldhub/application-contract.json`.

- **Install** — Settings → World Hub content → *Install publication ZIP…* or
  *Install from production folder…* (the folder containing `current.json`;
  use *Check for updates* after republishing). Packages are fully validated
  in staging before anything changes; a rejected package changes nothing.
- **Identity** — a sticker's stable id is `hub:<characterUuid>:<slot>`, so
  renames, art updates, and reordering characters never change ownership.
  Slot rarity keeps the album's fixed 3/3/2/1/1 pattern.
- **Art** — stickers are square (`square`), a character brings a 16:9
  `tile_16x9` for the home page and collection list and a 9:16
  `full_body_9x16` for the favorite and the selected character, and a
  collection brings a 16:9 `tile_16x9` cover. Recipe names are read from
  each package's own embedded contract, so renaming one in World Hub needs
  no code change here. An installed production always wins over the local
  `assets/portraits/…` files, which remain the fallback for the Creator.
- **Retirement** — owned stickers whose characters leave an update keep their
  last retained definition and media, marked retired; unowned ones simply
  leave the catalog. Rollback restores the prior publication's presentation.
- **Legacy Creator** — Creator data is never touched. In Hub mode the Creator
  screen leaves the navigation; removing all installed publications returns
  the app to the legacy catalog. A one-time explicit mapping
  (`worldhub.consumer_service.apply_legacy_sticker_mapping`) migrates
  ownership from legacy sticker ids to Hub ids, with a state backup first —
  ambiguous mappings are never guessed.
- **App-owned forever** — inventory, placements, savings, vice points, and
  settings live in `app_data/` and survive installs, updates, failed imports,
  and rollback. Progress backups additionally record publication provenance
  through `app_data/worldhub-content/<productionId>/receipts/`.
