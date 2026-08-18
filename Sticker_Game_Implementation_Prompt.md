# Prompt: Implement Sticker Game Prototype v0.1

Implement the attached **Sticker Game Prototype Design v0.1** in the current StickerAlbum codebase.

The design document is authoritative. Do not substitute rules from another card game, the abandoned CCG, or generic TCG conventions. If an implementation detail is genuinely impossible in Flet 0.28.3, preserve the game rule and tactile intent using the smallest practical alternative, document the deviation, and do not expand scope.

## Repository baseline

- Repository: `Nobrepepe/StickerAlbum`
- Required baseline: branch `review/worldhub-integration`
- Known reviewed head: `00307dc8f9af0c701ccf8ea4428665196fb60443`
- Do not base this work on the stale July `main` branch.
- Before editing, inspect the current branch, HEAD, worktree status, repository instructions, and existing tests.
- Preserve all user changes and unrelated files. Do not use destructive Git commands.
- The reviewed integration branch had 123 passing tests; treat existing behavior as regression-protected.

## Product boundary

Add Sticker Game as a self-contained mode. Do not rewrite the album, World Hub installer, Creator, packs, savings deposits, Vice Shop, backup/restore, inventory, placement, foil, or publication systems.

The prototype has no rewards, progression, energy timer, daily systems, online features, ranks, or persistent match history. Match play must not mutate sticker inventory, album placements, savings, vice points, publications, or catalog data.

Do not modify `worldhub/application-contract.json` in this implementation. Profile assignment is local prototype data with deterministic fallback.

## Required architecture

Create a pure, deterministic game domain that does not import Flet. A suggested structure is:

```text
game/
  __init__.py
  models.py
  templates.py
  profiles.py
  deck_builder.py
  engine.py
  ai.py
  logging.py
game_data/
  sticker_templates.json
  character_profiles.json
views/
  game_setup_view.py
  game_match_view.py
tests/
  test_game_templates.py
  test_game_profiles.py
  test_game_decks.py
  test_game_engine.py
  test_game_abilities.py
  test_game_ai.py
  test_game_integration.py
```

Adjust filenames when the existing architecture strongly suggests a better fit, but maintain these boundaries:

- Domain models contain no UI controls.
- The engine owns all state transitions and legality.
- UI sends explicit commands and renders returned state/events.
- AI uses the same legal-action and simulation APIs as the player.
- Catalog/inventory adapters translate existing repositories into game card instances.
- Template and profile data are declarative and validated at load.
- Inject `random.Random` or a seed; do not use ambient global randomness.
- Never put rules logic inside click or drag callbacks.

Prefer immutable/frozen definitions and explicit mutable match state or state-copy simulation. Make match simulation safe: AI consideration must never mutate the live match.

## Integrate with the existing app

Add a `Play` tab to the existing AppShell navigation. It opens a setup screen rather than immediately starting a match.

Use the current `AppContext` repositories:

- `ctx.collections`
- `ctx.characters`
- `ctx.stickers`
- `ctx.state`
- `ctx.hub_mode`
- `ctx.retired_character_ids`

Do not duplicate the catalog or inventory in a new save format. Build transient card instances from the existing stable character/sticker IDs.

Only active, non-retired characters appear in squad selection. Characters must have exactly ten available sticker slots to be selectable; report malformed content clearly rather than crashing.

## Character profiles

Load explicit overrides from `game_data/character_profiles.json`:

```json
{
  "profiles": {}
}
```

An override maps a stable character ID to one `core`, one `style`, and one `signature`. Validate identifiers and ignore no error silently.

For every active character without an override, derive a stable fallback from SHA-256 of the complete stable character ID. Select from fixed v0.1 ordered lists:

```text
cores: powerhouse, guardian, disruptor, tactician
styles: aggressive, patient, efficient
signatures: overwhelming_finish, grand_shelter, total_disruption, master_reposition
```

Use this exact selection algorithm:

```python
digest = hashlib.sha256(character_id.encode("utf-8")).digest()
core_index = int.from_bytes(digest[0:8], "big") % 4
style_index = int.from_bytes(digest[8:16], "big") % 3
signature_index = int.from_bytes(digest[16:24], "big") % 4
```

The fallback must be identical across restarts and machines. Python's randomized built-in `hash()` is forbidden. Explicit overrides win.

Display the resolved Core, Style, and Signature in squad selection and match inspection.

## Templates and slot mapping

Represent the exact 37 mechanical templates and Blank from the design document in validated declarative data. Do not duplicate mechanics separately for each character.

Slot mapping is fixed:

```text
1 common    -> Core 1
2 common    -> Core 2
3 common    -> Style 1
4 uncommon  -> Core 3
5 uncommon  -> Core 4
6 uncommon  -> Style 2
7 rare      -> Core 5
8 rare      -> Style 3
9 epic      -> Core 6
10 legendary -> Signature
```

The existing sticker object supplies stable ID, unique name, art, flavor, sound, ownership, and style. The template supplies Cost, printed Strength, rules text, effect specification, and mechanical source.

The Blank is Cost 0, Strength 0, has no ability, uses generic paper art, and does not reveal unowned unique sticker information.

Validate at startup/test time:

- Every Core has six cards.
- Every Style has three cards.
- Every Signature has one card.
- Every template ID is unique.
- Costs and Strength are nonnegative integers.
- Effect operations and target schemas are recognized.
- Slot rarity continues to match the existing fixed rarity pattern.

## Ownership and match modes

Implement both:

**Sandbox Match**

- Treat all selected stickers as available.
- Use the full unique presentation.

**Collection Match**

- Player owns a sticker when `ctx.state.total_owned(sticker_id) >= 1`.
- One copy creates one card; duplicates never create additional cards.
- Replace each unowned player slot with a Blank.
- AI receives complete decks in v0.1.
- Foil is cosmetic only. Prefer foil presentation when the player owns a foil copy; otherwise normal.

Do not consume or modify inventory when a card is played or peeled.

## Setup UI

Create a clear setup screen that lets the user:

- Choose Sandbox or Collection Match.
- Choose three distinct player characters.
- Assign left starter, right starter, and reserve explicitly.
- Choose and assign three distinct AI characters.
- Permit the same character on opposite sides.
- See each character's resolved Core, Style, Signature, collection/world, and Collection Match completion count.
- Optionally supply/reuse a numeric seed; generate and display one when omitted.
- Start only when both squads are valid.

The first version is a testing tool, so choosing the AI team is intentional. Do not add random opponent progression or campaign structure.

## Match engine rules

Implement the attached design exactly, including:

- Two opening lanes.
- Two starter decks combined into one twenty-card deck and shared hand.
- Separate reserve deck.
- Five-card starting hands.
- Automatic one-time full redraw when the opening hand contains no nonblank Cost 1-or-less card.
- Maximum hand size 7.
- Player takes the first turn.
- Individual alternating turns, never simultaneous hidden reveal.
- One sticker or pass per turn.
- A sticker can be played into either open lane regardless of originating character.
- Adhesive equals personal turn number, capped at 6, and refills every turn.
- No normal draw on personal turn 1; draw one at the start of later turns.
- Unspent Adhesive is not banked.
- Passing remains legal and resolves all open lanes.
- After each individual turn, both open lanes compare accumulated Power and deal the full difference.
- Shield absorbs damage before Health.
- Damage from every open lane is applied before overall outcome evaluation.
- Closed lanes remain visible but inert and untargetable.
- Cards from a defeated starter remain in hand/deck and can support the remaining lane.
- Opening score table and stalemate rules from the design.
- Fresh central-lane sudden death with reserve decks, full 30 Health, five-card hands, Adhesive starting at 3, and player first.
- Exact sudden-death stalemate may produce a drawn match in v0.1.

Expose a small command API such as:

```python
start_match(setup, rng) -> MatchState
legal_actions(state) -> tuple[Action, ...]
play_card(state, card_instance_id, lane_id, targets=(), cosmetic_drop=None) -> tuple[MatchState, tuple[GameEvent, ...]]
pass_turn(state) -> tuple[MatchState, tuple[GameEvent, ...]]
```

The exact API may differ, but every mutation must be validated by the engine and produce ordered events suitable for animation and logs.

## Ability engine

Implement only the operations and conditions used by the design:

- Boost
- Weaken
- Move
- Peel
- Shield
- Draw
- Checks for ahead/behind before play
- Existing friendly sticker
- Opponent Health threshold
- One-lane fallback
- Current Strength and printed Cost restrictions

Rules:

- Current Strength minimum 0.
- Modifiers persist on the board.
- Movement retains modifiers and play sequence.
- Closed lanes cannot be targeted.
- Optional abilities may be skipped.
- Valid targets are chosen after the card sticks and before lane resolution.
- Multi-target “up to N” effects can stop early.
- The acting card cannot move itself through its own ability.
- No interrupts, reaction stack, trigger chains, random targets, healing, copy, transform, cost modification, retrieval, or character powers.

Keep effect resolution generic and declarative. Do not implement every template as a custom `if template_id == ...` branch. Template-specific conditions may be represented as validated effect/condition data interpreted by a small rules engine.

## AI

The AI must use only its private information and public state. It may not inspect the player's hand or future deck order.

Enumerate every legal pass/play/lane/target-sequence action. Simulate each through complete ability and both-lane resolution using a copied state. Choose the highest-scoring action with deterministic stable tie-breaking.

Score priorities:

1. Match victory/defeat.
2. Lane victory/loss.
3. Health damage dealt/prevented.
4. Shield and remaining Health.
5. Lane Power advantage.
6. Preserve higher-Cost cards when equivalent.

Store the chosen score breakdown in a debug event/log. Do not implement difficulty levels, random errors, or personality weights yet.

## Match presentation

The tactile sticker placement is a primary requirement, not decoration.

Opening board:

- Two large lane columns side by side.
- AI character and health/shield at top.
- AI sticker field.
- Central Power comparison/difference.
- Player sticker field.
- Player character and health/shield at bottom.
- Shared player hand and Adhesive along the bottom.
- AI hand represented by sticker backs and a count.

Player interaction:

- Drag a hand sticker to either open lane.
- Preserve approximate drop position when Flet exposes usable coordinates; clamp it to the field.
- If exact coordinates cannot be obtained reliably in Flet 0.28.3, preserve drag-to-lane and use deterministic seeded placement jitter inside the accepted lane. Document that narrow fallback.
- Apply small rotation, paper shadow, and a stick animation/sound.
- Overlap is allowed, but hover/click must raise a sticker enough for inspection/targeting.
- After sticking, highlight legal ability targets and allow optional effects to be skipped.
- Resolve ability animation, update Power, then animate both lane strikes and Health/Shield changes.
- Do not begin the AI action until the player's complete resolution finishes.
- Animate the AI selecting and sticking exactly one visible sticker, followed by its resolution.
- Closed lanes dim and reject interaction.
- Sudden death transitions to one central lane while retaining opening lanes as inactive visual history when practical.
- Once a sticker drop is accepted, there is no undo.

Keep the current warm paper/sticker visual language and fit the existing 1280×860 desktop target without damaging smaller supported window behavior.

## Inspection and logs

Hand and stuck stickers must show:

- Unique owned/Sandbox art and name, or generic Blank presentation.
- Cost.
- Printed and Current Strength.
- Rules text.
- Mechanical source.
- Foil appearance when relevant.

Maintain the complete in-memory log required by the design. Add a testing-accessible log dialog or copy/export control. Never include unrelated user-state data.

## Tests

Write focused tests before or alongside implementation. At minimum cover:

1. Template counts, IDs, slot mapping, rarity mapping, and validation.
2. Stable SHA-256 fallback profiles and explicit override precedence.
3. Sandbox full decks and Collection Match owned/Blank construction.
4. Duplicate quantities creating no extra cards.
5. Deterministic seeded shuffles and opening redraw.
6. Adhesive curve, refill, affordability, drawing, hand limit, and pass.
7. Player/AI alternation.
8. Both open lanes resolving after player turns, AI turns, and passes.
9. Full-difference damage and Shield absorption.
10. Every ability operation and every authored conditional/fallback.
11. Move retaining modifiers.
12. Peel moving to discard without touching inventory.
13. Lane closure, closed-lane targeting rejection, and defeated-character cards remaining usable.
14. Every opening scoring outcome.
15. Sudden-death reset and Adhesive 3 start.
16. Exhaustion/stalemate behavior.
17. AI determinism, legal actions, and inability to use player-hand data.
18. App-context integration in both Hub and legacy catalog modes where practical.
19. Existing collection, World Hub, backup, pack, album, Vice, and UI tests continuing to pass.

Run the entire test suite, not only new tests.

## Headless simulation

Add a small deterministic developer script or callable utility that can run repeated AI-vs-AI Sandbox matches without Flet. It should report at least:

- Match count and seeds.
- Victory side and sudden-death frequency.
- Draw frequency.
- Average player/AI personal turns.
- Frequency with which Cost 5 and Cost 6 cards were played.
- Average damage per turn.
- Lane-win distribution.
- Archetype/style/signature assignments used.

Do not silently change authored balance based on the results. Include the report in the handoff so the user can decide what to tune.

## Acceptance criteria

The work is complete only when:

- All active characters are selectable and receive stable profiles without requiring manual entries.
- Three-character squads can be assembled for both sides.
- Sandbox and Collection Match decks build correctly.
- A complete match can be played through two lanes and sudden death.
- Dragging a sticker creates a visible persistent sticker on the selected board.
- Player action fully resolves before the AI visibly responds.
- Both lanes deal accumulated difference damage after every individual turn.
- All 37 templates, the Blank, abilities, and one-lane fallbacks work from data.
- AI does not cheat and uses deterministic legal simulation.
- Match actions never mutate collection progress.
- Existing application behavior remains intact.
- The entire test suite passes.
- The headless simulation report and any narrow UI deviations are documented.

## Handoff

At the end, report:

- Files added and modified.
- Architecture and data-flow summary.
- Exact tests and commands run, with results.
- Headless simulation summary.
- Any design ambiguity encountered.
- Any deliberate deviation from the attached design and why it was unavoidable.
- Balance observations without silently changing the authored values.

Do not add unrelated features or begin the deferred work listed in the design document.
