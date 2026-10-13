# NAT-01: accounts, app ids and signing keys (owner runbook)

Status: **runbook, docs only.** No code changes.
Date: 2026-10-13. Links, prices and rules were checked on this date. Sources are in §9, cited as `[n]`.
Product: **Luna**, made by **Ocopus Labs**.
Parent plan: [`docs/frontend/design/native-apps-brief.md`](../frontend/design/native-apps-brief.md) (branch `docs/native-apps-brief`), item NAT-01 and decision D-N19.

This page is for the owner. You don't need to be a developer to follow it. It covers four things:

1. The accounts to open, in order, with costs and waiting times (§1–§3).
2. The app ids. They **can never change** after the first upload, so they are decided here once (§4).
3. The store name, and a name clash we found (§5).
4. Where the signing keys and secrets live, who has a copy, and what happens if one is lost (§6).

The native apps themselves are post-launch (D-N21). These accounts are pre-launch only because verification takes weeks.

---

## 0. Your to-do list, in order

Costs are what the vendor charges today. Rupee figures for dollar prices use about ₹96 to $1 (Sept 2026 rate [3]). Your bank may add a forex fee, and GST may apply. Ask the CA how to book them.

| # | Step | Cost | Typical wait | Needs |
|---|---|---|---|---|
| 1 | Check that Ocopus Labs is a registered company (§1.1) and collect its papers | — | — | — |
| 2 | Register the domain `ocopuslabs.com` (§1.2) | about ₹1,000–1,500 a year (estimate; depends on the registrar) | minutes | 1 |
| 3 | Google Workspace on that domain: your own mailbox and a shared `dev@` mailbox (§1.3) | ₹270 per user per month + 18% GST on an annual plan (list price, from resellers) [18] | an hour | 2 |
| 4 | A real, working website on `ocopuslabs.com` (§1.4) | — (the marketing site) | — | 2 |
| 5 | D-U-N-S number (§2.1) | **free** [1][2] | up to 5 business days, plus up to 2 more for Apple to see it [1] | 1 |
| 6 | Google Play organisation account (§2.2) | **$25 once** (≈ ₹2,400) [4] | a few days to a few weeks | 3, 5 |
| 7 | Apple Developer Program, organisation (§2.3) | **$99 a year** (≈ ₹9,500), shown in rupees in the app [6][7] | days to weeks | 3, 4, 5, an iPhone/iPad/Mac |
| 8 | Password manager and two encrypted USB drives for keys (§6.1) | a business password manager (check the vendor's price) + two USB drives | an hour | 3 |
| 9 | Firebase project and FCM service account (§3.1) | **free** | an hour | 3 |
| 10 | Reserve the ids: Apple App ID, App Store name (§4.4) | free | minutes | 7 |
| 11 | APNs key for iPhone push (§3.2) | free (part of Apple's $99) | minutes | 7 |
| 12 | Sunmi partner account and developer status (§2.4) | no fee published (we found none) | about 1 working day per review step | 1, 3 |
| 13 | iMin partner account (§2.5) | no fee published (we found none) | not published | 3 |
| 14 | Trademark search and filing for "Luna" in India, with a lawyer (§5.3) | ₹4,500 per class online for a startup or small enterprise, else ₹9,000 [21] + lawyer fees | months | 1 |
| 15 | **Later** (when the desktop app is built, TAURI-04): Windows code-signing certificate (§6.4) | about $130–250 a year + cloud signing $0–240 a year [14][15][16] | a few business days | 5 |

Do steps 1–7 now. They take the longest, and nothing else can start without them. Step 15 waits: certificates now last at most 459 days [16], so buying early wastes the year.

---

## 1. Before you start

### 1.1 The company must be a legal entity

Apple and Google sign contracts with a company, not a brand.

- Apple accepts a corporation, limited partnership or LLC. It **does not accept** trade names, "doing business as" names or branches [1][6]. A sole proprietorship has to enroll as an individual [1].
- So Ocopus Labs should be a **Private Limited company** (safest). An LLP is also a legal entity; if that is what you have, confirm with Apple support before you pay.
- If Ocopus Labs is not incorporated yet, do that first. Everything below depends on it.

Keep these ready as PDFs:

- Certificate of Incorporation (MCA).
- Company PAN.
- GST certificate, if you have one (optional for D-U-N-S [2]).
- Udyam (MSME) certificate, if you have one. It is free and online, and a guide says D&B in India accepts it readily [19]. It also halves the trademark fee (§5.3).
- Registered office address proof (a utility bill or the rent agreement).
- Your own PAN and Aadhaar or passport, as director.

**Use one spelling everywhere.** Write the legal name exactly as on the MCA certificate, for example `OCOPUS LABS PRIVATE LIMITED`, and the same address. Google can restrict the account, and remove all apps, if the payments profile doesn't match the D&B record [5]. A mismatch with the D-U-N-S record is a common rejection reason [5].

### 1.2 Register the domain

- `ocopuslabs.com` was **not registered** when we checked on 2026-10-13 (the `.com` registry returned "not found"). `ocopus.com` belongs to someone else.
- Register `ocopuslabs.com` now, in the company's name, with auto-renew on. Keep the registrar login in the password manager (§6.1).
- Why it matters:
  - Apple needs a work email on the company's domain and a website on it [6].
  - Google Play shows the company website [5].
  - Phone app links (Android App Links, iOS Universal Links) need files on the domain later.
  - Our app ids start with `com.ocopuslabs` (§4). An id only has to be unique; you don't have to own the domain. But owning it stops anyone else from using the name, and it's cheap.

### 1.3 Company logins, not personal ones

Every account below must belong to the company. If it sits on someone's personal Gmail or iCloud and that person leaves, the apps leave with them.

- Set up **Google Workspace** on `ocopuslabs.com` [18].
- Create two users:
  - `rohit@ocopuslabs.com`: you, by name. Apple needs a real person's legal first and last name for the Account Holder [6].
  - `dev@ocopuslabs.com`: a shared company account. It **owns** the Google Play Console, Firebase and Google Cloud, Sunmi and iMin. People are added to those as members with their own logins.
- Turn on 2-step verification for both. Store the backup codes in the password manager.
- Never sign up for these with a personal address.

### 1.4 A real website

Apple checks that the website is "publicly available and functional" on the company domain. A social media page or a "coming soon" registrar page is rejected [6]. Put the marketing site (`apps/marketing`) on `ocopuslabs.com` first, with:

- the company's legal name and address,
- a contact email on the domain,
- a privacy policy page (the store forms need its URL anyway).

---

## 2. The accounts

### 2.1 D-U-N-S number (free)

A D-U-N-S number is a nine-digit company id from Dun & Bradstreet. Apple and Google both use it to check that the company is real. **One number serves both.**

- **Where:** Apple's free lookup tool: <https://developer.apple.com/enroll/duns-lookup/> [1]. Search first: the company may already have one. If not, request one from the same tool. D&B India also has a form at <https://www.dnb.co.in/duns/get-a-duns>; choose "Apple Developer" as the reason [2].
- **You enter:** legal name, headquarters address, mailing address, your work contact [1]. D&B may phone you about the business type or staff count [1].
- **Cost:** free [1][2]. Don't pay anyone to speed it up: Apple says paying does not shorten its wait [1].
- **Time:** up to 5 business days from D&B, then up to 2 more days before Apple can see it [1]. Google says to allow up to 30 days [5]. If D&B takes more than 2 weeks, email them through Apple's page [1].
- **Gotchas in India:**
  - The name and address must match the MCA certificate exactly (§1.1). Google gives only a few tries to enter the number correctly [5].
  - The error "not listed as a legal entity" means D&B has you as a sole proprietorship or hasn't verified you. Email D&B your incorporation papers [1].
  - Requests for anything other than Apple can take up to 30 business days in India [2]. Always use the Apple route.
- **Who owns it:** the company. Write the number into the password manager entry for "Company ids".

### 2.2 Google Play organisation account ($25 once)

- **Where:** <https://play.google.com/console/signup>, signed in as `dev@ocopuslabs.com` [4][12].
- **Choose "Organization".** Personal accounts created after November 2023 must run a closed test with testers for weeks before they can publish [4][24]. Organisation accounts are exempt [24].
- **You need** [5]:
  - the D-U-N-S number (you can't create an organisation account without it),
  - the organisation name, address, phone and website,
  - a contact name,
  - a developer email and phone that are **shown publicly** on Google Play.
- **Pay:** $25 once by credit or debit card (Visa, Mastercard, Amex; **no prepaid cards**) [4]. Use a company card that allows international payments.
- **Verify:** emails and phones get one-time codes [5]. Google may ask for an official company document and your government ID [5][23]. If the ID or card is invalid, the fee is not refunded [4].
- **Time:** usually a few days once documents are in [23]. The native brief planned 2–4 weeks to be safe.
- **Gotchas:**
  - Google **shows the legal address and developer phone publicly** for organisations [5]. Use the office address and an office number, not your home or mobile.
  - Never upload edited documents. Google can remove all apps for it [23].
  - From 2027, Android checks the developer of every app on certified phones worldwide, including India, and APKs from outside Play [12]. A Play account covers this: Play Console also registers apps sold outside Play, such as the Sunmi/iMin and direct APKs. Register those package names there too [12].
- **Who owns it:** `dev@ocopuslabs.com` is the account owner. Add yourself and any developer as users with their own logins.

### 2.3 Apple Developer Program, organisation ($99 a year)

- **Where:** the **Apple Developer app** on an iPhone, iPad or Mac. **In India, enrollment is only available through the app**, not the website [7]. So you need an Apple device.
- **Which Apple Account:** make a new Apple Account with `rohit@ocopuslabs.com`. Don't use your personal iCloud. Turn on two-factor authentication. Use your legal first and last name; a nickname or the company name delays approval [6].
- **You must be able to sign for the company:** owner, founder, director or an employee given that authority [6]. You become the "Account Holder".
- **Apple checks** [6]:
  - the D-U-N-S number,
  - that the company is a legal entity (§1.1),
  - a work email on the company domain (§1.3),
  - a working website on that domain (§1.4).
- **Cost:** $99 a year. In the app it is an auto-renewing subscription in rupees [7]. Third-party guides put it at about ₹8,200–9,500 [3][20]. The app shows the exact price.
- **Time:** Apple verifies the company first and emails you; you pay after that [7]. Allow 1–3 weeks.
- **What users see:** the company's legal name is the seller name on the App Store [6].
- **Gotchas:**
  - Apple may phone you to confirm. Answer unknown international numbers that week.
  - Indian cards often block recurring foreign charges. Put a reminder one month before the renewal date. If the membership lapses, the app leaves the App Store.
- **Who owns it:** you are the Account Holder. Add a second person as **Admin** as soon as you can, so one person being away never locks the company out.

### 2.4 Sunmi partner and developer account

Sunmi makes Android terminals with built-in printers. Its own app store installs apps on them.

- **Where:** Sunmi Partner Platform, global cloud: <https://partner.sunmi.com> (India uses the global cloud; there are separate EU and US clouds) [8].
- **Steps** [8][9]:
  1. Register with the company email (`dev@ocopuslabs.com`). Sunmi recommends a company domain email [8].
  2. Activate from the email, sign in, and fill in **all** company details. Upload the certificate of incorporation as the business licence. Sunmi reviews it in about one working day and emails you [8].
  3. Open "Apply to Become a Developer". Choose **Enterprise Developer** and upload the company papers [8].
  4. Ask a Sunmi sales representative for a test device. They want company details, a contact, target models and a short roadmap. Review takes 1–3 business days [8].
- **Publishing later:** a release-signed APK with V2/V3 signatures, icons, at least 3 screenshots and the privacy policy URL; review takes about 2 business days; Sunmi re-signs the app [9].
- **Cost:** Sunmi publishes no fee. We found none.
- **Who owns it:** `dev@ocopuslabs.com`.

### 2.5 iMin partner account

iMin is another Android terminal maker with its own app market.

- **Where:** iMinKit: <https://kit.imin.sg/>. Click "Register". iMin suggests Chrome [10].
- **Steps:** fill in the form, submit, then click "Activate Now" in the email [10]. iMin's docs stop at sign-in. Ask your iMin sales rep or Indian distributor to set the account up as a partner/developer.
- **Good to know** [11]:
  - Apps can appear in our own partner market without iMin's review. iMin reviews apps before other partners' markets show them.
  - **An update must have the same package name and signature as the first upload.** If either changes, the app has to be deleted and created again. This is why the sideload key in §6.2 must never be lost.
  - Claiming an existing app needs a form with the company seal.
- **Cost:** iMin publishes no fee. We found none.
- **Who owns it:** `dev@ocopuslabs.com`.

---

## 3. Push notification accounts

### 3.1 Firebase project and FCM sender (Android push)

Android push goes through Google's Firebase Cloud Messaging (FCM). Our server calls the FCM HTTP v1 API with a service account [17].

- **Where:** <https://console.firebase.google.com>, signed in as `dev@ocopuslabs.com`. Free.
- **Projects:** create two, `luna-ocopus-prod` and `luna-ocopus-staging`. **Project ids are permanent and unique worldwide.** If the name is taken, add a short suffix.
- **Add the Android app** with package name `com.ocopuslabs.luna` (staging: `com.ocopuslabs.luna.staging`), once the first build exists. Add the SHA-256 fingerprints of the Play app-signing key and of the sideload key (§6.2).
- **The server key, done safely:**
  1. Open Google Cloud console › IAM › Service Accounts for the project.
  2. Create a service account named `luna-push-sender`.
  3. Give it only the role **Firebase Cloud Messaging API Admin** (`roles/firebasecloudmessaging.admin`) [17]. Not "Firebase Admin", not "Owner".
  4. Manage keys › Add key › JSON. The file downloads once.
- **Don't** use the "Generate new private key" button in Firebase's project settings. It makes a key for the default admin account, which can do far more than send pushes [17].
- The JSON file is a secret. It goes straight into the password manager and the server's secret store (§6.1). Never in the repo, chat or email.

### 3.2 APNs key (iPhone and iPad push)

iOS push goes straight to Apple (APNs) with a token key, a `.p8` file (D-N17).

- **Where:** Apple Developer website › Certificates, Identifiers & Profiles › Keys › "+" [22]. Only the Account Holder or an Admin can do it [22].
- **Steps:** name it `Luna APNs`, tick "Apple Push Notification service", choose the environment and "Team Scoped", confirm, then **Download** [22].
- **You can download it only once.** Apple doesn't keep a copy [22]. Store it in the password manager and on both USB drives at once (§6.1).
- Write down the **Key ID** and the **Team ID**. The server needs both, and neither is secret.
- Do this after the Apple membership is active, and after the App ID exists (§4.4).

---

## 4. App ids (permanent — decided here)

### 4.1 Why this matters

Every app has a hidden id, written backwards like a web address. Users rarely see it. But:

- On Android, once an app is published, changing the id makes Google Play treat it as **a completely different app** [13]. Updates need the same id and signing key [13].
- On iOS, the bundle id **can't be changed after the first build is uploaded**, and deleting the app doesn't free it [25].
- So a wrong id can only be fixed by publishing a new app and asking every customer to reinstall.

The names you see under the icon and in the store **can** change later (§5). The ids can't.

### 4.2 The ids

| What | Id | Platforms | Notes |
|---|---|---|---|
| **Staff app** (one app with modes: Counter POS, Captain, Kitchen, Owner home; D-N1, D-N3) | **`com.ocopuslabs.luna`** | Android `applicationId` and iOS/iPadOS bundle id | The same id on Google Play, the Sunmi and iMin stores and the direct APK (native brief §5.5). Also the APNs push topic. |
| Staff app, staging build | `com.ocopuslabs.luna.staging` | Android and iOS | Installs next to the real app and talks to the staging server. Internal testing only. |
| **Desktop counter** (Tauri, D-N2) | **`com.ocopuslabs.luna.desktop`** | Windows now; macOS later | The Tauri `identifier`. Windows uses it for the app's data folder; macOS would use it as the bundle id. |
| Reserved, **not** registered now | `com.ocopuslabs.luna.owner` | Android and iOS | Only if D-N3 is revisited after the pilot and a separate owner app is made. |
| iOS app group (if a widget or extension is added) | `group.com.ocopuslabs.luna` | iOS | Not needed for v1. |
| Firebase projects | `luna-ocopus-prod`, `luna-ocopus-staging` | — | §3.1. Also permanent. |

### 4.3 Why these, and not something else

- **`com.ocopuslabs`** follows the company domain we will register (§1.2). It also matches the GitHub organisation `ocopus-labs`. Ids can't contain hyphens on Android [13], so it is `ocopuslabs`, not `ocopus-labs`.
- **Not `com.ocopus…`:** `ocopus.com` belongs to someone else. An id doesn't have to match a domain you own, but basing it on another company's domain causes confusion.
- **`.luna` names the product**, not "pos" or "restaurant". Luna is meant for salons, gyms and clinics later, so a restaurant word would age badly. If the brand ever changes, the id stays hidden and is still fine.
- **One id for the staff app**, because it is one app with modes (D-N1). A second app, if ever needed, gets its own suffix.
- **The desktop app gets its own id.** It is a different program from the phone app. Different ids keep their data, updates and store records apart. We didn't end it in `.app`, because macOS confuses that with its app-bundle extension.
- **All lowercase, letters only.** That passes both stores' rules: Android allows letters, digits and underscores, with each part starting with a letter [13]; iOS allows letters, digits, hyphens and dots.
- We checked: no Play app uses `com.ocopuslabs.luna` today (2026-10-13).

### 4.4 Reserve them

- **Apple, as soon as the membership is active:** Certificates, Identifiers & Profiles › Identifiers › "+" › App IDs › App. Choose an **explicit** bundle id, `com.ocopuslabs.luna`. Turn on **Push Notifications**, **Time Sensitive Notifications** and **Associated Domains**. Then App Store Connect › My Apps › "+" › New App, to reserve the store name (§5).
- **Google Play:** create the app in Play Console with the store name. The package name is fixed by the **first uploaded build**, so the developer uploads an internal-test build with `com.ocopuslabs.luna` when NAT-07 starts. Until then, nothing locks it, and nothing else is needed.
- **Tauri:** no registration. It is a line in `tauri.conf.json` when TAURI-04 starts.

---

## 5. Store name

### 5.1 The proposal and the limits

The brand is **Luna**. The proposed listing was **"Luna — POS & Billing"**.

- Google Play: the title can be at most **30 characters**. No emojis, no repeated special characters, no words like "best" or "free" [26]. That title is 20 characters, so it fits.
- Apple: the name can be at most **30 characters**, with a separate 30-character subtitle [27]. Apple wants a **unique** name, without descriptions that aren't the name. If a name is taken, adding small words to it can be refused as a copycat [27].

### 5.2 Name clash found

We searched both stores on 2026-10-13.

- **Google Play already has "LUNA POS"**, from PT Luna Aplikasi Indonesia (developer "Luna POS Indonesia") [28][29]:
  - "LUNA POS – Aplikasi Kasir UMKM" (`com.luna.pos`): a cashier app for restaurants, salons and shops, 50,000+ downloads, on Play since 2019.
  - "Luna Owner App" (`com.lunapos.app`): an owner dashboard. That is the same shape as our Owner home.
  - "LUNA Lite" (`com.lunapos.pos_lite`).
  - Its listing opens in India (`hl=en_IN`). It's in our category, it sells to restaurants and salons like us, and it uses the same two words.
- **The App Store** shows no Luna POS app, but "Luna" alone is taken many times: period trackers, a budgeting app, a baby monitor, "Luna AI" and others [30]. A plain "Luna" can't be our App Store name.
- In the US trademark register there are several "LUNA" marks for software (classes 9 and 42), some filed through the international Madrid system, which can cover India [31]. We did not search India's register; a lawyer should (§5.3).

**What this means.** "Luna — POS & Billing" next to "LUNA POS" invites confusion. It also risks a complaint to Google from the Indonesian company. That would be a strong claim if it holds a trademark where we sell. On Apple, a plain "Luna" name is likely refused as not unique.

### 5.3 Recommendation

Keep the brand **Luna**. Add the company name to the store names so they are unique and clearly ours.

| Where | Name | Length |
|---|---|---|
| **Google Play title** | **Luna by Ocopus: POS & Billing** | 29 / 30 |
| **App Store name** | **Luna by Ocopus** | 14 / 30 |
| App Store subtitle | **Restaurant POS & Billing** | 24 / 30 |
| Name under the icon on the phone | **Luna** | — (can change any time) |
| Developer / seller name | Ocopus Labs (Play); the legal name, e.g. "Ocopus Labs Private Limited", is shown by Apple [6] | — |

- We used a colon, not the dash in the original idea: one plain punctuation mark is safest under Play's rule on special characters [26].
- The subtitle says "Restaurant" because launch is restaurant-only. It can be changed in a later release when other business types launch.
- **If "Luna by Ocopus" is still refused,** try "Luna POS by Ocopus Labs" (23).
- **Trademark (Legal):** before launch, have a trademark lawyer:
  1. search India's register (IP India) for "Luna" in classes 9 (software) and 42 (software as a service),
  2. file "LUNA" (or "LUNA BY OCOPUS") in those classes.
  - The online government fee is ₹4,500 per class for a startup or small enterprise with a Udyam or DPIIT certificate, and ₹9,000 per class otherwise [21].
  - "Luna" is a common word, so a lawyer may advise filing the combined mark.

---

## 6. Keys and secrets: who holds what

### 6.1 The rules

1. **No key, password or key file is ever in the repo**, a chat, an email or a shared drive. Not in a "private" branch either.
2. **The source of truth is a company password manager** (for example Bitwarden or 1Password business), owned by `dev@ocopuslabs.com`. Make one vault, "Luna release keys". Two people have access: you, and one named deputy.
3. **The build system gets copies.** For automated builds, keys go into GitHub Actions secrets in the `ocopus-labs` organisation, in a protected `release` environment that needs your approval to run. The server gets its push secrets from the hosting provider's secret store.
4. **Offline backup.** Keep two encrypted USB drives (BitLocker To Go or VeraCrypt), each with every key file from the table below. Put one in the office safe and one off-site (a bank locker or your home safe). The drive password goes in the password manager. A paper copy goes in a sealed envelope with the off-site drive.
5. **Test the backup every 6 months.** Open the drive and check each file against its fingerprint in the password manager.
6. **When someone leaves:** remove their logins the same day. Rotate any secret they could copy (§6.5).

### 6.2 Inventory

| Secret | What it does | Made by | Lives in | If lost | If leaked |
|---|---|---|---|---|---|
| **Android app-signing key** | Signs the app Google Play delivers | **Google** (Play App Signing; the Google-made key is the recommended default [32]) | Google only. Never downloaded. | Can't happen; Google keeps it | Ask Google for a key upgrade [32] |
| **Android upload key** (`.jks`) | Proves to Google that an upload comes from us | The developer, once, at NAT-07 | Password manager, CI secret, both USBs | **Google can reset it** on request (Play Console › App integrity › Request upload key reset) [32]; a few days without releases | Same reset; revoke the old one |
| **Android sideload release key** (`.jks`) | Signs the APK for Sunmi, iMin and the direct download | The developer, once. **Different from the upload key** [32] | Password manager, CI secret, both USBs | **Disaster.** iMin and installed APKs only accept updates with the same signature [11]. Every terminal must uninstall and reinstall | Same: a new key means reinstalling every terminal. Guard it most |
| **Apple distribution certificate** | Signs iOS builds for the App Store | Developer, in the Apple account | CI secret (`.p12` + password), password manager | Revoke and make a new one; installed apps are not affected | Revoke it in the Apple account |
| **App Store Connect API key** (`.p8`) | Lets CI upload builds to Apple | Account Holder/Admin | CI secret, password manager | Make a new key | Revoke it in App Store Connect |
| **APNs key** (`.p8`) + Key ID + Team ID | Lets our server send iPhone push | Account Holder/Admin (§3.2) | Server secret store, password manager, both USBs | Make a new key and deploy it; push stops until then | Revoke it; make a new one; deploy |
| **FCM service account JSON** | Lets our server send Android push | `dev@` in Google Cloud (§3.1) | Server secret store, password manager | Make a new key | Delete that key in Google Cloud; make a new one |
| **Tauri updater key** (Ed25519, from `tauri signer generate`) | Proves desktop updates come from us | Developer, at TAURI-04 | CI secret, password manager, both USBs | **Disaster:** installed desktop apps refuse every future update (Tauri brief R9) | Ship an update signed with the old key that trusts a new key, then retire the old one |
| **Windows code-signing certificate** | Removes the "unknown publisher" warning on the desktop installer | Bought from a CA (§6.4) | The private key stays in the CA's cloud HSM and can't be exported [15][16]; the CA login + 2FA is the secret | Recover the CA login; the key is safe at the CA | Ask the CA to revoke it; get a new one |
| **Web Push VAPID keys** (PWA brief §6.5) | Sign browser push | Developer, at PUSH-02 | Server secret store, password manager | Make new ones; every browser re-subscribes on its own | Same |
| **Account logins and 2FA backup codes** (Google, Apple, Sunmi, iMin, Firebase, domain registrar, Workspace) | Everything above | You | Password manager | Account recovery through the vendor; slow | Change the password; check members and keys |

### 6.3 Who holds what

| Person | Holds |
|---|---|
| **You (Account Holder / owner)** | Every account login; the password manager admin; one USB drive; approves release builds |
| **Deputy** (a co-founder or senior engineer you name) | Password manager access to the keys vault; Admin on Apple; Admin on Play; knows where the second USB drive is |
| **Developers** | Their own logins with developer roles. They **use** keys through CI and never need to download them |
| **CI (GitHub Actions)** | Copies of the upload key, the sideload key, the Apple distribution cert and API key, and the Tauri updater key, in the protected `release` environment |
| **Server** | APNs key, FCM JSON, VAPID keys, in the hosting provider's secret store |

### 6.4 Windows code signing (when TAURI-04 starts)

Windows shows a warning for installers from an unknown publisher (SmartScreen). What we found:

- **EV certificates no longer skip the warning.** Since 2024, EV-signed files build reputation the same way as OV. Microsoft says paying the EV premium ($400+ a year) just to avoid SmartScreen "is no longer justified" [14].
- **Azure Artifact Signing** (Microsoft's ~$10 a month service) is not open to companies in India. Microsoft's page lists the USA, Canada, the EU and the UK [14]. A newer Microsoft quickstart adds Japan, Singapore and others, but still not India [33].
- **So buy an OV certificate** with a cloud HSM. Since June 2023 the key must live on a hardware token or a cloud HSM; a `.pfx` file is no longer allowed [14]. Options checked on 2026-10-13:
  - **SSL.com OV**: $129 a year (less per year on longer terms), plus eSigner cloud signing from $15 a month billed yearly [15].
  - **Certum OV "in the Cloud"**: about €209 a year direct; its SimplySign cloud signing has no extra fee [16].
  - Sectigo/Comodo OV through resellers: about $219 a year; DigiCert about $400 a year [16].
  - Microsoft's own range for OV is $150–300 a year [14].
- **Expect warnings at first.** Reputation builds as more people install the same publisher's signed files [14]. The install guide and video must show the "More info › Run anyway" step.
- **The CA checks the company.** Use the same legal name and address as everywhere else. The D-U-N-S number helps.
- **Later, the Microsoft Store:** an MSIX package published through the Store is re-signed by Microsoft for free and shows no SmartScreen warning [14]. Company Store accounts are now free from `storedeveloper.microsoft.com` [34]. Consider it after launch (Tauri brief §4.5).
- **Recommendation:** Certum or SSL.com OV with cloud signing. Buy it when TAURI-04 starts, not before. Certificates now last at most 459 days, so a multi-year purchase is reissued along the way [16].

### 6.5 Rotation

| What | When |
|---|---|
| FCM service account key | Every 12 months, and when someone with access leaves |
| App Store Connect API key | Every 12 months, and when someone with access leaves |
| APNs key | When someone with access leaves, or if it may have leaked |
| VAPID keys | Only if leaked (rotating forces every browser to re-subscribe) |
| Android upload key | Only if leaked (Google resets it) |
| Android sideload key, Tauri updater key | **Never on a schedule.** Only through a planned migration (Tauri: an update signed with the old key; Android: reinstall) |
| Windows certificate | At renewal, at most every 459 days [16] |
| Account passwords | When someone leaves; 2FA always on |

Put the renewal dates (Apple membership, domain, Workspace, Windows certificate) in a shared company calendar with a 30-day reminder.

---

## 7. Done when

NAT-01 is done when:

- [ ] Ocopus Labs' legal name, address and D-U-N-S number are recorded in the password manager.
- [ ] The Play Console organisation account is verified.
- [ ] The Apple Developer organisation membership is active, with a second Admin.
- [ ] The Apple App ID `com.ocopuslabs.luna` is registered, and the App Store name is reserved.
- [ ] The Firebase prod and staging projects exist, with the least-privilege FCM service account.
- [ ] The APNs key is downloaded and stored in three places.
- [ ] The Sunmi developer status is approved; the iMin account is active.
- [ ] The password manager vault and both USB drives exist, and one restore test has passed.
- [ ] The trademark search is done, and a filing is decided.

---

## 8. Decisions recorded

The user accepted the native brief's decisions **D-N1 to D-N21** as the defaults (native brief §12). Items marked Legal still need a lawyer's confirmation before the apps ship.

| # | Decision (short) |
|---|---|
| D-N1 | One staff app with device modes (Counter POS, Captain, Kitchen, Owner home); Android first, iOS/iPadOS second; Windows desktop per the Tauri brief; macOS optional after iOS |
| D-N2 | Capacitor 8 for mobile, wrapping the shared SPA build; desktop stays Tauri 2; TAURI-06 superseded |
| D-N3 | No separate owner app at first; revisit after the Android pilot |
| D-N4 | No customer app; QR web ordering covers diners |
| D-N5 | One push module, channels Web Push + FCM HTTP v1 + APNs; desktop uses local notifications. **PWA brief PUSH-01 amended in this PR** |
| D-N6 | No money on any lock screen; daily figures only in the app after biometric unlock; an owner may opt in on their own device; STAFF and ACCOUNTANT never get E7 |
| D-N7 (Legal) | Store builds are consumption-only: no plan purchase, prices, trial banners or billing links |
| D-N8 | Sideload builds behave like the Play build |
| D-N9 | Business sign-up allowed in the Android app (Free plan only); not in iOS v1 |
| D-N10 | Our own Capacitor print plugin; raw ESC/POS; Sunmi and iMin first, PAX later |
| D-N11 | Kiosk: screen pinning + wake lock + boot start; lock task via device-owner provisioning; MDM on request |
| D-N12 | No OTA web-layer updates in v1 |
| D-N13 | Minimum Android 8 with WebView Chromium ≥ 111, iOS 16.4+ |
| D-N14 (CA if changed) | Offline on mobile only after desktop offline; offline payments and device invoice series stay desktop-only |
| D-N15 | Remote manager approval from the owner's phone, with re-auth, biometric and audit |
| D-N16 (Legal) | Daily summary at business-day close + 30 min by push, in-app and email; WhatsApp optional |
| D-N17 | iOS push via APNs direct, no Firebase SDK in the iOS app |
| D-N18 (Legal) | Crash reporting vendor (Sentry or none) with PII scrubbing, disclosed in store forms |
| **D-N19** | **Resolved here.** Brand **Luna** by **Ocopus Labs**. Staff app id **`com.ocopuslabs.luna`** (Android and iOS); staging `com.ocopuslabs.luna.staging`; desktop **`com.ocopuslabs.luna.desktop`**; `com.ocopuslabs.luna.owner` reserved. Store names: Play **"Luna by Ocopus: POS & Billing"**; App Store **"Luna by Ocopus"** with subtitle **"Restaurant POS & Billing"**; "Luna" under the icon. The plain "Luna — POS & Billing" was dropped because of the "LUNA POS" clash (§5.2). Assumes `ocopuslabs.com`, which must be registered (§1.2) |
| D-N20 (Legal) | App privacy policy section, Play Data safety, Apple labels, processor/fiduciary split, staff-consent wording, app EULA |
| D-N21 | Post-launch build; pre-launch only NAT-01 (this page) and PUSH-01′ (done in this PR, in `pwa-brief.md` §6.4) |

---

## 9. Sources (checked 2026-10-13)

1. Apple, D-U-N-S Number help (free lookup tool, timings, legal-entity rules). <https://developer.apple.com/support/D-U-N-S/>
2. Dun & Bradstreet India, Get a D-U-N-S (free for Apple Developer requests within 5 business days; GSTIN optional). <https://www.dnb.co.in/duns/get-a-duns>
3. DEV Community, "What it actually costs to publish an iPhone app on the App Store from India (2026 numbers)" (₹95.61/$ on 14 Sep 2026; ~₹9,500). <https://dev.to/preciousky_45d956626d31c3/what-it-actually-costs-to-publish-an-iphone-app-on-the-app-store-from-india-2026-numbers-1nmi>
4. Play Console Help, Create and set up your developer account ($25, cards accepted, no prepaid; personal-account testing rule). <https://support.google.com/googleplay/android-developer/answer/6112435>
5. Play Console Help, Choose a developer account type (organisation requirements, D-U-N-S, public details, mismatch rule). <https://support.google.com/googleplay/android-developer/answer/13628312> · Verify your developer identity information. <https://support.google.com/googleplay/android-developer/answer/10841920>
6. Apple, Enrollment requirements for organisations (legal entity, binding authority, domain email, website, legal names, $99). <https://developer.apple.com/programs/enroll/>
7. Apple, Purchase and activation ("Enrollment in India is only available through the Apple Developer app"; auto-renewing in the app). <https://developer.apple.com/support/purchase-activation/>
8. Sunmi developer docs, Get Started and Partner Platform registration (as summarised by search on 2026-10-13; the docs pages render client-side). <https://docs.sunmi.com/en-US/cdixeghjk491/xmafeghjk535> · <https://docs.sunmi.com/en-US/cicmeghjk546/xcrqeghjk513>
9. Sunmi App Store publishing (native brief [15]). <https://developer.sunmi.com/docs/en-US/cdixeghjk491/qaaeghjk480>
10. iMin docs, Developers (iMinKit registration). <https://oss-sg.imin.sg/docs/en/Developers.html>
11. iMin docs, App Store (partner market, review, same signature for updates, ownership claims). <https://oss-sg.imin.sg/docs/en/AppStore.html>
12. Android developer verification (four countries from 30 Sep 2026; global in 2027; register apps distributed outside Play). <https://developer.android.com/developer-verification>
13. Android Developers, Configure the app module (`applicationId` rules; never change after publishing). <https://developer.android.com/build/configure-app-module>
14. Microsoft Learn, Code signing options for Windows app developers (updated 2026-08-29: EV = OV for SmartScreen since 2024; Artifact Signing regions; OV $150–300; HSM rule; Store re-signs MSIX). <https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options>
15. SSL.com, OV code signing ($129/yr) and eSigner pricing. <https://www.ssl.com/products/software-integrity/code-signing/ov/> · <https://www.ssl.com/guide/esigner-pricing-for-code-signing/>
16. SSL Dragon, code-signing prices (Sectigo $219, DigiCert $400); Certum cloud code signing; 459-day maximum validity from 27 Feb 2026. <https://www.ssldragon.com/ssl-certificates/code-signing/> · <https://shop.certum.eu/ev-code-signing-in-the-cloud.html> · <https://www.sslmentor.com/ssl/code-signing>
17. Firebase, Send a message using FCM HTTP v1 API; Google Cloud IAM, Firebase Cloud Messaging roles; Expo, FCM V1 credentials (least-privilege role, avoid the default admin key). <https://firebase.google.com/docs/cloud-messaging/send/v1-api> · <https://docs.cloud.google.com/iam/docs/roles-permissions/firebasecloudmessaging> · <https://docs.expo.dev/push-notifications/fcm-credentials/>
18. Google Workspace India pricing via Google partners (Business Starter ₹270/user/month annual + 18% GST, verified by the partner on 15 Sep 2026). <https://unicoconnect.com/google-workspace-pricing-india> · <https://siriusstar.in/cloud-solutions/google-workspace-for-business/>
19. "Register your business and get a D-U-N-S number for Apple in India" (Udyam tip). <https://apktalks.substack.com/p/register-your-business-and-get-a>
20. ColorLeaves, Apple developer account cost in India. <https://colorleaves.in/blog/apple-developer-account-cost-india/>
21. Trademark fees in India 2026 (₹4,500 / ₹9,000 per class, TM-A online). <https://www.intepat.com/blog/trademark-registration-fees-india> · <https://www.indiafilings.com/trademark-registration/trademark-registration-cost-in-india>
22. Apple, Create a private key (APNs `.p8`; Account Holder or Admin; download once). <https://developer.apple.com/help/account/keys/create-a-private-key/>
23. Google, Verifying your Play Console developer account for organizations (PDF); x-apps.dev checklist. <https://play.google.com/console/about/static/pdf/Verifying_your_Play_Console_developer_account_for_organizations.pdf> · <https://www.x-apps.dev/google-play-console-organization-verification/>
24. Personal vs organisation Play accounts and the 12-tester rule (third-party; native brief [26]). <https://ontest.app/blog/personal-vs-organization-google-play-account-12-testers>
25. Bundle id can't change after the first build upload (App Store Connect tooltip, as quoted). <https://bimalkhatri.com.np/blogs/change-bundle-id> · <https://developer.apple.com/forums/thread/813450>
26. Play Console Help, Metadata policy (30-character title; no emojis or repeated special characters). <https://support.google.com/googleplay/android-developer/answer/9898842>
27. Apple, App Store Connect app information (name 2–30 characters; subtitle 30); product page; App Review Guideline 2.3.7 (unique name). <https://developer.apple.com/help/app-store-connect/reference/app-information/app-information> · <https://developer.apple.com/app-store/product-page> · <https://developer.apple.com/app-store/review/guidelines/>
28. Google Play, LUNA POS – Aplikasi Kasir UMKM (`com.luna.pos`). <https://play.google.com/store/apps/details?id=com.luna.pos&hl=en_IN> · Luna Owner App. <https://play.google.com/store/apps/details?id=com.lunapos.app> · LUNA Lite. <https://play.google.com/store/apps/details?id=com.lunapos.pos_lite>
29. Luna POS company. <https://lunapos.id/about-us/> · <https://www.crunchbase.com/organization/luna-pos>
30. Apple iTunes Search API, App Store India and US, terms "luna", "luna pos", "luna billing", queried 2026-10-13. <https://itunes.apple.com/search?term=luna&entity=software&country=in>
31. US trademark records for "LUNA" in classes 9/42 (Justia), e.g. serial 79358501 (Madrid IR 1703558). <https://trademarks.justia.com/793/58/luna-79358501.html>
32. Play Console Help, Use Play App Signing (Google-generated keys by default; upload key reset; keep upload and signing keys different; other stores). <https://support.google.com/googleplay/android-developer/answer/9842756>
33. Microsoft Learn, Quickstart: set up Artifact Signing (eligible regions). <https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart>
34. heise online, "Microsoft Store: Company developer accounts are now free" (June 2026). <https://www.heise.de/en/news/Microsoft-Store-Company-developer-accounts-are-now-free-11318012.html>

Gaps:

- Sunmi's docs pages load their content in the browser, so the Sunmi steps rest on search summaries of those pages and on the native brief's earlier reading [8][9]. Check them at sign-up.
- iMin publishes no partner-approval steps or fees. Ask the iMin sales rep.
- The Google Workspace price is from Google partners, not Google's own page.
- The Apple rupee price is from third-party guides; the Apple Developer app shows the exact figure.
- India's trademark register was not searched. A lawyer must do that.
- Whether Apple accepts an Indian LLP was not confirmed. A Private Limited company is accepted.
