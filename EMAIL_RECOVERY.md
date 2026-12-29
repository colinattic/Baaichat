# BaaiChat recovery email rollout

Email delivery is disabled unless all three environment variables are configured on the existing Render service:
- `BAAICHAT_EMAIL_ENABLED=true`
- `RESEND_API_KEY`: a Resend sending-only key restricted to the verified sender domain; store as a secret in Render, never in the repo or chat.
- `BAAICHAT_EMAIL_FROM`: a verified email address on baaichat.com or a subdomain (for example security@baaichat.com if that sender domain is verified).

Verify the sender domain and its DNS records in the Resend dashboard before enabling delivery. Do not enable this flag until a real end-to-end verification/reset email can be delivered. The links use the canonical HTTPS website. Emails are sent by the server; no client API key or plaintext link token is stored in the database.

Once enabled, new registrations collect a recovery address and offer verification. Existing accounts may add a recovery email in Account Security by confirming their current password. Existing accounts keep their username/password sign-in. Password recovery requires a verified email and a one-time link. Initial rollout does not support changing an already verified address or reconstructing device encryption keys. Unverified users can continue using the preview; verification specifically enables recovery. Resetting a password revokes all existing sessions; sign in again normally.

The migration only adds nullable account fields, indexes and two recovery tables. Keep the flag off until the sender has been verified. Automated tests use isolated test data and a fake email transport, never a real provider.
