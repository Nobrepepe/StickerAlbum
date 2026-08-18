# Sticker Album

A private desktop app that recreates the joy of filling a World Cup–style
sticker album — with original fictional collections — and turns the
collection into a playable two-lane sticker card game. Opening a pack
records a real deposit into your savings account (the app only records the
amount; no bank connection).

**The loop:** confirm savings deposit → open pack → reveal stickers →
collect new copies and duplicates → apply stickers → watch the album fill →
field your characters in the Sticker Game.

Built with **Electron + TypeScript + React** (plain CSS, no framework).
The earlier Python/Flet implementation lives in this repo's history; this
app reads the same data formats and carries all progress forward.

## Run

```bash
npm install
npm run dev
```

| Script | Purpose |
|---|---|
| `npm run dev` | Dev app with hot reload |
| `npm test` | Vitest suite (engine, World Hub consumer, services, UI) |
| `npm run typecheck` | Strict TypeScript over main + renderer |
| `npm run simulate -- --matches 200 --seed 1` | Headless AI-vs-AI balance runner |
| `npm run dist` | Package for Linux (electron-builder) |

## Layout

| Path | Purpose |
|---|---|
| `src/shared/` | Pure TS shared by both processes: catalog/user-state models, money & rarity rules, and the whole `game/` domain (engine, effects, templates, profiles, deck builder, AI, match log, simulation) |
| `src/main/` | Main process: user-state/settings storage (atomic JSON, corrupt-file quarantine), World Hub consumer, pack/album/vice/summary/backup services, typed IPC, `media://` protocol |
| `src/renderer/` | React UI: shell, Home, Collections, Album, Shop + pack reveal, Vice Shop, Settings, Game setup + match board |
| `game_data/` | `sticker_templates.json` (37 mechanical templates + the Blank) and `character_profiles.json` (optional overrides) |
| `tests/ts/` | Vitest suites; `tests/fixtures/worldhub/` holds the World Hub package fixtures |
| `worldhub/application-contract.json` | The authoritative contract this app publishes to World Hub |

## Data

All mutable data lives in Electron's per-user data directory
(`~/.config/Sticker Album` on Linux): `user_state.json` (schema v2 —
inventory keyed by sticker id + style, placements, savings in integer
cents, vice points and offerings), `worldhub-content/` (installed
publications, receipts, rollback state), and `media/` (publication art,
served to the UI through the `media://` protocol).

On first launch the app migrates a legacy `app_data/` + `assets/worldhub/`
tree (the Python app's layout) if one sits next to the executable — file
formats are identical, so this is a plain copy.

## World Hub content

The album is filled by [World Hub](../WorldHub) publications (Package
Protocol 1, Application Contract 1) — one production per collection,
several installable side by side.

- **Install** — Settings → World Hub content → *Install publication ZIP…*
  or *Install from production folder…*; use *Check for updates* after
  republishing. Packages are fully validated in staging (checksums,
  unlisted-file check, safe extraction, semantic rules) before anything
  changes; a rejected package changes nothing.
- **Identity** — a sticker's stable id is `hub:<characterUuid>:<slot>`, so
  renames, art updates, and reordering characters never change ownership.
  Slot rarity keeps the fixed 3/3/2/1/1 pattern.
- **Retirement & rollback** — owned stickers whose characters leave an
  update keep their last retained definition, marked retired; rollback
  restores the prior publication. Only the active and previous
  publications are retained on disk.
- **Progress is app-owned forever** — inventory, placements, savings, and
  vice points survive installs, updates, failed imports, and rollback.
  Settings has progress export/import/reset (`sticker-album-progress`
  format, compatible with the Python app's backups).

## Vice Shop

Only spare copies you explicitly choose are converted into vice points, and
one copy is always protected for the album. Points buy editable
indulgences (name, description, price, quantity).

| Rarity | Points per spare |
|---|---:|
| Common | 1 |
| Uncommon | 1 |
| Rare | 3 |
| Epic | 8 |
| Legendary | 40 |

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
  testing. **Collection Match** uses what you actually own and replaces
  each uncollected slot with a Cost 0 / Strength 0 Blank.
- A character's mechanics come from one Core, one Style and one Signature.
  Explicit assignments live in `game_data/character_profiles.json`;
  everything else derives from the SHA-256 digest of the character's stable
  id (byte-identical to the Python prototype), so every character is
  playable and plays the same way on every machine.
- The same seed with the same squads deals exactly the same match — the
  seed is shown on the setup screen and in the match log. (Seeds are not
  cross-compatible with the Python prototype: the PRNG changed.)
- Drag a sticker onto a lane to place it where you aimed; tapping a card
  and then a lane does the same with a settled position. Right-click any
  card for its rules slip.

The authoritative rules are in
[Sticker_Game_Prototype_Design_v0.1.md](Sticker_Game_Prototype_Design_v0.1.md).
Balance evidence comes from the headless runner:

```bash
npm run simulate -- --matches 200 --seed 1
```
