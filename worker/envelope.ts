/**
 * An error in the same envelope shape Cloudflare's API uses, so the UI handles one format.
 * The Worker's own errors always use string codes; Cloudflare's codes are numbers, so the
 * page can tell "this site refused" from "Cloudflare refused".
 */
export function errorResponse(status: number, code: string, message: string): Response {
  return Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );
}
