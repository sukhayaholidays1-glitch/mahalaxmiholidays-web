(() => {
  const form = document.getElementById('upload');
  const status = document.getElementById('status');
  const invitation = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (!/^[0-9a-f]{64}$/.test(invitation)) {
    status.textContent = 'Open the individual invitation sent by our team.';
    return;
  }
  MLHEnquiry.settings().then(config => {
    if (config.siteKey && config.upload) form.hidden = false;
    else status.textContent = 'Secure upload is temporarily unavailable. Please contact our Forex team.';
  }).catch(() => {
    status.textContent = 'Secure upload could not load. Please reopen your invitation and retry.';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = form.elements.document.files[0];
    if (!file || file.size < 1 || file.size > 3 * 1024 * 1024
        || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
      status.textContent = 'Select a PDF, JPEG or PNG of up to 3 MB.';
      return;
    }
    const result = await MLHEnquiry.withSubmission(form, status, 'forex_upload', token =>
      fetch('/api/forex/upload', {method: 'POST', headers: {
        'Content-Type': file.type, 'X-Upload-Invitation': invitation, 'X-Turnstile-Token': token
      }, body: file})
    );
    if (result) {
      form.reset();
      form.hidden = true;
    }
  });
})();
