---
title: GST on restaurant bills in India (5% or 18%)
description: "Most restaurants charge 5% GST without input tax credit; in hotel specified premises it is 18% with credit. CGST, SGST, IGST and composition."
summary: "Most restaurant bills in India carry 5% GST (2.5% CGST plus 2.5% SGST) and the restaurant can't claim input tax credit. A restaurant in a hotel's specified premises (rooms above ₹7,500 a day in the previous year, or declared as specified) charges 18% and can claim credit. Because the place of supply is where the meal is served, a restaurant bill is CGST plus SGST, not IGST."
updated: 2026-10-11
published: 2026-10-11
author: "The {name} team"
reviewer: "Checked against the CBIC sources below on 11 October 2026; a chartered accountant's review is pending. General information, not tax advice."
kind: TechArticle
sources:
  - title: "Notification 11/2017-Central Tax (Rate): Scheme of Classification of Services (SAC 996331)"
    url: "https://cbic-gst.gov.in/hindi/pdf/central-tax-rate/Notification11-CGST-Annexure.pdf"
    publisher: "CBIC"
    kind: primary
    accessed: 2026-10-11
  - title: "Circular 164/20/2021-GST: restaurant service includes takeaway and door delivery"
    url: "https://cbic-gst.gov.in/pdf/Circular-No-164-2021-GST.pdf"
    publisher: "CBIC"
    kind: primary
    accessed: 2026-10-11
  - title: "Specified premises declarations (hotel accommodation)"
    url: "https://cbic-gst.gov.in/restaurant-ad-hindi.html"
    publisher: "CBIC"
    kind: primary
    accessed: 2026-10-11
  - title: "GST Acts (IGST Act, section 12(4): place of supply of restaurant services)"
    url: "https://cbic-gst.gov.in/gst-acts.html"
    publisher: "CBIC"
    kind: primary
    accessed: 2026-10-11
  - title: "FAQs on composition levy"
    url: "https://cbic-gst.gov.in/pdf/faq-manual/faq-composition-levy-revised.pdf"
    publisher: "CBIC"
    kind: primary
    accessed: 2026-10-11
  - title: "FAQs on restaurant services at specified premises (CBIC, 27 March 2025), as reproduced"
    url: "https://www.mondaq.com/india/tax-authorities/1606898/frequently-asked-questions-on-restaurant-services-supplied-at-specified-premises"
    publisher: "Mondaq"
    kind: secondary
    accessed: 2026-10-11
faqs:
  - q: "What is the GST rate on restaurant food in India?"
    a: "5% (2.5% CGST plus 2.5% SGST) without input tax credit for most restaurants, including takeaway and delivery. 18% with input tax credit for restaurants in specified premises of a hotel."
  - q: "Is GST charged on a restaurant bill as IGST for a guest from another state?"
    a: "No. For restaurant services the place of supply is where the service is performed (IGST Act, section 12(4)), so the supply is within the state and the bill carries CGST and SGST."
  - q: "Can a restaurant on 5% GST claim input tax credit?"
    a: "No. The 5% rate for restaurant service is without input tax credit. Only the 18% rate in specified premises allows it."
  - q: "What is the SAC code for restaurant service?"
    a: "996331: services provided by restaurants, cafés and similar eating facilities, including takeaway, room services and door delivery."
  - q: "Can a small restaurant pay GST under the composition scheme?"
    a: "Yes, if its aggregate turnover in the previous financial year was ₹1.5 crore or less (₹75 lakh in special category states). It pays 5% of turnover, issues a bill of supply instead of a tax invoice, can't collect GST from customers and can't claim input tax credit."
related:
  features: [pos-billing, gst-and-analytics]
  guides: [e-invoicing-for-restaurants, cloud-kitchen-billing]
  terms: [gstin, hsn-sac, itc, specified-premises, place-of-supply, composition-scheme]
---

## The two rates

| Where the restaurant is | GST | Input tax credit |
|---|---|---|
| Standalone restaurant, café, takeaway, delivery or cloud kitchen | 5% (2.5% CGST + 2.5% SGST) | Not allowed |
| In specified premises of a hotel | 18% (9% CGST + 9% SGST) | Allowed |

Restaurant service is classified under SAC 996331 (source 1). CBIC's Circular 164/20/2021 confirms that restaurant service includes food supplied only by takeaway or door delivery, which covers cloud kitchens (source 2).

## What specified premises means now

From 1 April 2025, specified premises are decided per financial year. A premises is specified if, in the previous financial year, the hotel there supplied any unit of accommodation at more than ₹7,500 a day, or if the hotel has filed a declaration opting in. Declarations to opt in or out are filed between 1 January and 31 March, and take effect from 1 April. Before April 2025 the test was the declared tariff (sources 3 and 6).

A restaurant in a mall that also has such a hotel isn't affected unless it is inside the hotel's premises (source 6).

## CGST and SGST, not IGST

Whether GST is split into CGST plus SGST or charged as IGST depends on the place of supply. For restaurant and catering services, section 12(4) of the IGST Act makes the place of supply the location where the services are actually performed (source 4). A guest from Pune eating in Mumbai is supplied in Maharashtra, so the bill carries CGST and SGST.

## The composition scheme

A restaurant whose aggregate turnover in the previous financial year was ₹1.5 crore or less (₹75 lakh in special category states) can opt for composition. It pays 5% of turnover (2.5% CGST + 2.5% SGST). In return it:

- issues a **bill of supply** that says "composition taxable person, not eligible to collect tax on supplies", not a tax invoice;
- **can't collect GST** from customers;
- **can't claim input tax credit** (source 5).

## How the app handles it

Each menu item carries its tax rate, the bill shows CGST and SGST, and invoice numbers run per outlet and financial year. Refunds issue credit notes. The GST page prepares the GSTR-1 data from your invoices.

The app doesn't do composition billing yet. Its tax settings have a composition switch, but bills still show GST. If you're on composition, talk to your accountant before you use it for billing.

## Check before you rely on this

Rates and rules change through GST Council decisions and CBIC notifications. This page reflects the sources above as read on 11 October 2026. It is general information, not advice for your business.
