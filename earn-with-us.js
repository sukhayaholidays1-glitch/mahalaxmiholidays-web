(() => {
'use strict';
const f=document.getElementById('earn-form'),status=document.getElementById('earn-status');
if(!f||!status)return;
const ref=f.querySelector('#ref-code');
const codePattern=/^MLH-[0-9A-F]{32}$/;
if(ref){
 const q=(new URLSearchParams(location.search).get('ref')||'').trim().toUpperCase();
 if(codePattern.test(q)){ ref.value=q; ref.readOnly=true; }
 ref.addEventListener('input',()=>{ref.value=ref.value.toUpperCase()});
}
if(!window.MLHEnquiry){status.textContent='Online enquiry unavailable. Please contact us by phone.';return;}
const button=f.querySelector('button[type=submit]');button.disabled=false;
f.addEventListener('submit',async e=>{
 e.preventDefault();
 if(!f.reportValidity()||!f.querySelector('[data-enquiry-consent]').checked)return;
 const fields=MLHEnquiry.fields(f); if(ref){fields['Referral code']=ref.value.trim().toUpperCase();if(!codePattern.test(fields['Referral code'])){status.textContent='Enter a valid referral code.';return;}}
 const current=JSON.stringify(fields);if(f.enquiryContent!==current){f.enquiryContent=current;f.enquiryId=crypto.randomUUID();}
 const result=await MLHEnquiry.withSubmission(f,status,'enquiry',token=>fetch('/api/enquiries',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:f.enquiryId,service:f.dataset.service,fields,consent:true,token})}));
 if(!result||!codePattern.test(result.reference))return;
 document.getElementById('receipt-code').value=result.reference;
 const link=document.getElementById('receipt-link');
 if(link){const target=new URL('/referral-enquiry.html',location.origin);target.searchParams.set('ref',result.reference);link.value=target.href;}
 f.hidden=true;document.getElementById('receipt').hidden=false;document.getElementById('receipt').scrollIntoView({block:'nearest'});
});
const copy=document.getElementById('copy-link');if(copy)copy.addEventListener('click',async()=>{const input=document.getElementById('receipt-link');try{await navigator.clipboard.writeText(input.value);document.getElementById('copy-status').textContent='लिंक कॉपी झाली.'}catch{input.select();document.getElementById('copy-status').textContent='लिंक निवडली आहे; कृपया कॉपी करा.'}});
})();