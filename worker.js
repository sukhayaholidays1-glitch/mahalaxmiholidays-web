export default {
 async fetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/admin")) {
   return new Response("Not available", {status:404,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  }
  return env.ASSETS.fetch(request);
 }
};
