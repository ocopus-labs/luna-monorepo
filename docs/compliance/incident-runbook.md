# Security incident and personal-data breach runbook

- **Owner:** the Incident Lead on duty (see §4). Until roles are named, the founder.
- **Applies to:** every security incident affecting Luna (the API, web and native apps, the database, backups, logs, sub-processors, staff devices).
- **Tooling:** Admin › Incidents (the breach register, `security_incidents`), Admin › Audit log › Verify integrity, and the owners' notice tool on each incident.
- **Status:** v1, 17 Oct 2026 (compliance PR-6). Review after every real incident and every drill, and at least every six months.

> This runbook is an engineering procedure, not legal advice. Items marked **[legal]** need counsel's sign-off. Sources are in §9.

---

## 0. The first ten minutes

1. **Log it.** Admin › Incidents › *Log incident*. Set *Detected* to when we first noticed it (an alert, a report, a support ticket), not when we were sure. CERT-In's 6 hours run from here.
2. **Pick a severity** (§2) and *whose data* (§3). That decides which clocks start.
3. **Open a private channel** (incident chat plus a call) and name the Incident Lead.
4. **Preserve evidence before you fix anything** (§5). Don't reboot, wipe, or redeploy over a compromised host until it has been imaged or snapshotted.
5. **Contain** (§5.3) and set *Contained* when the leak or access has stopped.

If unsure whether it's an incident, log it as **Sev 4** and drill. Logging a false alarm costs nothing. Missing CERT-In's 6 hours is an offence (IT Act s.70B(7)).

---

## 1. What counts

- **Security incident:** any of the 20 types in CERT-In Directions Annexure I. The register's *Type* list is exactly that annexure plus "Other". It includes unauthorised access, data breach, data leak, attacks on servers and on cloud systems, malicious code, phishing and DDoS.
- **Personal data breach** (DPDP Act s.2(u)): "any unauthorised processing of personal data or accidental disclosure, acquisition, sharing, use, alteration, destruction or loss of access to personal data, that compromises the confidentiality, integrity or availability of personal data".
  - There is no materiality threshold. Losing access to personal data (ransomware, a deleted table with no backup) counts.
- **Audit-log integrity failure:** *Verify integrity* reports a broken chain (`docs/compliance/audit-log-integrity.md`). Treat it as **Sev 2** until explained.

## 2. Severity

| Sev | Meaning | Examples | Response |
|---|---|---|---|
| **1** | Confirmed breach of personal data, or active compromise | Database or backup exposed; an attacker inside production; a decryption key leaked together with ciphertext | All hands. The Incident Lead runs it continuously until contained. Every clock in §3 applies. |
| **2** | Likely breach, or a compromise of a system holding personal data | Leaked API key or session with write access; audit chain broken; sub-processor reports a breach affecting us | Same day. Treat as Sev 1 until ruled out. |
| **3** | Security incident with no personal data involved | DDoS; website defacement; phishing that caught no credentials | Within working hours. CERT-In still applies if it's an Annexure I type. |
| **4** | Suspicious and unconfirmed | Odd login pattern; a scanner hitting us; a vague report | Investigate within 24 h. Upgrade or close. |

Upgrade freely and never downgrade without a written reason in the summary. Severity drives urgency only. The legal clocks are driven by §3.

## 3. Clocks

The register computes these from *Detected* and *Confirmed* (`incidentClocks` in `@ocopus/domain`) and counts them down on the incident page. Filling the matching timestamp stops a clock.

| Clock | Deadline | Runs from | Applies when | Basis |
|---|---|---|---|---|
| **CERT-In report** | **6 hours** (statutory) | *Detected* ("noticing such incidents or being brought to notice") | Any Annexure I incident, whoever's data | CERT-In Directions 28 Apr 2022, dir. (ii). In force since 27 Jun 2022. |
| **Affected restaurants** (we are their processor) | Without undue delay. **Internal target 24 h** | *Confirmed* | Restaurant guest data involved | DPDP s.8(1), (2), (5) put the duty on the restaurant, which depends on our facts. GDPR Art. 33(2) for EU tenants. Our DPA (PR-5) will commit to this. |
| **Data Protection Board intimation** | Without delay. **Internal target 24 h** | *Confirmed* | Our own (fiduciary) users' data, and Luna became aware **on or after 13 May 2027** | DPDP Rules 2025 Rule 7(2)(a) |
| **Board detailed report** | **72 hours** (statutory), or longer if the Board allows it in writing | *Confirmed* ("becoming aware") | Same as the row above | Rule 7(2)(b) |
| **Our affected users** | Without delay. **Internal target 72 h** | *Confirmed* | Staff, owner, billing or EndCustomer data | Rule 7(1) from 13 May 2027. Before that it's still owed under SPDI Rule 8 and our privacy page. |
| **EU controller** | Without undue delay | *Confirmed* | An EU tenant's data (when we have one) | GDPR Art. 33(2), Art. 28(3)(f) |

Notes:
- **Roles.**
  - For restaurants' guests (Customer, order contact copies, reservations, waitlist, deliveries, campaigns), Luna is a **processor**. The restaurant tells its guests and, from May 2027, the Board. We tell the restaurant, quickly and with facts, and help.
  - For staff, owners, billing identity, EndCustomer and AI transcripts, Luna is the **fiduciary** and does all of it itself.
  - Pick *Both* when both kinds of data are involved.
- **DPDP commencement.** Rule 1(4) brings Rules 3 and 5–16 (including Rules 6 and 7) into force eighteen months after publication on 13 Nov 2025. We plan for **13 May 2027**; some sources say 14 May. A MeitY proposal (Jan 2026) to compress this to 12 months hadn't been adopted as of Oct 2026. **[watch]**
- **Board channel.** The Data Protection Board has published no breach-intimation portal, email or form as of Oct 2026. Until it does, intimation goes by the channel the Board names (check before May 2027). Record the address used in the summary. **[ops: re-check quarterly]**
- **Partial information.** CERT-In accepts information "to the extent available at the time of reporting", with more to follow (FAQ Q30). GDPR allows phases (Art. 33(4)). Never hold a report back to make it complete.

## 4. Roles

| Role | Who (fill in) | Does |
|---|---|---|
| **Incident Lead** | _TBD_ | Owns the register entry and the clocks, decides severity, approves every external notice. |
| **CERT-In Point of Contact** | _TBD_ (see `cert-in-hygiene.md` §3) | Files the CERT-In report and receives CERT-In directions. |
| **Grievance Officer / privacy contact** | _TBD_ (SPDI Rule 5(9), DPDP Rule 9) | Named in user notices as the person who answers questions (Rule 7(1)(e)). |
| **Tech lead** | _TBD_ | Evidence, containment, eradication, key rotation, root cause. |
| **Comms** | _TBD_ | Drafts notices from §6, owns replies to owners and users. |
| **Counsel** | _TBD_ | Reviews Board and user notices for Sev 1/2. Advises on insurance notice. |

One person may hold several roles. The Incident Lead and the person doing containment should differ for Sev 1.

## 5. Handling

### 5.1 Evidence, before changing anything
- **Database:** take a snapshot now (provider snapshot or `pg_dump` to an encrypted bucket with restricted access). Record its id in the summary.
- **Audit logs:** run *Verify integrity* for affected businesses and the platform log. The result is itself audited. Keep the hourly `audit chain anchor` lines from the log store (they prove the chain heads at the time).
- **Logs:** export the API, proxy and auth logs for the window from the log store (`cert-in-hygiene.md` §2). CERT-In may ask for them and they must exist for 180 days. Put a legal hold on that range so retention doesn't delete it.
- **Hosts:** snapshot or image a compromised VM or container before stopping it. Keep a list of hashes of what you collected.
- **People:** write down who did what, when, in the incident channel. The channel export becomes part of the record.
- **Never** copy guest or staff personal data into the incident chat, tickets or the register. Use ids, counts and categories. The register strips anything that looks like an email or phone number from its free text, and the rest goes into owners' emails as written.

### 5.2 Assess
- What data, whose (role, §3), how many people (counts), which businesses (ids), since when.
- Was the data encrypted?
  - `Customer` PII is AES-256-GCM.
  - The order contact copies are not yet (PR-2).
  - A leak of ciphertext without `FIELD_ENCRYPTION_KEY` is lower harm. A leak of both is full exposure.
- Record each answer in *Scope* on the incident page.

### 5.3 Contain and eradicate
- Revoke what leaked: sessions, API keys, device registrations (Settings › Devices revoke), webhook secrets, gateway keys.
- Rotate secrets: database password, `BETTER_AUTH_SECRET` (signs everyone out), provider API keys.
- **Encryption keys** (`FIELD_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`): rotation needs the versioned envelope and re-encrypt job from compliance PR-2. **TODO (PR-2): `docs/compliance/key-rotation.md`.** Until it ships, a key leak means a flag-day re-encrypt under maintenance mode. Plan it with the tech lead and don't improvise.
- Close the hole: patch, firewall, revoke the public link, remove the bad deploy.
- Turn on maintenance mode (Admin › Maintenance) if continuing to serve would keep leaking.

### 5.4 Recover and close
- Restore from known-good backups if needed. Verify integrity again.
- Fill every timestamp, then set status *Resolved* and, once the follow-ups are tracked, *Closed* with **closure notes** (root cause, what changed so it can't recur, follow-up tickets). The register refuses to close without notes.
- Hold a blameless post-incident review within 5 working days for Sev 1/2, and update this runbook.

## 6. Templates

Fill the placeholders `{…}`. Don't paste personal data into any of them except the recipient's own details in a user notice.

### 6.1 CERT-In incident report (within 6 h)

Send by email to **incident@cert-in.org.in**.
- Phone: **1800-11-4949**. Fax: **1800-11-6969** (Directions) or **+91-11-24368546** (form).
- The form is optional: "in the communication itself or in any other readable form" is accepted.
- Attach the form (`https://www.cert-in.org.in/PDF/certinirform.pdf`) when time allows.
- Send what is known and follow up.

```
Subject: Cyber security incident report — {organisation} — {INC reference}

1. Reporter
   I am: the affected entity
   Organisation: Ocopus Labs ({legal entity name}), operator of Luna
   Name & role: {name}, {role}  (CERT-In Point of Contact)
   Contact no.: {phone}   Email: {email}
   Address: {registered office address}

2. Incident
   Affected entity (if different): {or "same"}
   Incident type (Annexure I): {e.g. xii. Data Leak; xviii. cloud systems}
   Critical to the organisation's mission: {Yes/No} — {one line}

3. Affected system
   Domain/URL: {e.g. api.<domain>}
   IP address(es): {public IPs}
   Operating system: {e.g. Linux (container)}
   Make/model/cloud: {hosting provider, region e.g. ap-south-1 (Mumbai)}
   Affected application: Luna POS API (NestJS), PostgreSQL {version}
   Location of affected system: {city, region, country}
   Network / ISP: {provider}

4. Description
   {What happened, in 3–6 lines, no personal data. What data categories,
    approximate counts.}
   Occurrence date & time: {dd/mm/yyyy hh:mm} {time zone}
   Detection date & time:  {dd/mm/yyyy hh:mm} {time zone}
   Actions taken so far: {containment steps}

5. Logs
   Logs for the period are preserved and will be provided on request
   (Direction (iv)).

We will send further information as it becomes available.
```

Record *Reported to CERT-In* and the acknowledgement or reference on the incident.

### 6.2 Data Protection Board

Applies from 13 May 2027, for fiduciary data only. Send it through the channel the Board publishes.

**(a) Intimation, without delay (Rule 7(2)(a)):**
```
Intimation of personal data breach — Ocopus Labs (Luna) — {INC reference}

Description of the breach:
  Nature:   {what happened}
  Extent:   {categories of personal data; approx. number of Data Principals}
  Timing:   occurred {date time}, became aware {date time}
  Location of occurrence: {system / provider / region}
  Likely impact: {consequences for Data Principals}
Contact: {Grievance Officer name, email, phone}
A detailed report will follow within 72 hours of our becoming aware.
```

**(b) Detailed report, within 72 h of becoming aware (Rule 7(2)(b)).** If more time is needed, request it in writing before the 72 h expire.
```
Detailed report — {INC reference}
(i)   Updated and detailed information on the description above: {…}
(ii)  Broad facts — events, circumstances and reasons leading to the breach: {…}
(iii) Measures implemented or proposed to mitigate risk: {…}
(iv)  Findings regarding the person who caused the breach: {…or "under investigation"}
(v)   Remedial measures taken to prevent recurrence: {…}
(vi)  Report on intimations given to affected Data Principals:
      {how many, when, by what channel; attach the template used}
```

### 6.3 Affected restaurants (owners) — the notice tool

On the incident: *Notify owners* emails every owner of every affected business (the business's owner and every active owner-role member) the template below.
- It logs one `security_incident_notices` row each, holding a user id and the outcome, never the address.
- It skips owners already told, so a retry reaches only the rest.
- It needs a fresh 2FA code.
- A drill, or `MAIL_DELIVERY=off`, records `suppressed` and sends nothing.

The tool fills in everything except *what we have done* and *what you can do*. Use *Show preview* before sending. The rendered email:

```
Subject: Security notice for {business} ({INC reference})

Security notice: {INC reference}

We are writing to tell you about a security incident at Luna that affects
data we hold for {business}. Our reference is {INC reference}; please quote
it in any reply.

What happened: {CERT-In type}. {summary}

When: it began {occurred}, we detected it {detected} and confirmed it
{confirmed}.

Data involved: {data categories}. About {n} guest records across the
affected businesses.

What we have done: {measures}

What you and your guests can do: {recommended steps}

For your guests' data, {business} is the data fiduciary and Luna is your
data processor. Depending on what was affected, you may need to tell your
guests and, once the DPDP Rules apply, the Data Protection Board. We will
give you whatever facts you need for that and will keep you updated as we
learn more.

Questions: reply to this email or write to {SECURITY_CONTACT_EMAIL or support}.
```

Set `SECURITY_CONTACT_EMAIL` in production to the monitored security or grievance mailbox (it falls back to the support address).

### 6.4 Our affected users (fiduciary): Rule 7(1) fields

Send through their account (in-app announcement targeted to them) **and** the email registered with us. Use "concise, clear and plain" language.

```
Subject: Important: a security incident affecting your Luna account

{Name},

What happened (Rule 7(1)(a)): On {date}, {nature of the breach}. It affected
{which of your data: e.g. your name, email and sign-in sessions}. It was
{ongoing between … and …}.

What it could mean for you (7(1)(b)): {likely consequences, e.g. phishing
emails that look like they come from us}.

What we have done (7(1)(c)): {measures taken and being taken}.

What you can do (7(1)(d)): {e.g. change your password, turn on two-step
verification, ignore messages asking for your password or OTP}.

Questions (7(1)(e)): {Grievance Officer name}, {email}, {phone}. Reference
{INC reference}.

— Ocopus Labs, makers of Luna
```

Record *Users notified* on the incident when the batch has gone out. For large batches, send in chunks through the mail service, never a CC list.

### 6.5 EU controller (GDPR Art. 33(2), 33(3))

When an EU tenant is affected, adapt §6.3 and add:
- the categories and approximate number of data subjects and of records;
- the name and contact of our contact point;
- the likely consequences;
- the measures taken or proposed.

## 7. After every incident
- [ ] All timestamps filled; clocks show *Done* or *Doesn't apply*.
- [ ] Owners' notice log shows every affected business (*No reachable owner* followed up by phone).
- [ ] Integrity verified for affected businesses and the platform log.
- [ ] Evidence (snapshots, log exports, channel export) stored with restricted access, and its location written in the summary.
- [ ] Closure notes written; follow-ups ticketed; runbook updated.
- [ ] Insurance notified if cover exists **[ops]**.

## 8. Tabletop drill record

Run a drill at least **twice a year** and after any change to this runbook or the register. Use a **Tabletop drill** incident: it has the same clocks and screens and never emails anyone.

The automated version is `apps/api/test/incident-drill.e2e-spec.ts`. It runs on `pos_test`, walks the steps below and asserts each one. Run it before a human drill.

### Drill 1: 17 Oct 2026 (compliance PR-6)

- **Scenario:** a nightly database backup was readable from a public URL for about two hours. It held guest contacts (processor) and two staff accounts (fiduciary). Severity Sev 1, type *Data leak*, whose data *Both*.
- **Where:** `pos_test`, via `test/incident-drill.e2e-spec.ts` (passed).

| Step | Drill time (t0 = detected) | Result |
|---|---|---|
| Logged as drill | t0, confirmed t0 + 1 h | Reference `INC-YYYYMMDD-XXXX` issued. Clocks started: CERT-In (due t0 + 6 h), owners (t0 + 25 h), users (t0 + 73 h). Board clocks show *Doesn't apply: DPDP Rule 7 applies to breaches Luna becomes aware of from 13 May 2027.* |
| Scope | t0 + 1 h | Summary, occurred (t0 − 2 h), 120 guest records, 2 staff accounts, categories *guest contact* and *staff identity* |
| CERT-In report | t0 + 4 h | Template §6.1 filled. *Reported to CERT-In* set with reference `DRILL-CERTIN-0001`, inside 6 h |
| Contained | t0 + 2 h | Status *Contained* |
| Owners' notice | t0 + 4 h | Preview: 1 business, 1 owner (a manager in the same business correctly not included). Sent as a drill: 0 emailed, 1 recorded `suppressed / DRILL`. *Owners notified* stamped by the tool |
| Users' notice | t0 + 4.5 h | Template §6.4 filled. *Users notified* set |
| Close | t0 + 5 h | Refused without notes. Closed with root cause and fix. Every clock *Done* or *Doesn't apply* |
| Audit trail | — | Six platform audit rows (`created`, `updated` ×2, `tenants_notified`, `updated` ×2). None carries the summary, notes or any address |

- **Findings:**
  - (1) The Board channel doesn't exist yet. §3 says to re-check quarterly.
  - (2) Roles in §4 are unnamed: **user action.**
  - (3) Key rotation depends on PR-2.
  - (4) Owners with no email (anonymised) show as *No reachable owner*, which needs a phone follow-up. This is now in §7.
- **Next drill:** with named people, before the first paying multi-outlet customer and no later than **April 2027**. Add a human walk-through: the Incident Lead drafts the CERT-In email from §6.1 against a stopwatch.

## 9. Sources

- CERT-In Directions No. 20(3)/2022-CERT-In, 28 Apr 2022, under IT Act s.70B(6). Directions (i) NTP, (ii) 6 h, (iii) Point of Contact and Annexure II, (iv) 180-day logs, Annexure I incident types. https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf
- CERT-In FAQs (May 2022): Q30 partial information, Q31 third-party systems, Q35 logs may be stored abroad if produced in reasonable time, Q36 financial-transaction logs in India, Q40/Q42/Q43 NTP. https://www.cert-in.org.in/PDF/FAQs_on_CyberSecurityDirections_May2022.pdf
- CERT-In incident reporting form: https://www.cert-in.org.in/PDF/certinirform.pdf
- IT Act s.70B(7) penalty: up to one year's imprisonment or a fine up to ₹1 lakh, or both (quoted in the FAQ above).
- DPDP Act 2023: s.2(u), s.8(1), (2), (5), (6); Schedule items 1 (₹250 cr) and 2 (₹200 cr). https://www.meity.gov.in/static/uploads/2024/06/2bf1f0e9f04e6fb4f8fef35e82c42aa5.pdf
- DPDP Rules 2025, G.S.R. 846(E), 13 Nov 2025: Rule 1(2)–(4) commencement, Rule 6(1)(c), (e), (f), Rule 7(1), 7(2), Rule 8(3). https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf
- 12-month compression proposal (not adopted as of Oct 2026): https://dpdprules.org/blog/dpdp-18-months-to-12-months-proposal
- GDPR Arts. 28(3)(f), 33, 34: https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R0679
- SPDI Rules 2011, Rule 5(9) (Grievance Officer; in force until DPDP s.44(2) commences, about 13 May 2027).
