# Website integrations

The production homepage keeps the existing merchant payment link for existing bookings. The new invoice checkout is enabled separately after a successful PayU sandbox test. The live flight and hotel enquiry options still use the existing partner search links or widgets.

## Private enquiry database and email

1. Use the existing Maha Laxmi Holidays Customer Enquiries spreadsheet in the owner's My Drive root. Keep it private to the owner. Open Extensions → Apps Script, use a dedicated container-bound project, and install the contents of `enquiry-backend.gs.txt`.
2. Set script properties `SHEET_ID`, `ENQUIRY_RECIPIENT` and `OPERATIONS_SHARED_SECRET`. Use a random secret of at least 32 characters and set the same value as a Cloudflare Worker secret. Keep it out of code and messages. Authorize the script with the owner account. Add an hourly time-driven trigger for `retryPendingEnquiryEmails`.
3. Deploy the web app to execute as the owner with public invocation enabled. Public invocation permits Cloudflare to reach it. The script authenticates every request with a short-lived signed request before opening Google Sheets or Drive. Do not deploy a version with the signature check removed.
4. Configure the Worker `OPERATIONS_SCRIPT_URL` and create a free Turnstile widget for the deployment hostnames. Set `TURNSTILE_SITE_KEY` and secret `TURNSTILE_SECRET`. For preview tests use a separate widget and private test spreadsheet. The Worker checks the captcha action and hostname.
5. In preview, submit synthetic Contact Us, Holiday Packages, Forex, Group Tour, Free Quotation, and each travel service form. Verify the displayed reference, one matching row, and the matching owner notification in Gmail. Repeat an interrupted submission using the same reference and confirm one row. Confirm notification retries work when email is unavailable. After production deployment, repeat a synthetic submission from the public hostname. Email delivery has the owner's Apps Script quota. The sheet keeps leads as pending if email fails.

## Forex upload

1. Verify the intended owner controls the existing private Forex KYC folder at the root of My Drive. Set `FOREX_FOLDER_ID` in Apps Script and `FOREX_UPLOAD_ENABLED=true` in both test environments. Keep production upload disabled until the storage and access tests pass. Use a separate test folder during preview.
2. Reopen the spreadsheet for the Maha Laxmi Holidays menu. Select Create Forex upload invitation and enter a recorded Forex enquiry reference. The generated link expires in 24 hours and accepts one file. Send it privately to the intended recipient. Share a separate invitation per additional required file. The file link never appears in the browser response. Staff use the invitation tab and private folder to locate a document by reference.
3. In preview, upload a purpose-generated PDF, check the resulting Drive file as the owner, confirm an unauthenticated viewer cannot open it, retry the same file, then confirm a different file is rejected with the same invitation. Check an expired invitation and an oversized file. Confirm the business has agreed document handling and retention with its authorised Forex provider before collecting real KYC. Treat uploaded documents as untrusted and review using Drive preview.
4. Deploy the tested setup and run a synthetic upload from the production hostname. Do not send genuine KYC documents for testing.

## PayU invoice checkout

1. Keep test and live Apps Script deployments, spreadsheets and webhook URLs separate. Configure `PAYU_ENABLED=true` and `PAYU_MODE=test` on the test Worker and in its Apps Script project. Set PayU merchant `PAYU_KEY` and `PAYU_SALT` as Worker secrets. Never store merchant credentials in the spreadsheet or browser.
2. In PayU's test dashboard use the preview host's `/api/payu/webhook` for payment notifications. Create a sandbox invoice with the spreadsheet menu. The amount in paise is fixed by staff when the invoice is created. Staff send the invoice link privately to the named customer. For previews, replace the URL's origin with the test host and keep its fragment. Do not send test links to customers.
3. Use official PayU sandbox instruments to test a captured payment, failed payment, duplicate callback and provider verification failure. Match the invoice amount and provider reference in the sheet. Confirm the browser return and webhook both reconcile the same transaction. If a payment was interrupted, check the PayU dashboard before requesting another payment for that booking. Old generic merchant links do not carry this integration's invoice references.
4. Confirm the merchant's commercial terms and production access before enabling live payments. Set `PAYU_MODE=live` on both production services, put the live key and salt in Cloudflare, then configure the live callback. Do not incur a test charge without owner approval.

## Other providers

The public affiliate widgets and WhatsApp links are separate from provider APIs. For live fares or room inventory, obtain approved search credentials from a provider with an agreed free allowance before implementing or testing a production adapter. WhatsApp Cloud API requires Meta business account access, an approved number and a server-side token. Confirm pricing and enable only use cases within the free allowance.
