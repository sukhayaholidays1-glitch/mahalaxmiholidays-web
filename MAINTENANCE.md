# Maha Laxmi Holidays — maintenance and recovery

Budget: domain renewal only; do not enable paid products or overage billing without owner approval. Free tiers and quotas may change. No uptime or absolute security guarantee.

## Monthly checks
- Confirm HTTPS, domain expiration, Cloudflare deployment and DNS.
- Test homepage, visa, airport transfer, insurance, activities and enquiry delivery using dummy data only.
- Review GitHub changes and third-party dependencies. Keep credentials and customer records out of the public repository.
- Check Google storage and Apps Script quotas; keep document uploads disabled until authenticated end-to-end security tests pass.
- Export an encrypted offline backup of private business records and keep a local Git clone. Never commit private records.

## Account protection
Enable MFA on registrar, GitHub, Cloudflare and Google; retain recovery codes offline. Limit write access. Review DNS and account access periodically.

## Recovery
If a release breaks the site, use Cloudflare Pages deployment rollback to a known-good release and revert the offending Git commit. If hosting changes, redeploy the static site from GitHub to an available free host and update DNS. If compromised, revoke sessions and rotate affected secrets, investigate access and restore verified clean files. Do not expose customer records during recovery.

## Current limitations
Existing _headers includes HTTPS and browser security headers; CSP is report-only. Verify deployed headers before claiming enforcement. Enquiry mailto/WhatsApp handoffs require customer send; automatic delivery and secure Forex uploads are pending.
