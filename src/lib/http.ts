/**
 * JSON request bodies are untrusted. `null`, arrays and scalars must behave
 * like an empty object instead of throwing when a route reads `body.field`.
 */
export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const value: unknown = await req.json().catch(() => ({}));
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
