/** Preserve existing response headers and streaming body while denying camera.
 * @param {Response} response
 * @returns {Response}
 */
export function denyCameraPermission(response) {
  const secured = new Response(response.body, response);
  const existing = secured.headers.get("Permissions-Policy") ?? "";
  const directives = existing.split(",").map(value => value.trim()).filter(value => value && !/^camera\s*=/i.test(value));
  secured.headers.set("Permissions-Policy", [...directives, "camera=()"].join(", "));
  return secured;
}
