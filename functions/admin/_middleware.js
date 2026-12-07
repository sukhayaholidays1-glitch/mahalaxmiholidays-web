// Cloudflare Pages middleware. Fail closed until an identity verifier is deployed.
export async function onRequest(context) {
  return new Response("Private admin access is not configured. Access denied.", {
    status: 403,
    headers: {"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow","Content-Type":"text/plain; charset=utf-8"}
  });
}
