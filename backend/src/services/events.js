export async function logEvent(tx, { type, resourceType = null, resourceId = null, description, severity = 'info' }) {
  await tx.q('INSERT INTO events (event_type, resource_type, resource_id, description, severity) VALUES (?,?,?,?,?)',
    [type, resourceType, resourceId, description.slice(0, 500), severity])
}
