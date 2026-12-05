import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { env } from './config/env.js'
import { router } from './routes/index.js'
import { errorHandler, notFoundRoute } from './middleware/errors.js'

export function createApp() {
  const app = express()
  app.set('trust proxy', env.production ? 1 : false)
  app.use(helmet())
  app.use(cors({ origin: env.clientOrigins }))
  app.use(express.json({ limit: '256kb' }))
  app.use('/api', router)
  app.use(notFoundRoute)
  app.use(errorHandler)
  return app
}
