## Change and use case

## Version and test environment

## Reproduction and verification

Record commands and results. Name any unverified paths. Use fictional screenshots and remove credentials, private URLs, personal data and raw logs from attachments.

## Checklist

- [ ] New or changed routes are classified in `apps/server/src/auth/access.ts` and have a negative test (wrong role, other project, expired token)
- [ ] Inputs are validated with limits; external calls have timeouts
- [ ] No secrets, personal data, private URLs or raw logs in code, tests, docs or attachments
- [ ] Texts exist in German and English; documentation and `CHANGELOG.md` are updated
- [ ] Migrations are additive and the upgrade from the last release is tested
