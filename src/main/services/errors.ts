import { AppError } from '@shared/errors'

/** A pack's distribution configuration cannot produce stickers. */
export class PackConfigError extends AppError {}

/** A vice conversion or claim was rejected. */
export class ViceError extends AppError {}

/** A sticker cannot be applied to the album. */
export class ApplyError extends AppError {}

/** A backup/restore operation failed in a user-presentable way. */
export class BackupError extends AppError {}
