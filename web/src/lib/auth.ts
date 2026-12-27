function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const ab = enc.encode(a)
  const bb = enc.encode(b)
  let diff = ab.length ^ bb.length
  for (let i = 0; i < Math.max(ab.length, bb.length); i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0)
  return diff === 0
}

export function verifyBearerAuth(request: Request, expected?: string, secretName = 'INGEST_API_TOKEN'): Response | null {
  if (!expected) return Response.json({ error: `${secretName} is not configured` }, { status: 503 })
  const auth = request.headers.get('authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return Response.json({ error: 'Missing Bearer token' }, { status: 401 })
  return safeEqual(auth.slice(7).trim(), expected)
    ? null
    : Response.json({ error: 'Invalid Bearer token' }, { status: 401 })
}

export function verifyInternalAuth(request: Request, expected?: string): Response | null {
  return verifyBearerAuth(request, expected, 'INGEST_API_TOKEN')
}

export function verifyAdminAuth(request: Request, expected?: string): Response | null {
  return verifyBearerAuth(request, expected, 'ADMIN_TOKEN')
}

export async function parseAuthorizedJson<T>(
  request: Request,
  expected?: string,
  secretName = 'INGEST_API_TOKEN',
): Promise<{ data: T; error?: never } | { data?: never; error: Response }> {
  const authErr = verifyBearerAuth(request, expected, secretName)
  if (authErr) return { error: authErr }
  try {
    return { data: (await request.json()) as T }
  } catch {
    return { error: Response.json({ error: 'Invalid JSON payload' }, { status: 400 }) }
  }
}
