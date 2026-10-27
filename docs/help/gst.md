# GST: help for owners, managers and accountants

*Finance › GST* shows the month's outward supplies, credit notes and the GST you owe, and prepares your return files. Luna prepares the files; it does not file returns or talk to the GST, e-invoice or e-way bill portals for you. Your CA (or you) uploads the files on the portals.

The GST screens appear only for a GST-registered business: tax on, with the India GST regime and your GSTIN, in *Settings › Tax*. Otherwise you'll see "GST is for GST-registered businesses".

## Who can do what

| Screen | Owner | Manager | Accountant | Staff |
|---|---|---|---|---|
| GST summary, GSTR-1, GSTR-3B, GSTR-2B (incl. import) | Yes | Yes | Yes | No |
| Record an IRN from the deadline list | Yes | Yes | Yes | No |
| E-invoice and E-way bill screens | Yes | Yes | No | No |

GSTR-1 and GSTR-3B are on every plan. The *E-invoice* and *E-way bill* screens need the *E-invoice and e-way bill* feature, which is on Pro for shops and warehouses; an owner turns it on in *Settings › Features*.

## The GST summary

*Finance › GST* opens on one month (use the arrows to change it). It shows *Net GST payable*, *Taxable value*, *Tax on invoices* and *Credit notes*, then the return by recipient type (B2B, B2CL, B2CS), rate slabs, the HSN / SAC summary and the credit notes. Open *How this is calculated* for the rules. In short: an invoice is an order paid in full, dated when it was fully paid; a refund is a credit note dated when the money went back, so a September sale refunded in October reduces October.

From here you can open *GSTR-1*, *GSTR-3B*, *GSTR-2B*, *E-invoice files*, *E-way bills* and *Tax settings*, or press *Export CSV*.

## GSTR-1

*GST › GSTR-1* shows the month's GSTR-1 for your GSTIN, across every outlet on that GSTIN that you own or manage. It opens on the month just ended.

1. Check the sections (B2B, B2C large, B2C others, credit notes, HSN summary, documents issued).
2. If *Fix these before filing* appears, fix each item. Common ones: "items have no HSN/SAC code. Add them in the catalog." and "document numbers are used by two outlets on this GSTIN. Give each outlet its own invoice prefix."
3. Check the line under the heading reads "Matches the GST summary for this month to the paisa." If it says it doesn't match, contact support before filing.
4. Press *Download GSTR-1*. You get a JSON file named for your GSTIN and month.
5. Give the file to your CA. On the GST portal it goes in through *Prepare offline › Upload*.

If an outlet on the GSTIN isn't included because you don't have access to it, the screen says so. Ask its owner to add you, or to file it. A month with nothing in it shows "Nothing to report"; a nil GSTR-1 is filed on the portal directly.

## GSTR-3B and the ITC register

*GST › GSTR-3B* is the month's summary return: sales from GSTR-1, input tax credit (ITC) from purchase bills, debit notes and transfer invoices you received, and the tax to pay after credit (table 6.1, with set-off in the legal order).

- *ITC register* downloads a CSV of the month's purchase documents and their credit, with supplier details, for your CA. Suppliers appear only in this file, not on screen.
- *Reference JSON* downloads the figures in GSTN's field names. The portal has no GSTR-3B upload, so your CA types the figures in and files.

Read the notes at the top. Luna doesn't record reverse-charge purchases or imports, or a walk-in guest's state, so your CA adds those on the portal.

Before your CA files, check the credit against GSTR-2B (below).

## GSTR-2B: check your input tax credit

*GST › GSTR-2B* matches the month's GSTR-2B statement from the GST portal against your purchase bills, debit notes and transfer invoices received, so you claim only the credit your suppliers have reported. Owners, managers and the accountant can open it.

1. On the GST portal, open *Returns › GSTR-2B*, pick the month and choose *Download › Generate JSON file*. A big month comes as several files.
2. In Luna, pick the same month with the arrows and press *Import GSTR-2B JSON*. Choose the file (or all the files of that month together).
3. Luna says how many documents it imported. Importing the same file again says "This file was imported already. Nothing changed."

The screen then lists every document with its supplier, *Tax in Luna*, *Tax in GSTR-2B*, the *Difference* and a *Status*:

| Status | What it means |
|---|---|
| *Matched* | The supplier reported it as you recorded it. |
| *Amounts differ* | Found on both sides, but an amount or date differs (it says which). |
| *In Luna, not in GSTR-2B* | The supplier hasn't reported it yet. Ask them before you claim the credit. |
| *In GSTR-2B, not in Luna* | A bill you haven't entered. Enter it in *Inventory › Bills*. |
| *ITC not available* | The portal says no credit: rejected on IMS, place of supply outside your state, reported after the s.16(4) time limit, or other. |
| *ISD and imports* | ISD documents and bills of entry; Luna doesn't track these. |

Use *Show* to filter by status and the search box for a supplier, GSTIN or number. A difference up to the *Tolerance* (₹1 per amount unless you pick ₹0, ₹5, ₹10 or ₹100) still counts as matched. Press *Download CSV* for your CA.

Documents match on the supplier's GSTIN, the financial year and the invoice number (letters and digits only, leading zeros ignored). A document reported in another month's GSTR-2B says so ("In the GSTR-2B of …"). The portal's own ITC summary is the final word; Luna files nothing.

## E-invoice (IRN) by bulk upload

Luna has no live connection to the e-invoice portal. Instead, Luna writes the portal's bulk upload file, you upload it, and you bring the portal's response back.

*GST › E-invoice* lists the B2B documents (invoices to a customer with a GSTIN, their credit notes, and inter-GSTIN transfer invoices) for a date range, across the outlets on your GSTIN that you own or manage. The counts show *Ready*, *Need a fix*, *Waiting for IRN*, *IRN received* and *Refused*.

1. Pick *From* and *To* and press *Download bulk file*. One file holds up to 100 documents; if there are more, the message says how many are ready for the next file. Documents already in a file are left out unless you tick *Include documents already in a file*.
2. On einvoice1.gst.gov.in, open *e-Invoice › Bulk Upload* and upload the file. Download the result.
3. Back in Luna, press *Upload portal response* and choose that file (JSON, CSV or Excel). Luna reports how many IRNs were recorded, already recorded, cancelled, refused by the portal or not matched, with the row number for each problem.

Each invoice then has its IRN, acknowledgement number and date, and prints the signed QR. A document that needs a fix shows why, for example "Add the customer's PIN code" or "An item has no HSN code". Uploading the same response twice changes nothing.

**Cancelling an IRN.** Press *Cancel IRN* on the document, choose a reason and press *Add to cancel list*. Then press *Download cancel list*, cancel on the portal, and upload the portal's answer here. The portal cancels an IRN only within 24 hours of its acknowledgement; after that, issue a credit note.

**The 30-day deadline.** If your annual turnover is ₹10 crore or more, the portal refuses an invoice reported more than 30 days after its date. Turn on *E-invoicing* in *Settings › Tax* and set *Annual turnover (AATO)* to "₹10 crore or more". The GST summary then shows *E-invoices to report*: B2B invoices without an IRN, with "Report by", "Last day to report" or "Missed". Owners get an email from day 20. Press *Record IRN* to paste an IRN you got on the portal for one invoice (64 characters), or open *E-invoice files* to report them in bulk.

## E-way bill by bulk upload

*GST › E-way bill* lists invoices that move goods above your state's limit, for a date range. Tick *Show B2B invoices below the limit too* to add one that doesn't need a bill.

1. On each bill, press *Transport* and enter the *Distance (km)* (0 lets the portal work it out from the PIN codes), *Mode*, and either a *Vehicle number* or a *Transporter GSTIN or TRANSIN*. Rail and air need the *LR / RR / airway bill no.* and date.
2. Press *Download bulk file* (up to 100 bills a file).
3. On ewaybillgst.gov.in, open *e-Waybill › Generate Bulk* and upload it. Save the result.
4. Press *Upload portal result* and choose it. Each invoice then prints its e-way bill number and validity.

If your GSTIN is on e-invoicing, B2B e-way bills go with the IRN: add the transport details here, then download the e-invoice file. The e-way bill number comes back with the IRN.

**Part-B (vehicle change).** Press *Change vehicle* on a numbered bill, enter the new vehicle and *Why the vehicle changed*, and save. Then press *Download Part-B file*, upload it on the portal under *e-Waybill › Update Vehicle-Bulk*, and upload the result here with *Upload portal result*.

**Cancelling.** Press *Cancel*, choose a reason and press *Mark for cancellation*. Cancel it on the portal (within 24 hours of generation; *Download cancel list* helps), then press *Cancelled on the portal*, or upload the portal's result.

A number keyed on the portal by hand can be recorded on the order: open the order and press *Record e-way bill* (12 digits).
