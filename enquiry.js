(() => {
  let configPromise;
  let captchaScript;
  const settings = () => configPromise ||= fetch('/api/forms/config', {cache: 'no-store'}).then(async response => {
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Online submission is temporarily unavailable.');
    }
    return response.json();
  }).catch(error => {
    configPromise = null;
    throw error;
  });

  async function captcha(container, action) {
    const config = await settings();
    if (!config.siteKey || (action === 'forex_upload' && !config.upload)) {
      throw new Error('Online submission is temporarily unavailable.');
    }
    captchaScript ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = resolve;
      script.onerror = () => {
        captchaScript = null;
        script.remove();
        reject(new Error('Security check could not load. Please retry.'));
      };
      document.head.append(script);
    });
    await captchaScript;
    return new Promise((resolve, reject) => {
      const widget = window.turnstile.render(container, {
        sitekey: config.siteKey, action, execution: 'execute', appearance: 'interaction-only',
        'refresh-expired': 'manual', 'refresh-timeout': 'manual', retry: 'never',
        callback: resolve,
        'error-callback': () => reject(new Error('Security check failed. Please retry.')),
        'expired-callback': () => reject(new Error('Security check expired. Please retry.')),
        'timeout-callback': () => reject(new Error('Security check timed out. Please retry.'))
      });
      window.turnstile.execute(widget);
    });
  }

  async function withSubmission(form, status, action, send) {
    if (form.dataset.sending) return null;
    form.dataset.sending = 'true';
    const buttons = Array.from(form.querySelectorAll('button:not([type]), button[type="submit"]'))
      .filter(button => !button.disabled);
    buttons.forEach(button => { button.disabled = true; });
    const widget = document.createElement('div');
    status.before(widget);
    status.textContent = 'Completing security check…';
    try {
      const token = await captcha(widget, action);
      status.textContent = 'Submitting…';
      const response = await send(token);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.reference) throw new Error(data.error || 'Submission could not be confirmed.');
      status.textContent = 'Received. Your reference is ' + data.reference + '.';
      return data;
    } catch (error) {
      status.textContent = error.message === 'Failed to fetch' ? 'Connection interrupted. Please retry.' : error.message;
      return null;
    } finally {
      try { window.turnstile?.remove(widget); } catch (_) { /* Widget was not rendered. */ }
      widget.remove();
      buttons.forEach(button => { button.disabled = false; });
      delete form.dataset.sending;
    }
  }

  function fields(form, aliases = {}) {
    const result = Object.create(null);
    for (const [key, value] of new FormData(form)) {
      if (typeof value !== 'string') continue;
      const label = Object.hasOwn(aliases, key) ? aliases[key] : key;
      if (!label) continue;
      result[label] = Object.hasOwn(result, label) ? result[label] + ', ' + value : value;
    }
    return result;
  }

  async function submit(form, status, service, values) {
    const consent = form.querySelector('[data-enquiry-consent]')?.checked === true;
    if (!consent) {
      status.textContent = 'Please agree to be contacted about your enquiry.';
      return null;
    }
    const content = JSON.stringify({service, fields: values});
    if (form.enquiryContent !== content) {
      form.enquiryContent = content;
      form.enquiryId = crypto.randomUUID();
    }
    return withSubmission(form, status, 'enquiry', token => fetch('/api/enquiries', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({id: form.enquiryId, service, fields: values, consent, token})
    }));
  }

  window.MLHEnquiry = {fields, submit, withSubmission, settings};
})();
