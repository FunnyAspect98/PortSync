import 'dotenv/config'

const production = process.env.NODE_ENV === 'production'
const int = (value, fallback) => (value && Number.isFinite(Number(value)) ? Number(value) : fallback)

function secret(name, devFallback) {
  const value = process.env[name]
  if (production && (!value || value.startsWith('change-me'))) throw new Error(`${name} must be set in production`)
  return value || devFallback
}

export const env = {
  production,
  port: int(process.env.PORT, 5000),
  clientOrigins: (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(s => s.trim()),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: int(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'port_sync',
    // Hosted MySQL (Aiven, etc.) requires TLS. Set DB_SSL=true; managed CAs usually need DB_SSL_VERIFY=false.
    ...(process.env.DB_SSL === 'true' && { ssl: { rejectUnauthorized: process.env.DB_SSL_VERIFY !== 'false' } }),
  },
  jwtSecret: secret('JWT_SECRET', 'portsync-development-only-secret'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  seedPassword: () => secret('SEED_PASSWORD', 'portsync123'),
  intelligenceUrl: (process.env.INTELLIGENCE_URL || 'http://localhost:8000').replace(/\/$/, ''),
  intelligenceTimeoutMs: int(process.env.INTELLIGENCE_TIMEOUT_MS, 15000),
  allowReset: process.env.ALLOW_SIMULATION_RESET ? process.env.ALLOW_SIMULATION_RESET === 'true' : !production,
}

if (!/^[A-Za-z0-9_]+$/.test(env.db.database)) throw new Error('DB_NAME may only contain letters, numbers and underscores')
