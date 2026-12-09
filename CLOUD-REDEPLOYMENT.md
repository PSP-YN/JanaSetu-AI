# Cloud redeployment and recovery

This file records how to recreate the hosted deployment for **JanaSetu AI**. It contains no credentials or secret values.

## Source of truth
- Git repository: https://github.com/PSP-YN/JanaSetu-AI
- Associated Vercel projects: `janasetu-ai` (Primary) and `jana-setu-ai` (secondary account).
- Associated Supabase project: `qjiuclkhvxbnojdysmmp` (API-connected account).
- Keep the source repository and history; cloud cleanup does not require deleting GitHub code.

## Redeploy
1. Recreate the Vercel project(s) and connect this repository's `main` branch.
2. Use the Next.js framework preset and confirm build/output settings against `package.json` and `next.config.*`.
3. Recreate environment variables from `.env.example` and application docs; retrieve secret values from an authorized password manager/backup. Never commit secrets.
4. Recreate Supabase in the intended region and PostgreSQL version. Apply the checked-in migrations and seed data before enabling traffic.
5. Update Supabase URL/keys, OAuth redirects, CORS, webhooks, and custom domains in the relevant provider settings.
6. Run the repository's tests, verify health/critical flows, deploy a preview, then promote to production.

## Recovery checklist
- [ ] Clean checkout build passes.
- [ ] Environment variable names and secret values are restored securely.
- [ ] Database migrations and seeds complete.
- [ ] Auth callbacks, CORS, webhooks, and domains are updated.
- [ ] Critical user flows and logs are verified.

Cloud deletion does not preserve production data, provider secrets, domains, or third-party configuration. Back up those separately before retiring resources.
