import { Server } from 'socket.io'
import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'

let io = null

export function initSockets(httpServer) {
  io = new Server(httpServer, { cors: { origin: env.clientOrigins } })
  io.use((socket, next) => {
    try {
      socket.user = jwt.verify(socket.handshake.auth?.token || '', env.jwtSecret)
      next()
    } catch {
      next(new Error('UNAUTHORIZED'))
    }
  })
  return io
}

export function publish(event, data) {
  io?.emit(event, { type: event, data, at: new Date().toISOString() })
}
