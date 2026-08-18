/** Errors that carry a user-presentable message. */

export class AppError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

/** A catalog file is missing or malformed. */
export class CatalogError extends AppError {}

/** Lookup for an ID that does not exist in the catalog. */
export class UnknownIdError extends AppError {}

/** User state could not be written to disk. */
export class StateSaveError extends AppError {}
