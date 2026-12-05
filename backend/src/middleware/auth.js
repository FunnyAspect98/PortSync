import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { AppError } from '../utils/errors.js'

export function authenticate(req, res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ')
  try {
    if (scheme !== 'Bearer') throw new Error('missing token')
    req.user = jwt.verify(token, env.jwtSecret)
    next()
  } catch {
    next(new AppError(401, 'UNAUTHORIZED', 'A valid access token is required'))
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : next(new AppError(403, 'FORBIDDEN', `This action requires one of these roles: ${roles.join(', ')}`))

export const operator = requireRole('admin', 'operator')
export const admin = requireRole('admin')
