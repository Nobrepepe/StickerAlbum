"""Sticker Game error types.

Content problems (templates, profiles, malformed characters) are reported,
never guessed around; illegal actions are refused by the engine so no UI
callback can push the match into an invalid state.
"""


class GameError(Exception):
    """Base class for every Sticker Game failure."""


class TemplateError(GameError):
    """The mechanical template library is missing or malformed."""


class ProfileError(GameError):
    """A character profile override names something that does not exist."""


class DeckError(GameError):
    """A chosen character cannot produce a legal ten-card deck."""


class IllegalActionError(GameError):
    """The engine refused a command: wrong side, unaffordable, closed lane,
    unknown card, or an invalid target selection."""
