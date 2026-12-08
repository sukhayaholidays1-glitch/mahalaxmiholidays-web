const businessForm = document.getElementById('business-enquiry');
const businessStatus = document.getElementById('enquiry-status');

if (window.MLHEnquiry) {
  businessForm.querySelector('button[type="submit"]').disabled = false;
  businessForm.addEventListener('submit', event => {
    event.preventDefault();
    const fields = MLHEnquiry.fields(businessForm);
    MLHEnquiry.submit(businessForm, businessStatus, businessForm.dataset.service, fields);
  });
} else {
  businessStatus.textContent = 'Online submission is temporarily unavailable. Please use the contact options below.';
}
