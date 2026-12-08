# Website integrations

The production homepage keeps the existing merchant payment link for existing bookings. The new invoice checkout is enabled separately after a successful PayU sandbox test. The live flight and hotel enquiry options still use the existing partner search links or widgets.

## Private enquiry database and email

1. Open the Apps Script project from the business spreadsheet. Install the contents of `enquiry-backend.gs.txt` in Code.gs and replace the Apps Script manifest with `appsscript.json` using Project settings → Show manifest file. The manifest limits Google access to `drive.file` and outbound email. The existing business spreadsheet can open the staff menu. Storage is a separate owner-only workbook created by the backend, with access limited to files the app creates.
2. Set the `ENQUIRY_RECIPIENT` script property to the Google owner's email. Run `provisionScopedStorage` once in the editor after authorizing the limited scopes. It creates a private Operations workbook and Forex Documents folder, saves their identifiers as script properties and generates the signing secret. Use the same secret as `OPERATIONS_SHARED_SECRET` in Cloudflare's secret store. Keep it out of code, build variables, and messages. Add an hourly time-driven trigger for `retryPendingEnquiryEmails`.
3. Deploy the web app to execute as the owner with public invocation enabled. Public invocation permits Cloudflare to reach it. The script checks every private data operation for a valid signature before opening Google Sheets or Drive. Use separate test and production projects to keep their files and signing secrets distinct.
4. Configure the Worker `OPERATIONS_SCRIPT_URL` and create a free Turnstile widget for the deployment hostnames. Set `TURNSTILE_SITE_KEY` and secret `TURNSTILE_SECRET`. For preview tests use a separate widget and a separately provisioned Apps Script project. Set Preview secrets with `wrangler preview secret put` for the preview name if the dashboard does not show its secrets controls. The Worker checks the captcha action and hostname.
5. In preview, submit synthetic Contact Us, Holiday Packages, Forex, Group Tour, Free Quotation, and each travel service form. Verify the displayed reference, one matching row, and the matching owner notification in Gmail. Repeat an interrupted submission using the same reference and confirm one row. Confirm notification retries work when email is unavailable. After production deployment, repeat a synthetic submission from the public hostname. Email delivery has the owner's Apps Script quota. The sheet keeps leads as pending if email fails.

## Forex upload

1. Verify that `provisionScopedStorage` created the Forex folder under the intended owner in the test project. Set `FOREX_UPLOAD_ENABLED=true` in both test environments. Keep production upload disabled until the storage and access tests pass. Use a separate test folder during preview.
2. Reopen the spreadsheet that contains the script for the Maha Laxmi Holidays menu. Select Create Forex upload invitation and enter a recorded Forex enquiry reference. The generated link expires in 24 hours and accepts one file. Send it privately to the intended recipient. Share a separate invitation per additional required file. The file link never appears in the browser response. Staff use the invitation tab and private folder to locate a document by reference.
3. In preview, upload a purpose-generated PDF, check the resulting Drive file as the owner, confirm an unauthenticated viewer cannot open it, retry the same file, then confirm a different file is rejected with the same invitation. Check an expired invitation and an oversized file. Confirm the business has agreed document handling and retention with its authorised Forex provider before collecting real KYC. Treat uploaded documents as untrusted and review using Drive preview.
4. Deploy the tested setup and run a synthetic upload from the production hostname. Do not send genuine KYC documents for testing.

## PayU invoice checkout

1. Keep test and live Apps Script deployments, spreadsheets and webhook URLs separate. Configure `PAYU_ENABLED=true` and `PAYU_MODE=test` on the test Worker and in its Apps Script project. Set PayU merchant `PAYU_KEY` and `PAYU_SALT` as Worker secrets. Never store merchant credentials in the spreadsheet or browser.
2. In PayU's test dashboard use the preview host's `/api/payu/webhook` for payment notifications. Create a sandbox invoice with the spreadsheet menu. The amount in paise is fixed by staff when the invoice is created. Staff send the invoice link privately to the named customer. For previews, replace the URL's origin with the test host and keep its fragment. Do not send test links to customers.
3. Use official PayU sandbox instruments to test a captured payment, failed payment, duplicate callback and provider verification failure. Match the invoice amount and provider reference in the sheet. Confirm the browser return and webhook both reconcile the same transaction. If a payment was interrupted, check the PayU dashboard before requesting another payment for that booking. Old generic merchant links do not carry this integration's invoice references.
4. Confirm the merchant's commercial terms and production access before enabling live payments. Set `PAYU_MODE=live` on both production services, put the live key and salt in Cloudflare, then configure the live callback. Do not incur a test charge without owner approval.

## Other providers

The public affiliate widgets and WhatsApp links are separate from provider APIs. For live fares or room inventory, obtain approved search credentials from a provider with an agreed free allowance before implementing or testing a production adapter. WhatsApp Cloud API requires Meta business account access, an approved number and a server-side token. Confirm pricing and enable only use cases within the free allowance.

## Atomic production deployment

The existing production Worker initially serves static assets. It cannot accept runtime variables in the dashboard until it has Worker code. Set the four live values in the Production Builds environment settings and mark the signing key and Turnstile secret as encrypted build secrets. Use the distinct live Apps Script deployment and the Turnstile widget for the live hostname.

Set the production Deploy command to `node setup/deploy-live.mjs` for this release. The command checks the required values before uploading and uses Wrangler's `--secrets-file` option to add them to the same Worker deployment as the code. Its temporary file stays outside the public assets directory. The command loads no payment credentials and does not switch on the Forex document endpoint. Enable and test these separately after the enquiries release is healthy.

Check the build and domain, submit a synthetic enquiry using the live form, and verify the reference, private spreadsheet row and email. If the enquiry check fails, roll back to the last healthy production Worker version in Cloudflare.

## Private website enquiry dashboard

In staging, configure a single Cloudflare Access self-hosted application to cover the dashboard and API paths on the staging hostname. Allow only the verified owner email. Use the application audience for both paths, and check with an unauthenticated browser that Access blocks both before enabling the Worker configuration.

Set `CRM_ADMIN_ENABLED=true`, `CRM_ADMIN_ORIGIN` to the exact HTTPS staging origin, `CRM_ACCESS_ISSUER` to the HTTPS team hostname with no trailing slash, `CRM_ACCESS_AUD` to the application audience, and `CRM_ADMIN_EMAIL` to the owner email. The Worker also validates the signed Access assertion and independently checks the owner email. Use the staging D1 binding and synthetic data for the first signed-in verification.

Verify owner sign-in and the same sample record on both routes. Verify signed-out requests and a different identity cannot read either route. Keep production disabled until those checks pass and the owner approves the production Access policy. Use a separate application audience and the exact production origin for production. Disable the Worker feature immediately if access or data handling fails.

On staging, use a synthetic enquiry to test the owner edit form and the same-origin `PATCH /api/admin/enquiries` endpoint. The JSON payload takes `id`, `status`, `followUpDate` (ISO calendar date or null), and the last-read `expectedStatus` and `expectedFollowUp`. Try saving from two open tabs to verify stale data is rejected and test clearing the date. Confirm that a request without a valid owner assertion or with a foreign origin cannot update the row. These edits change the existing status and follow-up fields only and do not send email.
