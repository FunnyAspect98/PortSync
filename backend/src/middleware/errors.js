import { AppError } from '../utils/errors.js'

const DB_DOWN = ['ECONNREFUSED', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'PROTOCOL_CONNECTION_LOST']

export const notFoundRoute = (req, res, next) => next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`))

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  let { status, code, message, details } = error
  if (!(error instanceof AppError)) {
    details = undefined
    if (error.type === 'entity.parse.failed') [status, code, message] = [400, 'VALIDATION_ERROR', 'Request body is not valid JSON']
    else if (error.code === 'ER_DUP_ENTRY') [status, code, message] = [409, 'CONFLICT', 'A record with the same unique value already exists']
    else {
      console.error(error)
      ;[status, code, message] = DB_DOWN.includes(error.code)
        ? [503, 'DATABASE_UNAVAILABLE', 'The database is unavailable']
        : [500, 'INTERNAL_ERROR', 'Unexpected server error']
    }
  }
  // `error` stays a string so simple clients can display it directly.
  res.status(status).json({ error: message, code, ...(details ? { details } : {}) })
}
