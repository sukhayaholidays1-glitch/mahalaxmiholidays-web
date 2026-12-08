(() => {
  const message = document.getElementById('payment-message');
  const status = document.getElementById('status');
  const load = document.getElementById('load-invoice');
  const form = document.getElementById('checkout');
  const invoice = location.hash.slice(1);
  const returned = new URLSearchParams(location.search).get('status');
  history.replaceState(null, '', location.pathname);
  if (!/^[0-9a-f]{64}$/.test(invoice)) {
    // The URL can be edited by visitors. It is never proof of payment.
    if (returned === 'verified' || returned === 'pending') {
      message.textContent = 'Payment details were returned from checkout. Contact our team for your verified receipt before attempting another payment.';
    }
    return;
  }
  message.textContent = 'Review your agreed amount before continuing to PayU.';
  load.hidden = false;
  load.addEventListener('click', async () => {
    load.disabled = true;
    status.textContent = 'Loading invoice…';
    try {
      const response = await fetch('/api/payu/start', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({invoice})
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !['https://test.payu.in/_payment', 'https://secure.payu.in/_payment'].includes(data.checkout)) {
        throw new Error(data.error || 'Invoice could not be loaded.');
      }
      form.action = data.checkout;
      for (const [name, value] of Object.entries(data.fields)) {
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = name;
        field.value = value;
        form.append(field);
      }
      document.getElementById('amount').textContent = (data.test ? 'Sandbox amount: ' : 'Invoice amount: ')
        + new Intl.NumberFormat('en-IN', {style: 'currency', currency: 'INR'}).format(data.fields.amount);
      form.hidden = false;
      load.hidden = true;
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      load.disabled = false;
    }
  });
})();
