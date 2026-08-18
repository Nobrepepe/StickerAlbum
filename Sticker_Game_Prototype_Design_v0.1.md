# Sticker Game Prototype Design v0.1

Status: implementation-ready test design  
Target: the World Hub integration version of StickerAlbum  
Purpose: create a small, deterministic, offline single-player match mode that gives collected stickers a use without adding live-service progression.

## 1. Product boundary

Sticker Game is an additive mode inside StickerAlbum. It does not replace or rewrite the existing album, pack, savings, Vice Shop, backup, foil, or World Hub systems.

The collection determines which player stickers are available. Matches do not award currency, packs, stickers, ranks, energy, or progression in this prototype. There are no online or competitive systems.

The abandoned CCG is inspiration only. Its rules, code, architecture, and content are not inputs to this design.

## 2. Match identity

Each side selects three characters:

- Left-lane starter
- Right-lane starter
- Reserve character

The two starters combine their ten-sticker lists into one twenty-card opening deck and one shared hand. The reserve supplies a separate ten-card sudden-death deck.

The player and AI alternate individual turns. A turn consists of sticking one card into either open lane, resolving its ability, and then resolving every open lane. Sticker Strength remains on the board. Each lane's stronger side deals the full Strength difference to the opposing character after every individual turn.

If one side wins both opening lanes, that side wins the match. If the sides split the lanes, their reserve characters play a fresh one-lane sudden death.

## 3. Definitions

- **Turn:** One side's opportunity to play one sticker or pass, followed by complete board resolution.
- **Round:** One player turn followed by one AI turn. Rounds are descriptive only and have no rules of their own.
- **Lane Power:** Sum of the current Strength of all stickers a side has stuck in that lane.
- **Printed Strength:** Strength printed by the template before modifiers.
- **Current Strength:** Printed Strength plus all persistent boosts and weaknesses, with a minimum of 0.
- **Adhesive:** Refillable per-turn resource used to pay sticker Cost.
- **Shield:** Damage prevention stored on a character. Shield is removed before Health.
- **Open lane:** A lane whose two characters have not produced a winner or draw.
- **Closed lane:** A resolved lane. Its board remains visible but is inert and untargetable.
- **Blank:** The Cost 0, Strength 0, ability-less replacement for an unowned sticker slot.
- **Stuck sticker:** A sticker currently on an open lane's board.
- **Peel:** Remove a stuck sticker to its owner's discard pile.

## 4. Setup

### 4.1 Squad selection

The player chooses three distinct active, non-retired characters and explicitly assigns the left starter, right starter, and reserve. For testing, the player also chooses the AI's three distinct characters and assignments. Mirror matchups between the two sides are legal.

### 4.2 Match modes

**Sandbox Match**

- Every sticker slot is treated as owned for both sides.
- Used for rules and balance testing.
- Foil presentation is ignored unless the local player actually owns the foil.

**Collection Match**

- The player's owned stickers become their real cards.
- Every unowned slot becomes a Blank.
- One owned copy is sufficient; duplicate quantity has no effect.
- The AI uses complete decks in v0.1.
- A foil copy is mechanically identical to a normal copy.
- When the player owns foil, prefer foil presentation; otherwise use normal presentation.

### 4.3 Opening decks

- Each starter contributes exactly ten card instances, one for each stable sticker slot.
- The two starters' cards are combined and shuffled into a twenty-card deck.
- Each side draws five cards.
- The reserve deck remains untouched.
- The random generator is injected and seedable. A repeated seed and identical setup must create identical deck orders and AI decisions.

### 4.4 Opening hand protection

After the first five cards are drawn, automatically redraw the entire opening hand once if it contains no nonblank card costing 1 or less. Return the five cards to the deck, reshuffle using the match RNG, and draw five again. Accept the second result even if it still has no affordable nonblank card. Blanks never satisfy this protection.

## 5. Character rules

- Prototype Health: 30 for every character.
- Characters have no passive or activated abilities.
- A character's Core Archetype, Style, and Signature determine only their sticker mechanics.
- Health cannot exceed its starting value in v0.1 because no healing operation exists.
- Shield has no fixed cap and persists until consumed or the lane closes.

## 6. Adhesive and hand rules

### 6.1 Adhesive curve

For opening play, a side's maximum and current Adhesive are equal to its personal turn number, capped at 6:

| Personal turn | Maximum Adhesive |
| ---: | ---: |
| 1 | 1 |
| 2 | 2 |
| 3 | 3 |
| 4 | 4 |
| 5 | 5 |
| 6+ | 6 |

At the start of a side's turn:

1. Increase maximum Adhesive if appropriate.
2. Refill current Adhesive to that maximum.
3. Draw one card, except on the first personal turn because the starting hand has already been drawn.

Unspent Adhesive disappears when the turn ends. It is not banked.

### 6.2 Hand

- Starting hand: 5.
- Maximum hand size: 7.
- Normal turn draw: 1.
- If an effect attempts to draw above 7, excess draws are skipped; cards remain in the deck.
- A card played from the hand goes to the board, not the discard pile.
- A peeled card goes from the board to its owner's discard pile.
- There is no reshuffle and no retrieval from discard in v0.1.
- Cards from a defeated character remain in the shared hand and deck and may be played into the remaining lane.

### 6.3 Passing

A side may always pass, including when it has an affordable card. Passing spends no Adhesive and plays no sticker, but both open lanes still resolve. The normal draw has already occurred at the beginning of the turn.

## 7. Turn and resolution sequence

The player takes the first turn. The AI then takes its turn. This alternation continues while an opening match or sudden death is active.

For a sticker play:

1. Validate that it is the acting side's turn.
2. Validate the card is in hand and affordable.
3. Validate the destination lane is open.
4. Pay its Cost.
5. Remove it from the hand.
6. Stick it into the chosen lane at the chosen cosmetic position.
7. Add its printed Strength.
8. Resolve its When Stuck ability completely, including target selection.
9. Recalculate both sides' Power in every open lane.
10. In every open lane, the side with greater Power deals the full difference to the opposing character. Tied lanes deal no damage.
11. Apply Shield before Health.
12. Resolve damage in all open lanes before checking the overall match result.
13. Close lanes whose character has reached 0 Health.
14. Determine opening victory, defeat, continuation, or sudden death.
15. If the match continues, pass the turn to the other side.

Passing skips steps 2 through 8 but performs steps 9 through 15.

Within one turn, lane damage is simultaneous for match-outcome purposes. Process both lane damage events before declaring the opening result.

## 8. Lane closure and opening result

When a character reaches 0 Health:

- That side loses the lane.
- The lane closes after all lane damage for that turn has been applied.
- All stickers and visual positions remain visible.
- The lane is dimmed and becomes untargetable.
- It no longer deals or receives damage.
- No sticker may be played or moved into or out of it.

If only one opening lane remains, every subsequent sticker must be played into that lane. Cards from both starter characters remain available.

Opening result:

| Result | Outcome |
| --- | --- |
| Player wins both lanes | Match victory |
| AI wins both lanes | Match defeat |
| Player wins one and the other draws | Match victory |
| AI wins one and the other draws | Match defeat |
| Each side wins one | Sudden death |
| Both lanes draw | Sudden death |

## 9. Exhaustion and stalemate

Deck exhaustion does not end a lane. Existing Power continues to deal damage whenever a side passes.

A lane is a stalemate only when all of the following are true:

- Both sides have empty decks.
- Neither hand contains a card that can legally change that lane.
- Both sides' Power in that lane is equal.
- No future action in another open lane can move a sticker into or out of the tied lane.

When a stalemate is detected:

- The character with more remaining Health wins that lane.
- If Health is also tied, the lane is a draw.

An exact draw in sudden death produces a drawn match in v0.1. Log it prominently; do not introduce a random tiebreaker merely to force a winner. Testing will determine whether an additional tiebreak rule is needed.

## 10. Sudden death

When sudden death begins:

- The two opening lanes close and remain as an inactive background record.
- Each reserve character enters a new central lane at 30 Health and 0 Shield.
- Each reserve contributes their ten-card deck.
- Both decks are newly shuffled with the match RNG.
- Both sides draw five new cards.
- Opening hands receive the same single automatic redraw protection.
- Both sides begin sudden death with maximum and current Adhesive 3.
- On subsequent personal turns, maximum Adhesive increases to 4, 5, and then 6.
- The player takes the first sudden-death turn.
- Only the central lane resolves.
- The first reserve character reduced to 0 Health loses the match, subject to the exact-draw stalemate rule above.

## 11. Ability engine

### 11.1 Supported operations

The v0.1 engine supports only:

- **Boost:** Add persistent Current Strength to a stuck friendly sticker or the card itself.
- **Weaken:** Remove persistent Current Strength from a stuck enemy sticker, minimum 0.
- **Move:** Move a stuck sticker between the two open lanes. It retains modifiers and play order.
- **Peel:** Remove a stuck sticker to its owner's discard pile.
- **Shield:** Add Shield to one or more allied characters.
- **Draw:** Draw cards up to the hand limit.

Conditional checks may inspect public state immediately before the new card was stuck, including whether its side was ahead or behind, lane Power, target Health, existing friendly stickers, and whether a second open lane exists.

### 11.2 Targeting

- A card may not target itself unless its text explicitly says it gains Strength.
- Only open lanes and their stickers are valid targets.
- Targeted abilities that use “may” are optional.
- If an optional ability has no target or the player skips it, the card remains stuck and the ability does nothing.
- If a mandatory automatic effect has no target, it does nothing.
- The player selects targets after the sticker visibly sticks but before lane damage resolves.
- Valid targets visibly highlight. The player may confirm or skip optional effects.
- The AI chooses card, lane, and targets as one simulated action.
- “Up to N” selections may stop early.

### 11.3 Tie and ordering rules

- Current Strength has a minimum of 0.
- Boosts and weaknesses persist while the sticker remains stuck.
- Moved stickers retain all modifiers.
- Peeled stickers lose board modifiers; no effect in v0.1 can return them.
- If an automatic effect needs the strongest or weakest sticker, compare Current Strength, then earlier play sequence, then stable sticker ID.
- Multi-step abilities resolve in written order before Power and damage are recalculated.
- There are no interrupts, reactions, triggered chains, random targets, copying, transformation, cost modification, or character abilities.

## 12. Mechanical profile system

Every character has:

- One Core Archetype
- One Style
- One Signature

The character's ten stable sticker slots receive mechanics as follows:

| Slot | Rarity | Source |
| ---: | --- | --- |
| 1 | Common | Core card 1 |
| 2 | Common | Core card 2 |
| 3 | Common | Style card 1 |
| 4 | Uncommon | Core card 3 |
| 5 | Uncommon | Core card 4 |
| 6 | Uncommon | Style card 2 |
| 7 | Rare | Core card 5 |
| 8 | Rare | Style card 3 |
| 9 | Epic | Core card 6 |
| 10 | Legendary | Signature card |

Unique sticker data supplies art, name, flavor, sound, ownership, and foil presentation. The mechanical template supplies Cost, Strength, rules text, and effect data.

## 13. Core Archetype templates

### 13.1 Powerhouse

Identity: establishes efficient permanent Power and produces large lane totals without manipulating the opponent.

| Core card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 1 | `core.powerhouse.solid_placement` | 1 | 2 | No ability. |
| 2 | 2 | `core.powerhouse.gather_force` | 1 | 1 | When Stuck: If you already had another sticker in this lane, this gains +1 Strength. |
| 3 | 4 | `core.powerhouse.heavy_layer` | 2 | 3 | No ability. |
| 4 | 5 | `core.powerhouse.reinforce` | 3 | 3 | When Stuck: You may give another friendly sticker in this lane +1 Strength. |
| 5 | 7 | `core.powerhouse.turn_the_tide` | 4 | 5 | When Stuck: If you were behind in this lane immediately before playing this, this gains +2 Strength. |
| 6 | 9 | `core.powerhouse.built_to_last` | 5 | 6 | When Stuck: You may give up to two other friendly stickers in this lane +1 Strength each. |

### 13.2 Guardian

Identity: adds moderate Power while storing Shield that buys time in both lanes.

| Core card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 1 | `core.guardian.small_cover` | 1 | 1 | When Stuck: The allied character in this lane gains 2 Shield. |
| 2 | 2 | `core.guardian.steady_support` | 1 | 2 | No ability. |
| 3 | 4 | `core.guardian.firm_cover` | 2 | 2 | When Stuck: The allied character in this lane gains 3 Shield. |
| 4 | 5 | `core.guardian.shared_protection` | 3 | 3 | When Stuck: Each living allied character gains 2 Shield. |
| 5 | 7 | `core.guardian.hold_the_line` | 4 | 4 | When Stuck: The allied character in this lane gains 5 Shield. |
| 6 | 9 | `core.guardian.safe_ground` | 5 | 5 | When Stuck: Each living allied character gains 4 Shield. |

In a one-lane state, “each living allied character” affects only the active character.

### 13.3 Disruptor

Identity: sacrifices printed Power to reduce or remove opposing Power.

| Core card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 1 | `core.disruptor.minor_interference` | 1 | 1 | When Stuck: You may give an enemy sticker in this lane -1 Strength. |
| 2 | 2 | `core.disruptor.probe` | 1 | 2 | No ability. |
| 3 | 4 | `core.disruptor.undermine` | 2 | 1 | When Stuck: You may give an enemy sticker in this lane -2 Strength. |
| 4 | 5 | `core.disruptor.pressure_point` | 3 | 3 | When Stuck: You may give an enemy sticker in this lane -1 Strength. |
| 5 | 7 | `core.disruptor.strip_away` | 4 | 3 | When Stuck: You may peel an enemy sticker in this lane with 2 or less Current Strength. |
| 6 | 9 | `core.disruptor.break_formation` | 5 | 4 | When Stuck: You may peel an enemy sticker in this lane whose printed Cost is 3 or less. |

### 13.4 Tactician

Identity: redistributes existing Power between lanes. Every movement card has a useful one-lane fallback for sudden death and closed-lane play.

| Core card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 1 | `core.tactician.pull_across` | 1 | 1 | When Stuck: If two lanes are open, you may move another friendly sticker from the other lane into this lane. Otherwise, this gains +1 Strength. |
| 2 | 2 | `core.tactician.flexible_footing` | 1 | 2 | No ability. |
| 3 | 4 | `core.tactician.send_across` | 2 | 2 | When Stuck: If two lanes are open, you may move another friendly sticker from this lane to the other lane. Otherwise, this gains +1 Strength. |
| 4 | 5 | `core.tactician.redirect` | 3 | 2 | When Stuck: If two lanes are open, you may move an enemy sticker from this lane to the other lane. Otherwise, you may give an enemy sticker in this lane -1 Strength. |
| 5 | 7 | `core.tactician.concentrate` | 4 | 4 | When Stuck: If two lanes are open, you may move up to two friendly stickers from the other lane into this lane. Otherwise, this gains +2 Strength. |
| 6 | 9 | `core.tactician.rearrange_the_board` | 5 | 5 | When Stuck: If two lanes are open, you may move up to two other stuck stickers between lanes. Otherwise, this gains +3 Strength. |

The player selects each moved sticker and its legal destination. The card itself cannot be moved by its own When Stuck effect.

## 14. Style templates

### 14.1 Aggressive

Identity: favors immediate Power and turns an existing advantage or vulnerable opponent into faster resolution.

| Style card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 3 | `style.aggressive.press_forward` | 1 | 2 | No ability. |
| 2 | 6 | `style.aggressive.exploit_lead` | 2 | 3 | When Stuck: If you were ahead in this lane immediately before playing this, this gains +1 Strength. |
| 3 | 8 | `style.aggressive.commit` | 4 | 5 | When Stuck: If the opposing character in this lane had 15 or less Health immediately before playing this, this gains +2 Strength. |

### 14.2 Patient

Identity: supplies modest Power and Shield, helping any Core survive an unfavorable lane.

| Style card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 3 | `style.patient.prepare` | 1 | 1 | When Stuck: The allied character in this lane gains 1 Shield. |
| 2 | 6 | `style.patient.wait_for_opening` | 2 | 2 | When Stuck: If you were behind in this lane immediately before playing this, the allied character in this lane gains 2 Shield. |
| 3 | 8 | `style.patient.endure` | 4 | 4 | When Stuck: The allied character in this lane gains 4 Shield. |

### 14.3 Efficient

Identity: accepts slightly lower immediate Power in exchange for more hand options.

| Style card | Slot | Template ID | Cost | Strength | Rules |
| ---: | ---: | --- | ---: | ---: | --- |
| 1 | 3 | `style.efficient.fresh_option` | 1 | 1 | When Stuck: Draw 1. |
| 2 | 6 | `style.efficient.keep_options_open` | 2 | 2 | When Stuck: Draw 1. |
| 3 | 8 | `style.efficient.find_the_right_piece` | 3 | 3 | When Stuck: Draw 2. |

Draws stop at the seven-card hand limit.

## 15. Signature templates

Each Signature occupies slot 10 and is Legendary.

| Signature | Template ID | Cost | Strength | Rules |
| --- | --- | ---: | ---: | --- |
| Overwhelming Finish | `signature.overwhelming_finish` | 6 | 9 | No ability. |
| Grand Shelter | `signature.grand_shelter` | 6 | 6 | When Stuck: The allied character in this lane gains 8 Shield. If another allied character is living in another open lane, it gains 4 Shield. |
| Total Disruption | `signature.total_disruption` | 6 | 5 | When Stuck: You may peel any one enemy sticker in this lane. |
| Master Reposition | `signature.master_reposition` | 6 | 6 | When Stuck: If two lanes are open, you may move up to three other stuck stickers between lanes. Otherwise, this gains +3 Strength. |

## 16. Blank template

| Template ID | Cost | Strength | Rules |
| --- | ---: | ---: | --- |
| `blank.missing_slot` | 0 | 0 | No ability. |

A Blank displays generic backing paper, “Missing sticker,” and its slot number. It does not reveal the unowned sticker's art, name, flavor, or sound. It may be played normally to cycle it from the hand and trigger lane resolution.

## 17. Character profile assignment

The prototype supports explicit overrides keyed by stable character ID:

```json
{
  "profiles": {
    "hub:character-uuid": {
      "core": "guardian",
      "style": "patient",
      "signature": "grand_shelter"
    }
  }
}
```

Every active character must remain playable even when no override exists. Use a deterministic fallback derived from SHA-256 of the stable character ID:

- Encode the complete character ID as UTF-8 and compute its SHA-256 digest.
- Interpret digest bytes 0–7 as one unsigned big-endian integer and take modulo 4 to select the Core.
- Interpret digest bytes 8–15 as one unsigned big-endian integer and take modulo 3 to select the Style.
- Interpret digest bytes 16–23 as one unsigned big-endian integer and take modulo 4 to select the Signature.
- The result must be stable across restarts and machines for the same template-library version.
- Explicit overrides always win.
- Retired characters are excluded from squad selection.

Keep the template arrays in a fixed, versioned order for v0.1. Later, World Hub will author these three assignments explicitly; do not modify the World Hub contract for the prototype.

## 18. AI design

### 18.1 Information boundary

The AI knows:

- Its own hand, deck count, discard, Adhesive, Health, and Shield.
- The complete public board.
- The player's Health, Shield, deck count, discard, and played stickers.
- The sticker the player just played because it is public before the AI turn.

The AI must not inspect the player's hand or future deck order.

### 18.2 Decision method

On its turn, enumerate:

- Pass.
- Every affordable card in its hand.
- Every open destination lane.
- Every legal target or target sequence for that card.

Simulate each complete action through ability and both-lane damage resolution. Score the resulting state with fixed, documented weights. Initial priority order:

1. Win the match.
2. Avoid immediate match defeat.
3. Win a lane.
4. Prevent losing a lane.
5. Deal Health damage.
6. Preserve own Health and Shield.
7. Improve total lane advantage.
8. Preserve higher-Cost cards when results are otherwise equal.

Use deterministic stable tie-breaking based on action description. Do not add random mistakes or difficulty levels in v0.1.

Record the evaluated score components for the chosen action in the match log so poor AI decisions can be diagnosed.

## 19. Board and interaction design

### 19.1 Opening layout

Use two large vertical lane columns side by side:

- AI character identity, Health, and Shield at the top.
- AI sticker field below it.
- Central lane Power comparison and current strike difference.
- Player sticker field below the comparison.
- Player character identity, Health, and Shield at the bottom.

The player's shared hand and Adhesive sit along the bottom of the screen. AI cards in hand appear as sticker backs; show only hand count and available Adhesive.

### 19.2 Playing a sticker

- The player drags a hand sticker into either open player sticker field.
- The dropped sticker visibly adheres before its ability resolves.
- Preserve the approximate drop position when possible, clamped within the lane.
- Apply a small deterministic rotation and paper shadow.
- Overlap is allowed and expected, but every stuck sticker must remain selectable by raising on hover or click.
- Position has no mechanical meaning.
- Closed lanes reject drops.
- Once the drop is accepted, there is no undo.

Sequence the presentation:

1. Drag and drop.
2. Stick animation and sound.
3. Ability targeting and animation.
4. Power signs update.
5. Both lane strikes resolve visibly.
6. Health and Shield update.
7. Lane closure or match transition.
8. AI pauses briefly, then performs its visible sticker placement and resolution.

Do not batch the player and AI moves or use hidden simultaneous reveal.

### 19.3 Inspection

A hand or board sticker must expose:

- Unique sticker art and name when owned or in Sandbox.
- Cost.
- Current and printed Strength.
- Template rules text.
- Core, Style, or Signature source.
- Foil presentation when applicable.

## 20. Match log and tuning data

Every match maintains an in-memory log containing:

- Seed and setup.
- Character profiles.
- Initial deck order after shuffle.
- Every draw.
- Every play, lane, target, move, peel, boost, weakness, Shield gain, pass, and discarded card.
- Power before and after each action.
- Shield absorbed and Health damage.
- Lane closures.
- Sudden-death transition.
- Final result and number of personal turns taken by each side.
- AI score explanation for each chosen action.

Provide a copy/export-log control or a clearly accessible debug view. No persistent match history is required.

## 21. Prototype success questions

Testing should answer:

- Do matches regularly reach Cost 5 and 6 stickers?
- Does resolving both lanes twice per round make 30 Health too low?
- Does the acting-first advantage reasonably offset the AI's response advantage?
- Are passes meaningful or mostly forced?
- Do Powerhouse decks snowball beyond recovery?
- Does Shield delay matches without stalling them?
- Are Peel effects appropriately restricted?
- Does movement create useful two-lane decisions?
- Do Efficient decks gain meaningful options without exhausting too quickly?
- Is sudden death frequent enough to matter but not inevitable?
- Do Collection Match blanks make incomplete decks frustrating?
- Are repeated template decks still enjoyable when their art and characters differ?

Do not silently rebalance the authored numbers during implementation. Report simulation and playtest evidence first.

## 22. Deferred work

Not part of v0.1:

- More than ten stickers per character.
- Final archetype, style, or signature libraries.
- Character-specific Health.
- Character powers.
- Match rewards or progression.
- Campaigns, tournaments, matchmaking, ranks, daily systems, or energy.
- Online play.
- AI personalities or difficulty modes.
- Match resume after closing the app.
- Persistent match statistics.
- World Hub contract changes.
- Unique per-character mechanics.
- Reaction timing, interrupts, triggered chains, random effects, copying, transformation, cost modification, healing, discard retrieval, or deck construction.

## 23. Balance constants

Keep these in one data/configuration location rather than scattering magic numbers through the engine:

```text
starting_health = 30
starting_hand = 5
maximum_hand = 7
opening_adhesive_start = 1
sudden_death_adhesive_start = 3
maximum_adhesive = 6
cards_played_per_turn = 1
normal_draw_per_turn = 1
```

This document is authoritative for the first implementation and test cycle.
