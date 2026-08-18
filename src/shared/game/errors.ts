/**
 * Sticker Game error types.
 *
 * Content problems (templates, profiles, malformed characters) are
 * reported, never guessed around; illegal actions are refused by the engine
 * so no UI callback can push the match into an invalid state.
 */

/** Base class for every Sticker Game failure. */
export class GameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

/** The mechanical template library is missing or malformed. */
export class TemplateError extends GameError {}

/** A character profile override names something that does not exist. */
export class ProfileError extends GameError {}

/** A chosen character cannot produce a legal ten-card deck. */
export class DeckError extends GameError {}

/**
 * The engine refused a command: wrong side, unaffordable, closed lane,
 * unknown card, or an invalid target selection.
 */
export class IllegalActionError extends GameError {}
