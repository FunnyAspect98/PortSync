import { badRequest } from '../utils/errors.js'

export const validate = (schema, source = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[source] ?? {})
  if (!result.success) {
    const details = result.error.issues.map(i => ({ field: i.path.join('.'), message: i.message }))
    return next(badRequest(details.map(d => `${d.field || source}: ${d.message}`).join('; '), details))
  }
  if (source === 'query') req.filters = result.data
  else req[source] = result.data
  next()
}
