function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder()
  const aBytes = encoder.encode(a)
  const bBytes = encoder.encode(b)
  const maxLen = Math.max(aBytes.length, bBytes.length)
  let diff = aBytes.length ^ bBytes.length
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0)
  }
  return diff === 0
}

export function verifyInternalAuth(
  request: Request,
  expectedToken: string | undefined,
): Response | null {
  if (!expectedToken) {
    return Response.json(
      { error: 'INGEST_API_TOKEN is not configured on Worker' },
      { status: 503 },
    )
  }
  const auth = request.headers.get('authorization') ?? ''
  if (!auth.startsWith('Bearer ')) {
    return Response.json({ error: 'Missing Bearer token' }, { status: 401 })
  }
  const token = auth.slice(7).trim()
  if (!token || !constantTimeEqual(token, expectedToken)) {
    return Response.json({ error: 'Invalid Bearer token' }, { status: 401 })
  }
  return null
}
