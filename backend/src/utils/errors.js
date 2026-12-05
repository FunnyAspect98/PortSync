export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message)
    Object.assign(this, { status, code, details })
  }
}
export const badRequest = (message, details) => new AppError(400, 'VALIDATION_ERROR', message, details)
export const notFound = what => new AppError(404, 'NOT_FOUND', `${what} not found`)
export const conflict = (message, details) => new AppError(409, 'CONFLICT', message, details)
export const asyncHandler = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
