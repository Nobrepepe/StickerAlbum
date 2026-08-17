"""Sticker Game balance constants (design v0.1 section 23).

Every number the rules depend on lives here rather than scattered through
the engine, so a tuning pass is one file and one diff.
"""

STARTING_HEALTH = 30
STARTING_HAND = 5
MAXIMUM_HAND = 7
OPENING_ADHESIVE_START = 1
SUDDEN_DEATH_ADHESIVE_START = 3
MAXIMUM_ADHESIVE = 6
CARDS_PLAYED_PER_TURN = 1
NORMAL_DRAW_PER_TURN = 1

# Cards a starter character contributes to the opening deck (one per stable
# sticker slot), and therefore the size of a reserve's sudden-death deck.
CARDS_PER_CHARACTER = 10
OPENING_DECK_SIZE = CARDS_PER_CHARACTER * 2

# The design has no rule that ends a match where both sides hold playable
# cards, both lanes are tied, and both sides keep passing. Rather than invent
# a tiebreaker (design section 9 forbids it), the engine stops and reports an
# unresolved match so the situation shows up in testing.
MAX_PERSONAL_TURNS = 200

# Fixed v0.1 ordering. The SHA-256 profile fallback indexes into these, so
# the order is part of the template library version and must not be shuffled.
CORES: tuple[str, ...] = ("powerhouse", "guardian", "disruptor", "tactician")
STYLES: tuple[str, ...] = ("aggressive", "patient", "efficient")
SIGNATURES: tuple[str, ...] = (
    "overwhelming_finish",
    "grand_shelter",
    "total_disruption",
    "master_reposition",
)

# Slot -> mechanical source (design section 12). Core/Style indexes are
# 1-based positions inside that group's card list.
SLOT_SOURCES: tuple[tuple[int, str, int], ...] = (
    (1, "core", 1),
    (2, "core", 2),
    (3, "style", 1),
    (4, "core", 3),
    (5, "core", 4),
    (6, "style", 2),
    (7, "core", 5),
    (8, "style", 3),
    (9, "core", 6),
    (10, "signature", 1),
)

BLANK_TEMPLATE_ID = "blank.missing_slot"

LEFT = "left"
RIGHT = "right"
CENTER = "center"
OPENING_LANES: tuple[str, ...] = (LEFT, RIGHT)

PLAYER = "player"
AI = "ai"
SIDES: tuple[str, ...] = (PLAYER, AI)

SANDBOX = "sandbox"
COLLECTION = "collection"
