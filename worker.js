import {bridgeReady, enquiryDeliveryReady, json, OperationsUnavailable, sameSite, submitEnquiry, uploadDocument} from './setup/worker-enquiries.js';

import {startPayment, receivePayment} from './setup/worker-payu.js';
import {handleAdmin} from './setup/worker-admin.js';

export default {
  async fetch(request, env) {
    const {pathname} = new URL(request.url);
    if (/^\/(?:api\/)?admin(?:\/|$)/i.test(pathname)) return handleAdmin(request, env);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      if (pathname === '/api/forms/config' && request.method === 'GET') {
        const uploadsAvailable = bridgeReady(env) && env.FOREX_UPLOAD_ENABLED === 'true';
        const siteKey = (enquiryDeliveryReady(env) || uploadsAvailable) && env.TURNSTILE_SECRET
          ? env.TURNSTILE_SITE_KEY : '';
        return json(200, {siteKey: siteKey || null, upload: Boolean(siteKey)
          && uploadsAvailable});
      }
      if (pathname === '/api/enquiries' || pathname === '/api/forex/upload') {
        if (request.method !== 'POST') return json(405, {error: 'Use POST'});
        if (!sameSite(request)) return json(403, {error: 'Invalid origin'});
        return await (pathname === '/api/enquiries'
          ? submitEnquiry(request, env) : uploadDocument(request, env));
      }
      if (pathname === '/api/payu/start') {
        if (request.method !== 'POST' || !sameSite(request)) return json(403, {error: 'Invalid request'});
        return await startPayment(request, env);
      }
      if (pathname === '/api/payu/return' || pathname === '/api/payu/webhook') {
        if (request.method !== 'POST') return json(405, {error: 'Use POST'});
        return await receivePayment(request, env, pathname.endsWith('/webhook'));
      }
      return json(404, {error: 'Not available'});
    } catch (error) {
      if (error instanceof OperationsUnavailable) {
        const response = json(503, {error: 'Your submission could not be confirmed. Please retry.'});
        if (env.OPERATIONS_DIAGNOSTICS === 'preview') {
          response.headers.set('X-Enquiry-Diagnostic', error.stage);
        }
        return response;
      }
      if (error instanceof RangeError) return json(413, {error: 'The submission is too large.'});
      if (error instanceof SyntaxError) return json(400, {error: 'Invalid submission.'});
      return json(503, {error: 'The service is temporarily unavailable. Please retry.'});
    }
  }
};
