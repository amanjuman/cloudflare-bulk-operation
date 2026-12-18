/** An error in the same envelope shape Cloudflare's API uses, so the UI handles one format. */
export function errorResponse(status: number, code: number | string, message: string): Response {
  return Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );
}
