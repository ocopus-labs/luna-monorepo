# CERT-In Directions 2022: standing obligations

These are the CERT-In Directions No. 20(3)/2022-CERT-In of 28 Apr 2022, in force since 27 Jun 2022. They apply to Luna now, as a "body corporate" and "service provider".

- Incident reporting (direction (ii), 6 hours) is in `incident-runbook.md`.
- This page covers the standing duties: clock sync, logs and the Point of Contact.
- **[ops]** marks work for whoever runs production. **[user]** marks decisions only the company can make.

Sources: Directions https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf ; FAQs (May 2022) https://www.cert-in.org.in/PDF/FAQs_on_CyberSecurityDirections_May2022.pdf

## 1. Clock synchronisation (direction (i))

> "…shall connect to the Network Time Protocol (NTP) Server of National Informatics Centre (NIC) or National Physical Laboratory (NPL) or with NTP servers traceable to these NTP servers, for synchronisation of all their ICT systems clocks. Entities having ICT infrastructure spanning multiple geographies may also use accurate and standard time source other than NPL and NIC, however it is to be ensured that their time source shall not deviate from NPL and NIC."

**Statement.** Every Luna production host (API containers, database, Redis, workers, the log pipeline) synchronises its clock by NTP to one of the sources below. Logs record UTC with the zone (`Z` or an explicit offset).
- FAQ Q40: IST is not required, "the time zone information shall also be recorded".
- The API writes ISO-8601 UTC timestamps, and Postgres `timestamp(3)` columns hold UTC.

| Source | Hostname |
|---|---|
| NIC | `samay1.nic.in`, `samay2.nic.in` (FAQ Q43) |
| NPL | `time.nplindia.org` (FAQ Q43; NPL's own pages) |
| Cloud provider time service | Allowed for multi-geography infrastructure if it doesn't deviate from NPL/NIC (FAQ Q42). Keep this as the fallback, not the primary. |

**[ops]**
- [ ] Configure `chrony` or `systemd-timesyncd` on every VM or node with `samay1.nic.in`, `samay2.nic.in` and `time.nplindia.org`, plus the provider's source as fallback. Managed database and Redis: confirm in writing that the provider's time source is traceable (keep the provider's statement).
- [ ] Add a monitor that alerts when clock offset exceeds 1 s.
- [ ] Record here when done: host group, config file, date, who.

Some cloud VMs reportedly can't reach `time.nplindia.org` (Feb 2026 forum reports). Use the `samay` servers first.

## 2. Logs: 180 days, produced on demand (direction (iv))

> "…shall mandatorily enable logs of all their ICT systems and maintain them securely for a rolling period of 180 days and the same shall be maintained within the Indian jurisdiction. These should be provided to CERT-In along with reporting of any incident or when ordered / directed by CERT-In."

- **FAQ Q35:** logs "may be stored outside India also as long as the obligation to produce logs to CERT-In is adhered to by the entities in a reasonable time".
- **FAQ Q36:** "logs and records of financial transactions" must stay in India.
- **DPDP Rules 2025:** Rule 6(1)(e) and Rule 8(3) separately require logs relevant to personal data to be kept for **one year**, from about 13 May 2027.

**Requirement (ops):**

| Log | Kept | Where |
|---|---|---|
| API application logs (NestJS; PII-masked, no query parameters: `PRISMA_LOG_QUERIES` off) | 180 days hot (searchable), **≥ 1 year** total (cold archive) | India region (Mumbai) preferred; financial-transaction logs **must** be in India |
| Reverse proxy / load balancer / WAF access logs | same | same |
| Database logs (connections, errors, slow queries; never statements with parameters) | same | same |
| Auth events (Better Auth sign-ins, 2FA, step-up), admin actions | In the database: `platform_audit_logs` (hash-chained, append-only) and `audit_logs` per business. Plus the app log | Database in the India region |
| `audit chain anchor` lines (hourly, `AuditChainService`) | ≥ 1 year | Log store: the external anchor for the audit hash chains |
| Hosting control-plane logs (console logins, IAM changes) | 180 days+ | Provider audit log, exported if retention is shorter |

- **Never log:** request bodies, query parameters, session tokens, phone numbers or emails in clear (use `maskPhone`/`maskEmail`), or decrypted PII.
- The app's log calls follow this already (compliance PR-1). The log store must not add request-body capture.
- **Tamper resistance:** ship logs off the host continuously (stdout to the provider's collector or a log service) into storage the app's credentials can't delete. Object lock / WORM on the archive bucket is recommended.
- **Producing logs:** the runbook §5.1 export step. Requests must come from a CERT-In officer of at least Deputy Secretary rank (FAQ Q38).

**[ops]**
- [ ] Choose the log store and region (decision tracked with the production-region decision, compliance plan gap 18).
- [ ] Set 180-day hot and 1-year (at least) archive retention, with object lock on the archive.
- [ ] Confirm database and backups are in the India region.
- [ ] Test an export of one day's logs for one business, and time it.
- [ ] Record the setup here.

## 3. Point of Contact (direction (iii), Annexure II)

> "…shall designate a Point of Contact to interface with CERT-In. The Information relating to a Point of Contact shall be sent to CERT-In in the format specified at Annexure II and shall be updated from time to time."

Send the details to **info@cert-in.org.in**. All CERT-In directions will go to this person.

**[user] Fill in, send, and record the date sent:**

| Annexure II field | Value |
|---|---|
| Name | _TBD_ |
| Designation | _TBD_ |
| Organisation name | Ocopus Labs (_legal entity name TBD_) |
| Office address | _TBD_ |
| Email ID | _TBD_ (a monitored role mailbox, e.g. security@…, forwarding to the person) |
| Mobile no. | _TBD_ |
| Office phone | _TBD_ |
| Office fax | _TBD or "none"_ |
| Sent to CERT-In on | _TBD_ |
| Last reviewed | _TBD_ (review when the person changes, and yearly) |

Also set the production env `SECURITY_CONTACT_EMAIL` to the security mailbox. The owners' breach notice names it.

## 4. Other directions, for completeness

- **(v)** KYC and record-keeping for data centres, VPS, cloud, VPN, virtual-asset and similar providers. Luna is not one of these. No action.
- **(vi)** Compliance with CERT-In information requests in the format and timeframe given. The PoC (§3) handles these through the runbook roles.
- **Penalty:** IT Act s.70B(7), imprisonment up to one year, a fine up to ₹1 lakh, or both, for failing to provide information or comply.
