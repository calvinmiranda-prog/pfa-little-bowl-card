# PFA Thiruvananthapuram — Main Website

**Target address:** https://pfa.sunfleurs.com  
**Status:** Planning / implementation branch  
**Repository:** calvinmiranda-prog/pfa-little-bowl-card  
**Branch:** pfa-main-website

## Direction

This branch is for the complete PFA Thiruvananthapuram website. The existing `main` branch and its Little Bowl card deployment are to remain untouched while the replacement is developed and tested.

The Little Bowl Project remains a section of the main PFA website. The existing shareable card is a separate experience and must continue to work at its current address unless PFA explicitly approves a change.

## Proposed public sections

- Home
- About PFA
- Rescue and emergency guidance
- Veterinary hospital and animal welfare services
- Adoption
- Vaccination, sterilisation and Animal Birth Control (ABC)
- Community animal welfare and feeding
- Report cruelty
- Volunteer
- Donations
- Little Bowl Project / Sponsor a Day
- CSR and partnerships
- Contact and location
- Website AI assistant

## Functional requirements

- Responsive, accessible website suitable for mobile users.
- Central PFA knowledge base shared by website chat and WhatsApp.
- Rescue, cruelty, adoption, donation and sponsorship enquiry capture.
- Payment gateway integration only after provider onboarding and verified payment callbacks.
- Donor acknowledgements only after payment is verified; offline payments require authorised manual confirmation.
- Optional annual remembrance reminders and configurable follow-up reminders with consent and opt-out.
- Secure PFA administration dashboard with role-based access and audit trail.
- PFA data, database, authentication, storage and secrets must be isolated from Sunfleurs Sol and all other Sunfleurs customer data.
- No service-role or secret API keys in browser code.
- Row Level Security on all exposed Supabase tables.
- Human approval remains required for rescue dispatch, veterinary decisions, adoption decisions and payment reconciliation.

## Migration and launch safeguards

1. Keep the existing public site and Little Bowl card online during development.
2. Rebuild and verify all public pages and workflows.
3. Confirm PFA ownership/approval of content, contact details, policies and payment account.
4. Test security, mobile usability, forms, notifications, payments and admin access.
5. Plan migration/export of existing sponsorship and donation records before cutover.
6. Connect `pfa.sunfleurs.com` only after PFA approves the tested replacement.
7. Do not renew or depend on the old PFA domain as part of this plan.

## Content verification required

The existing draft knowledge base is a working source, not final public copy. Confirm the postal PIN code, current helpline and hospital hours, vaccination/sterilisation fees, adoption-drive schedule, current services, legal/registration details and all public contact information with PFA before publishing.

## Infrastructure dependency

A separate PFA Supabase organisation/project is required. Existing Supabase projects belong to Sunfleurs and must not store PFA operational or donor data. Create the PFA organisation first, then provision the PFA project in the Mumbai region after checking any applicable cost.

## Brand and privacy

Use PFA branding and approved assets. Keep PFA communications and contact details separate from Sunfleurs business communications. Do not publish private donor, volunteer, rescue or veterinary records.
