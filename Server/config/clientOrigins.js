export function getAllowedClientOrigins(env = process.env) {
  return new Set((env.CLIENT_ORIGINS || 'http://localhost:5500')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean));
}

export function isAllowedClientOrigin(origin, env = process.env) {
  return !origin || getAllowedClientOrigins(env).has(origin);
}
